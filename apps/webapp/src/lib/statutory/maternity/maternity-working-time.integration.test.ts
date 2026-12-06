/**
 * #2117: the maternity working-time limits (8.5 hours on a local day, 90 hours in any 14 consecutive
 * days, 11 hours of rest; under 18: 8 and 80) in Scheduling (real PostgreSQL), in a limits period an
 * org admin recorded. A shift past one is refused publication, whatever the planner confirms; every
 * restricted reader learns the operative limit only.
 */
import { Effect, Layer } from "effect";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { DatabaseServiceLive } from "@/lib/effect/services/database.service";
import {
	ScheduleComplianceService,
	ScheduleComplianceServiceLive,
} from "@/lib/effect/services/schedule-compliance.service";
import {
	ShiftRequestService,
	ShiftRequestServiceLive,
} from "@/lib/effect/services/shift-request.service";
import {
	StaffingSuggestionService,
	StaffingSuggestionServiceLive,
} from "@/lib/effect/services/staffing-suggestion.service";
import { WorkPolicyServiceLive } from "@/lib/effect/services/work-policy.service";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { shiftDateBounds } from "@/lib/scheduling/shift-date";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { youthSeed } from "../youth/testing/youth-seed";
import { loadStatutoryReviewInbox } from "../review-inbox";
import { STATUTORY_PUBLICATION_BLOCKED } from "../scheduling/publication-block";
import { recordMaternityLimitsPeriod, voidMaternityProtectionRecord } from "./protection-records";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant the schedule is judged at; null: the real time. */
vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () =>
				clock.now ? original.parseInstant(clock.now) : original.systemClock.nowInstant(),
		}),
	};
});

/** Night work (§ 5) has its own suite; here shifts lie at any hour. */
vi.mock("./night-work", async (importOriginal) => ({
	...(await importOriginal<typeof import("./night-work")>()),
	nightWorkFindingsOf: () => [],
}));

/** Sunday and holiday work (§ 6) has its own suite; here work lies on any day. */
vi.mock("./sunday-holiday-work", async (importOriginal) => ({
	...(await importOriginal<typeof import("./sunday-holiday-work")>()),
	sundayHolidayWorkOf: () => [],
}));

const caller = vi.hoisted(() => ({
	userId: "",
	organizationId: "",
	membershipRole: "owner" as "owner" | "member",
	employee: null as null | { id: string; role: "manager" },
}));

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { db } = await import("@/db");
	const { ShiftServiceLive } = await import("@/lib/effect/services/shift.service");
	const { CoverageServiceLive } = await import("@/lib/effect/services/coverage.service");
	const { WorkPolicyServiceLive } = await import("@/lib/effect/services/work-policy.service");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	const boundary = organizationActionStubLayer(
		() => ({
			userId: caller.userId,
			activeOrganizationId: caller.organizationId,
			membershipRole: caller.membershipRole,
			employee: caller.employee,
		}),
		{ db },
	);
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.mergeAll(ShiftServiceLive, CoverageServiceLive, WorkPolicyServiceLive).pipe(
			Layer.provideMerge(boundary),
		),
	);
});

const { fetchShifts } = await import("@/lib/export/data-fetchers");
const { getScheduleComplianceSummary, publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");

const NOW = "2027-02-01T09:00:00Z";
/** Monday 1 March to Sunday 4 April 2027, around the DST change of 28 March. */
const RANGE = { startDate: "2027-03-01", endDateExclusive: "2027-04-05" };
const WEEK_1 = { startDate: "2027-03-01", endDateExclusive: "2027-03-08" };
const WEEK_2 = { startDate: "2027-03-08", endDateExclusive: "2027-03-15" };
type DateRange = typeof RANGE;
/** Anything that names the law, a rule, a record kind or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|limits_period|mandatory|waivable|v1:[0-9a-f]{16}/i;

/** Staffing's suggestions without the adult ArbZG § 11 warnings (#2123), which every adult gets alike. */
const withoutSundayRest = <T extends { warnings: readonly object[] }>(suggestions: readonly T[]) =>
	suggestions.map((suggestion) => ({
		...suggestion,
		warnings: suggestion.warnings.filter(
			(warning) => !JSON.stringify(warning).includes('"domain":"sunday_holiday_rest"'),
		),
	}));

const complianceLayer = ScheduleComplianceServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);
const staffingLayer = StaffingSuggestionServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

describe("maternity working-time limits in Scheduling (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2117sc");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let subareaId: string;

	const cleanup = async () => {
		// The fixture cleanup does not know shift requests.
		await admin.query(
			`delete from shift_request where shift_id in
			 (select id from shift where organization_id like 't2117sc-org-%')`,
		);
		await fx.cleanup();
	};

	beforeEach(async () => {
		clock.now = NOW;
		await cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		subareaId = await seed.subarea(org, owner);
		caller.userId = owner.userId;
		caller.organizationId = org.id;
		caller.membershipRole = "owner";
		caller.employee = null;
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(cleanup);

	const shift = (
		who: FixtureEmployee,
		date: string,
		startTime: string,
		endTime: string,
		status: "draft" | "published" = "draft",
	) =>
		seed.shift(org, who, {
			subareaId,
			creatorUserId: owner.userId,
			date,
			startTime,
			endTime,
			status,
		});

	const limits = (who: FixtureEmployee, startsOn = "2027-02-01", endsOn = "2027-06-30") =>
		recordMaternityLimitsPeriod(db, {
			organizationId: org.id,
			employeeId: who.employeeId,
			actorUserId: owner.userId,
			startsOn,
			endsOn,
		});

	/** An employee with a limits period around every shift. */
	const limited = async (label: string, options: { birthday?: string } = {}) => {
		const who = await fx.employee(org, label, options);
		await limits(who);
		return who;
	};

	const evaluateRange = (range: DateRange = RANGE) =>
		Effect.runPromise(
			Effect.gen(function* () {
				const service = yield* ScheduleComplianceService;
				return yield* service.evaluateScheduleWindow({
					organizationId: org.id,
					startDate: shiftDateBounds(range.startDate, org.timezone).start,
					endDateExclusive: shiftDateBounds(range.endDateExclusive, org.timezone).start,
					timezone: org.timezone,
				});
			}).pipe(Effect.provide(complianceLayer)),
		);

	/** The work restrictions found: which limit, on what, on which day. */
	const restrictions = async (range: DateRange = RANGE) =>
		(await evaluateRange(range)).findings.flatMap((finding) =>
			finding.type === "statutory" && finding.domain === "work_restriction"
				? [[finding.restriction, finding.subjectKey, finding.day, finding.summary.limit?.value]]
				: [],
		);

	const publish = async (range: DateRange = RANGE) => {
		const handshake = await publishShifts(range);
		return handshake.success && !handshake.data.published
			? publishShifts(range, { evaluationFingerprint: handshake.data.evaluationFingerprint })
			: handshake;
	};
	const PUBLISHED = { success: true, data: { published: true } };
	const REFUSED = { success: false, code: "ValidationError" };

	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;

	const setTimes = (id: string, startTime: string, endTime: string) =>
		admin.query("update shift set start_time = $2, end_time = $3 where id = $1", [
			id,
			startTime,
			endTime,
		]);

	const marchDay = (day: number) => `2027-03-${String(day).padStart(2, "0")}`;
	/** Shifts of 8.5 working hours (08:00 to 17:00 with the 30 minutes of § 4 ArbZG). */
	const fullDays = async (
		who: FixtureEmployee,
		days: readonly number[],
		status: "draft" | "published" = "draft",
	) => {
		const ids: string[] = [];
		for (const day of days) ids.push(await shift(who, marchDay(day), "08:00", "17:00", status));
		return ids;
	};

	it("publishes 8.5 working hours on a day and refuses one minute more", async () => {
		const employee = await limited("daily");
		const id = await shift(employee, "2027-03-04", "08:00", "17:01");
		const refused = await publish();
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).toMatch(/work restriction/);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		expect(JSON.stringify(refused)).not.toMatch(/JArbSchG|youth/i);
		expect(await shiftStatus(id)).toBe("draft");
		expect(await restrictions()).toEqual([["max_daily_hours", `shift:${id}`, "2027-03-04", 510]]);

		await setTimes(id, "08:00", "17:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(id)).toBe("published");
	});

	it("judges the shifts of one publication together: no day's parts pass one by one", async () => {
		const employee = await limited("together");
		const morning = await shift(employee, "2027-03-04", "08:00", "12:00");
		// 12:30 to 17:01 makes 8 h 31 min with the morning.
		const afternoon = await shift(employee, "2027-03-04", "12:30", "17:01");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(morning)).toBe("draft");
		expect(await shiftStatus(afternoon)).toBe("draft");
		await setTimes(afternoon, "12:30", "17:00");
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("publishes 90 hours in 14 consecutive days and refuses one minute more, on a Sunday", async () => {
		const employee = await limited("fortnight");
		// Ten days of 8.5 hours, and 5 hours on Sunday 14 March, the fourteenth day.
		await fullDays(employee, [1, 2, 3, 4, 5, 6, 8, 9, 10, 11]);
		const sunday = await shift(employee, "2027-03-14", "08:00", "13:01");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await restrictions()).toEqual([
			["max_14_day_hours", `shift:${sunday}`, "2027-03-14", 5400],
		]);
		await setTimes(sunday, "08:00", "13:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("finds every rolling window, whichever week it starts in", async () => {
		const employee = await limited("rolling");
		// The weeks of 8 and 15 March: 45 hours each, 90 in the window from Monday to Saturday.
		await fullDays(employee, [8, 9, 10, 11, 12, 15, 16, 17, 18, 19]);
		await shift(employee, "2027-03-13", "08:00", "10:30");
		const last = await shift(employee, "2027-03-20", "08:00", "10:30");
		expect(await restrictions()).toEqual([]);
		// The fixed pairs of weeks 1+2 and 3+4 hold half of it; only the window over 2+3 breaks it.
		await setTimes(last, "08:00", "10:31");
		expect(await restrictions()).toEqual([
			["max_14_day_hours", `shift:${last}`, "2027-03-20", 5400],
		]);
		// Judging the first week alone tells too that its work helps cause it.
		expect(await restrictions(WEEK_2)).toHaveLength(1);
		expect(await restrictions(WEEK_1)).toEqual([]);
	});

	it("refuses a week that takes an already published later day past the window", async () => {
		const employee = await limited("ranges");
		const later = await fullDays(employee, [8, 9, 10, 11, 12], "published");
		const week1 = await fullDays(employee, [1, 2, 3, 4, 5]);
		const extra = await shift(employee, "2027-03-06", "08:00", "13:01");
		expect(await publish(WEEK_1)).toMatchObject(REFUSED);
		expect(await restrictions(WEEK_1)).toEqual([
			["max_14_day_hours", `shift:${later[4]}`, "2027-03-12", 5400],
		]);
		await setTimes(extra, "08:00", "13:00");
		expect(await publish(WEEK_1)).toMatchObject(PUBLISHED);
		for (const id of [...week1, extra]) expect(await shiftStatus(id)).toBe("published");
	});

	it("counts recorded work in the window, and a worked shift once", async () => {
		const employee = await limited("worked");
		clock.now = "2027-03-10T07:00:00Z";
		const worked = await fullDays(employee, [1, 2, 3, 4, 5, 8, 9], "published");
		for (const day of [1, 2, 3, 4, 5, 8, 9]) {
			await seed.work(org, employee, marchDay(day), "08:00", 510);
		}
		expect(worked).toHaveLength(7);
		await fullDays(employee, [10, 11, 12]);
		const last = await shift(employee, "2027-03-13", "08:00", "13:01");
		expect(await restrictions()).toEqual([
			["max_14_day_hours", `shift:${last}`, "2027-03-13", 5400],
		]);
		expect(await publish()).toMatchObject(REFUSED);
		await setTimes(last, "08:00", "13:00");
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("refuses less than 11 hours of rest by one minute", async () => {
		const employee = await limited("rest");
		const late = await shift(employee, "2027-03-03", "14:00", "20:00", "published");
		const early = await shift(employee, "2027-03-04", "06:59", "12:00");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await restrictions()).toEqual([["min_rest", `shift:${early}`, "2027-03-04", 660]]);
		await setTimes(early, "07:00", "12:00");
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(late)).toBe("published");
	});

	it("offers nothing to override the rest with", async () => {
		const employee = await limited("no-override");
		await shift(employee, "2027-03-03", "14:00", "22:00");
		const early = await shift(employee, "2027-03-04", "06:00", "12:00");
		// The planner's publish acknowledgement and confirmed fingerprint change nothing.
		const first = await publishShifts(RANGE);
		expect(first).toMatchObject(REFUSED);
		const { evaluationFingerprint, findings } = await evaluateRange();
		expect(await publishShifts(RANGE, { evaluationFingerprint })).toMatchObject(REFUSED);
		expect(await shiftStatus(early)).toBe("draft");
		expect(findings).toContainEqual(
			expect.objectContaining({ restriction: "min_rest", acknowledgementStatus: null }),
		);
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: parseInstant("2027-03-01T09:00:00Z"),
			read: {},
		});
		expect(inbox.items).toContainEqual(
			expect.objectContaining({
				kind: "muschg_rest",
				reviewDomain: "maternity_protection",
				legalReference: "§ 4 Abs. 2 MuSchG",
				acknowledgeable: false,
			}),
		);
	});

	it("refuses the earlier of two shifts too when it cuts a published shift's rest", async () => {
		const employee = await limited("rest-before");
		const early = await shift(employee, "2027-03-08", "06:00", "12:00", "published");
		// The last day of the published range; the shift it cuts the rest of lies after it.
		await shift(employee, "2027-03-07", "13:00", "19:01");
		expect(await publish(WEEK_1)).toMatchObject(REFUSED);
		expect(await restrictions(WEEK_1)).toEqual([["min_rest", `shift:${early}`, "2027-03-08", 660]]);
	});

	describe("drafts outside the publication", () => {
		const SUNDAY = { startDate: "2027-03-07", endDateExclusive: "2027-03-08" };
		const MONDAY = { startDate: "2027-03-08", endDateExclusive: "2027-03-09" };
		const BOTH = { startDate: "2027-03-07", endDateExclusive: "2027-03-09" };

		it("do not cut the rest before a published day, only before one published with them", async () => {
			const employee = await limited("draft-rest");
			const sunday = await shift(employee, "2027-03-07", "14:00", "22:00");
			const monday = await shift(employee, "2027-03-08", "08:00", "12:00");
			expect(await publish(BOTH)).toMatchObject(REFUSED);

			// The planner is told what the drafts add up to, and that it does not stop this publication.
			expect(await restrictions(MONDAY)).toEqual([
				["min_rest", `shift:${monday}`, "2027-03-08", 660],
			]);
			const summary = await getScheduleComplianceSummary(MONDAY);
			expect(summary).toMatchObject({
				success: true,
				data: {
					statutoryFindings: {
						// The worked Sunday's missing ArbZG § 11 replacement day is told of any adult (#2123).
						items: [
							{ blocksThisPublication: false, finding: { domain: "work_restriction" } },
							{ blocksThisPublication: false, finding: { domain: "sunday_holiday_rest" } },
						],
					},
				},
			});
			expect(await publish(MONDAY)).toMatchObject(PUBLISHED);
			expect(await shiftStatus(sunday)).toBe("draft");

			// Now it is published: the Sunday draft would cut its rest.
			expect(await publish(SUNDAY)).toMatchObject(REFUSED);
			await setTimes(sunday, "13:00", "21:00");
			expect(await publish(SUNDAY)).toMatchObject(PUBLISHED);
		});

		it("do not add to a day's hours", async () => {
			const employee = await limited("draft-day");
			const night = await shift(employee, "2027-03-07", "18:00", "04:00");
			await shift(employee, "2027-03-08", "15:00", "20:00");
			expect(await publish(BOTH)).toMatchObject(REFUSED);
			expect(await publish(MONDAY)).toMatchObject(PUBLISHED);
			expect(await publish(SUNDAY)).toMatchObject(REFUSED);
			await setTimes(night, "16:30", "00:00");
			expect(await publish(SUNDAY)).toMatchObject(PUBLISHED);
		});

		it("do not add to a window's hours", async () => {
			const employee = await limited("draft-window");
			await fullDays(employee, [1, 2, 3, 4, 5, 6]);
			await fullDays(employee, [8, 9, 10, 11, 12]);
			expect(await publish(RANGE)).toMatchObject(REFUSED);
			expect(await publish(WEEK_2)).toMatchObject(PUBLISHED);
			expect(await publish(WEEK_1)).toMatchObject(REFUSED);
		});

		it("do not refuse the edit of a published shift", async () => {
			const employee = await limited("draft-edit");
			const draft = await shift(employee, "2027-03-07", "14:00", "22:00");
			const published = await shift(employee, "2027-03-08", "10:00", "14:00", "published");
			const edit = (startTime: string) =>
				upsertShift({
					id: published,
					employeeId: employee.employeeId,
					subareaId,
					date: "2027-03-08",
					startTime,
					endTime: "14:00",
				});
			expect(await edit("08:00")).toMatchObject({ success: true });
			expect(await edit("10:00")).toMatchObject({ success: true });
			await setTimes(draft, "13:00", "21:00");
			expect(await publish(SUNDAY)).toMatchObject(PUBLISHED);
			expect(await edit("07:59")).toMatchObject(REFUSED);
		});

		it("still count for youth protection", async () => {
			const employee = await limited("draft-youth", { birthday: "2010-06-01" });
			await seed.blockJarbschgPublish(org);
			// 11.5 hours of rest: enough here, not for a minor, whose drafts all count.
			await shift(employee, "2027-03-03", "14:00", "19:00");
			await shift(employee, "2027-03-04", "06:30", "12:00");
			const refused = await publish({
				startDate: "2027-03-04",
				endDateExclusive: "2027-03-05",
			});
			expect(refused).toMatchObject(REFUSED);
			expect(JSON.stringify(refused)).toMatch(/JArbSchG/);
		});
	});

	it("splits a night shift into its local days, across the range's edge", async () => {
		const employee = await limited("night");
		// 14:00 to 24:00 is past the limit for the first day, whatever follows midnight.
		const night = await shift(employee, "2027-03-07", "14:00", "02:00");
		expect(await restrictions(WEEK_1)).toEqual([
			["max_daily_hours", `shift:${night}`, "2027-03-07", 510],
		]);
		await setTimes(night, "18:00", "04:00");
		expect(await restrictions(WEEK_1)).toEqual([]);
		// What runs into Monday adds to Monday's own work, judged with the range the shift is in.
		const monday = await shift(employee, "2027-03-08", "15:00", "20:00", "published");
		expect((await restrictions(WEEK_1)).toSorted()).toEqual(
			[
				["max_daily_hours", `shift:${monday}`, "2027-03-08", 510],
				["max_daily_hours", `shift:${night}`, "2027-03-08", 510],
			].toSorted(),
		);
		expect(await publish(WEEK_1)).toMatchObject(REFUSED);
	});

	it("counts the hours really worked when the clock changes in the organization's zone", async () => {
		const employee = await limited("dst");
		// 28 March skips 02:00 to 03:00: 00:00 to 10:00 is nine hours, 8.5 with the break.
		const sunday = await shift(employee, "2027-03-28", "00:00", "10:01");
		expect(await restrictions()).toEqual([
			["max_daily_hours", `shift:${sunday}`, "2027-03-28", 510],
		]);
		await setTimes(sunday, "00:00", "10:00");
		expect(await restrictions()).toEqual([]);
		// The night is an hour short: 20:00 to 08:00 is eleven hours of rest.
		await setTimes(sunday, "07:59", "12:00");
		await shift(employee, "2027-03-27", "14:00", "20:00");
		expect(await restrictions()).toEqual([["min_rest", `shift:${sunday}`, "2027-03-28", 660]]);
		await setTimes(sunday, "08:00", "12:00");
		expect(await restrictions()).toEqual([]);
	});

	it("limits a minor to 8 hours a day and 80 in 14 days, and judges youth protection beside it", async () => {
		const employee = await limited("minor", { birthday: "2010-06-01" });
		// 08:00 to 17:00 is eight hours with a minor's break.
		const day = await shift(employee, "2027-03-03", "08:00", "17:01");
		const found = async () =>
			(await evaluateRange()).findings.flatMap((finding) =>
				finding.type === "statutory"
					? [[finding.domain, finding.restriction ?? finding.statutoryKind]]
					: [],
			);
		// JArbSchG allows up to 8.5 hours when the rest of the week makes up for it, MuSchG does not.
		expect(await found()).toEqual([["work_restriction", "max_daily_hours"]]);
		expect(await restrictions()).toEqual([["max_daily_hours", `shift:${day}`, "2027-03-03", 480]]);
		await setTimes(day, "08:00", "17:31");
		expect(await found()).toContainEqual(["work_restriction", "max_daily_hours"]);
		expect(await found()).toContainEqual(["youth_protection", "jarbschg_daily_max"]);
		await setTimes(day, "08:00", "17:00");
		expect(await restrictions()).toEqual([]);

		// 80 hours in 14 days: ten such days; one more minute is refused.
		for (const date of [1, 2, 4, 5, 8, 9, 10, 11, 12]) {
			await shift(employee, marchDay(date), "08:00", "17:00");
		}
		expect(await restrictions()).toEqual([]);
		const extra = await shift(employee, "2027-03-14", "10:00", "10:01");
		expect(await restrictions()).toEqual([
			["max_14_day_hours", `shift:${extra}`, "2027-03-14", 4800],
		]);

		// A minor without a limits period is judged by JArbSchG alone; 12 hours' rest stays its own.
		const unprotected = await fx.employee(org, "youth", { birthday: "2010-06-01" });
		await shift(unprotected, "2027-03-03", "08:00", "17:31");
		const other = (await evaluateRange()).findings.filter(
			(finding) => "employeeId" in finding && finding.employeeId === unprotected.employeeId,
		);
		expect(JSON.stringify(other)).toContain("jarbschg_daily_max");
		expect(JSON.stringify(other)).not.toContain("work_restriction");
	});

	it("keeps JArbSchG's 12 hours of rest for a minor whose 11 hours are kept", async () => {
		const employee = await limited("minor-rest", { birthday: "2010-06-01" });
		await seed.blockJarbschgPublish(org);
		await shift(employee, "2027-03-03", "14:00", "19:00");
		await shift(employee, "2027-03-04", "06:30", "12:00");
		expect(await restrictions()).toEqual([]);
		const refused = await publish();
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).toMatch(/JArbSchG/);
	});

	it("limits the period's days, counting the work before it", async () => {
		const employee = await fx.employee(org, "edges");
		const record = await limits(employee, "2027-03-14", "2027-03-20");
		await fullDays(employee, [1, 2, 3, 4, 5, 6, 8, 9, 10, 11]);
		// Longer days before and after the period are not its own.
		await shift(employee, "2027-03-13", "08:00", "09:00");
		const after = await shift(employee, "2027-03-21", "08:00", "18:00");
		const sunday = await shift(employee, "2027-03-14", "08:00", "12:01");
		expect(await restrictions()).toEqual([
			["max_14_day_hours", `shift:${sunday}`, "2027-03-14", 5400],
		]);
		await setTimes(sunday, "08:00", "12:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(after)).toBe("published");

		// Voiding or entering a record re-judges published shifts and unpublishes none.
		await limits(employee, "2027-03-21", "2027-03-21");
		expect(await restrictions()).toContainEqual([
			"max_daily_hours",
			`shift:${after}`,
			"2027-03-21",
			510,
		]);
		expect(await shiftStatus(after)).toBe("published");
		await voidMaternityProtectionRecord(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			recordId: record.id,
			actorUserId: owner.userId,
		});
		expect(await shiftStatus(after)).toBe("published");
	});

	it("refuses an edit that takes a published shift past a limit, and one that deepens a window", async () => {
		const employee = await limited("edited");
		const [first] = await fullDays(employee, [1, 2, 3, 4, 5, 8, 9, 10, 11, 12], "published");
		const last = await shift(employee, "2027-03-13", "08:00", "13:00", "published");
		const edit = (id: string, date: string, startTime: string, endTime: string) =>
			upsertShift({ id, employeeId: employee.employeeId, subareaId, date, startTime, endTime });
		const refused = await edit(first, "2027-03-01", "08:00", "17:01");
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		// Within its day, but the window that ends on the last shift holds 90 hours already.
		expect(await edit(last, "2027-03-13", "08:00", "13:01")).toMatchObject(REFUSED);
		// Moved to the day after the window, or shortened, it saves.
		expect(await edit(last, "2027-03-13", "08:00", "12:59")).toMatchObject({ success: true });
		expect(await edit(first, "2027-02-27", "08:00", "17:00")).toMatchObject({ success: true });
		expect(await edit(last, "2027-03-13", "08:00", "16:30")).toMatchObject({ success: true });
	});

	describe("a second, smaller cut of a day's rest", () => {
		/** A night until 02:00 leaves six hours before Friday's first shift. */
		const withCutRest = async (label: string) => {
			const employee = await limited(label);
			await shift(employee, "2027-03-04", "20:00", "02:00", "published");
			const morning = await shift(employee, "2027-03-05", "08:00", "09:00", "published");
			return { employee, morning };
		};

		it("is refused in an edit", async () => {
			const { employee, morning } = await withCutRest("second-rest");
			const late = await shift(employee, "2027-03-09", "12:00", "14:00", "published");
			const edit = (id: string, startTime: string, endTime: string) =>
				upsertShift({
					id,
					employeeId: employee.employeeId,
					subareaId,
					date: "2027-03-05",
					startTime,
					endTime,
				});
			// Ten hours after 09:00, and no part of the day that started at 08:00.
			expect(await edit(late, "19:00", "21:30")).toMatchObject(REFUSED);
			// Until 21:00 it is; the six hours before 08:00 stay as they were, or are eased.
			expect(await edit(late, "19:00", "21:00")).toMatchObject({ success: true });
			expect(await edit(morning, "08:30", "09:00")).toMatchObject({ success: true });
			expect(await edit(morning, "08:00", "09:00")).toMatchObject(REFUSED);
		});

		it("is refused in an approved shift request", async () => {
			const { employee } = await withCutRest("second-rest-request");
			await fx.membership(org, employee, "member");
			const open = await shift(employee, "2027-03-05", "19:00", "21:30", "published");
			await admin.query("update shift set employee_id = null where id = $1", [open]);
			const run = <A, E>(effect: Effect.Effect<A, E, ShiftRequestService>) =>
				Effect.runPromise(
					effect.pipe(
						Effect.provide(ShiftRequestServiceLive.pipe(Layer.provide(DatabaseServiceLive))),
						Effect.result,
					),
				);
			const requested = await run(
				Effect.gen(function* () {
					const service = yield* ShiftRequestService;
					return yield* service.requestPickup(org.id, {
						shiftId: open,
						requesterId: employee.employeeId,
					});
				}),
			);
			expect(requested).toMatchObject({ _tag: "Success" });
			const {
				rows: [request],
			} = await admin.query<{ id: string }>("select id from shift_request where shift_id = $1", [
				open,
			]);
			const approve = () =>
				run(
					Effect.gen(function* () {
						const service = yield* ShiftRequestService;
						return yield* service.approveRequest(org.id, request.id, owner.employeeId);
					}),
				);
			expect(await approve()).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
			await setTimes(open, "19:00", "21:00");
			expect(await approve()).toMatchObject({ _tag: "Success" });
		});
	});

	describe("work that makes a later break a cut rest", () => {
		const SUNDAY = { startDate: "2027-03-07", endDateExclusive: "2027-03-08" };
		/** Monday's published shifts, one working day (until 13:00) while no work before it goes on into it. */
		const monday = async (label: string, from = "09:00", until = "13:00") => {
			const employee = await limited(label);
			await shift(employee, "2027-03-08", "00:00", "04:00", "published");
			const morning = await shift(employee, "2027-03-08", from, until, "published");
			return { employee, morning };
		};
		const edit = (employee: FixtureEmployee, id: string, startTime: string, endTime: string) =>
			upsertShift({
				id,
				employeeId: employee.employeeId,
				subareaId,
				date: "2027-03-07",
				startTime,
				endTime,
			});

		it("is refused publication, judging its own day alone", async () => {
			const { employee, morning } = await monday("preceding");
			expect(await restrictions(SUNDAY)).toEqual([]);
			const evening = await shift(employee, "2027-03-07", "20:00", "00:00");
			expect(await restrictions(SUNDAY)).toEqual([
				["min_rest", `shift:${morning}`, "2027-03-08", 660],
			]);
			expect(await publish(SUNDAY)).toMatchObject(REFUSED);
			expect(await shiftStatus(evening)).toBe("draft");
			await setTimes(evening, "08:00", "12:00");
			expect(await publish(SUNDAY)).toMatchObject(PUBLISHED);
		});

		it("is refused in an edit of its own day alone", async () => {
			const { employee } = await monday("preceding-edit");
			const evening = await shift(employee, "2027-03-07", "08:00", "12:00", "published");
			expect(await edit(employee, evening, "20:00", "00:00")).toMatchObject(REFUSED);
			expect(await edit(employee, evening, "08:00", "13:00")).toMatchObject({ success: true });
		});

		it("is not refused when the rest was cut as short without it", async () => {
			// 00:00 to 18:00 is no working day: the ten hours from 04:00 are a cut rest already.
			const { employee } = await monday("preceding-cut", "14:00", "18:00");
			const evening = await shift(employee, "2027-03-07", "20:00", "00:00");
			expect(await publish(SUNDAY)).toMatchObject(PUBLISHED);
			// Also in edits, towards it and away from it.
			expect(await edit(employee, evening, "08:00", "12:00")).toMatchObject({ success: true });
			expect(await edit(employee, evening, "20:00", "00:00")).toMatchObject({ success: true });
		});

		it("is refused its removal when that cuts a later rest shorter", async () => {
			const { employee } = await monday("preceding-removed", "09:00", "11:00");
			const evening = await shift(employee, "2027-03-07", "20:00", "00:00", "published");
			// Three hours after 11:00, a break of the day from 09:00 but not of one from 00:00.
			await shift(employee, "2027-03-08", "14:00", "16:00", "published");
			expect(await edit(employee, evening, "08:00", "12:00")).toMatchObject(REFUSED);
			expect(await edit(employee, evening, "20:30", "00:00")).toMatchObject({ success: true });
		});
	});

	it("takes shifts that meet at midnight for one working day, within the day's and window's hours", async () => {
		const employee = await limited("adjoining");
		const evening = await shift(employee, "2027-03-04", "18:00", "00:00");
		const night = await shift(employee, "2027-03-05", "00:00", "02:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
		// Rest is owed from 02:00, and each day keeps its own hours.
		const next = await shift(employee, "2027-03-05", "12:59", "14:00");
		expect(await restrictions()).toEqual([["min_rest", `shift:${next}`, "2027-03-05", 660]]);
		await setTimes(next, "13:00", "14:00");
		expect(await restrictions()).toEqual([]);
		await setTimes(evening, "14:59", "00:00");
		expect(await restrictions()).toEqual([
			["max_daily_hours", `shift:${evening}`, "2027-03-04", 510],
		]);
		expect(await shiftStatus(night)).toBe("published");
	});

	it("warns Staffing about a proposal that breaks or deepens a limit, neutrally", async () => {
		const employee = await limited("candidate");
		const colleague = await fx.employee(org, "free");
		await fullDays(employee, [8, 9, 10, 11, 12, 15, 16, 17, 18, 19], "published");
		const warningsFor = async (date: string, startTime: string, endTime: string) => {
			const suggested = await Effect.runPromise(
				Effect.gen(function* () {
					const service = yield* StaffingSuggestionService;
					return yield* service.suggestForShift({
						organizationId: org.id,
						timezone: org.timezone,
						candidates: [employee, colleague].map((who, index) => ({
							employeeId: who.employeeId,
							displayName: `Candidate ${index}`,
							isActive: true,
						})),
						shift: { subareaId, date, startTime, endTime },
					});
				}).pipe(Effect.provide(staffingLayer)),
			);
			const suggestions = withoutSundayRest(suggested);
			expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
			const of = (who: FixtureEmployee) =>
				suggestions.find((suggestion) => suggestion.employeeId === who.employeeId)?.warnings ?? [];
			expect(JSON.stringify(of(colleague))).not.toContain("work_restriction");
			return JSON.stringify(of(employee));
		};
		expect(await warningsFor("2027-03-13", "08:00", "13:00")).not.toContain("work_restriction");
		expect(await warningsFor("2027-03-13", "08:00", "13:01")).toContain("max_14_day_hours");
		expect(await warningsFor("2027-03-20", "08:00", "17:01")).toContain("max_daily_hours");
		expect(await warningsFor("2027-03-13", "01:00", "03:59")).toContain("min_rest");

		// Already past the limit: a proposal that adds to the window says so, one outside it does not.
		await shift(employee, "2027-03-21", "08:00", "13:01", "published");
		expect(await warningsFor("2027-03-13", "08:00", "09:00")).toContain("max_14_day_hours");
		expect(await warningsFor("2027-03-06", "08:00", "09:00")).not.toContain("work_restriction");
	});

	it("gives a scoped manager the limit and nothing of the record, the reason or the hours", async () => {
		const employee = await fx.employee(org, "managed", { birthday: "2000-01-01" });
		const record = await limits(employee, "2027-02-17", "2027-05-21");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		await fullDays(employee, [1, 2, 3, 4, 5, 8, 9, 10, 11, 12]);
		await shift(employee, "2027-03-13", "12:00", "22:15");
		await shift(employee, "2027-03-14", "08:00", "12:00");
		caller.userId = manager.userId;
		caller.membershipRole = "member";
		caller.employee = { id: manager.employeeId, role: "manager" };

		const summary = await getScheduleComplianceSummary(RANGE);
		const refusal = await publishShifts(RANGE);
		expect(summary).toMatchObject({ success: true });
		expect(refusal).toMatchObject(REFUSED);
		for (const response of [summary, refusal]) {
			const payload = JSON.stringify(response);
			for (const limit of ["max_daily_hours", "max_14_day_hours", "min_rest"]) {
				expect(payload).toContain(limit);
			}
			expect(payload).not.toMatch(REVEALING);
			expect(payload).not.toContain(record.id);
			expect(payload).not.toMatch(/2027-02-17|2027-05-21|"used"/);
		}
		expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);
	});

	it("judges nobody by another organization's record", async () => {
		const employee = await fx.employee(org, "scoped");
		await shift(employee, "2027-03-04", "08:00", "20:00");
		const other = await fx.organization("b");
		await expect(
			recordMaternityLimitsPeriod(db, {
				organizationId: other.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				startsOn: "2027-02-01",
				endsOn: "2027-06-30",
			}),
		).rejects.toThrow();
		expect(await restrictions()).toEqual([]);
	});
});
