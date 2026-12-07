/**
 * #2120: Sunday and public-holiday work (§ 6 Abs. 1 MuSchG) against real PostgreSQL. In a limits period
 * a shift on a Sunday, or on a public holiday of the calendar assigned to her, is refused publication
 * unless an org admin's acknowledgement documents the conditions and its week has a work-free
 * substitute day; losing that day takes the coverage, and what would take it is refused. Restricted
 * readers learn the operative limit only; the audit log, event type, actor, time and an opaque id.
 */
import { randomUUID } from "node:crypto";
import { Effect, Layer } from "effect";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { DatabaseServiceLive } from "@/lib/effect/services/database.service";
import {
	ScheduleComplianceService,
	ScheduleComplianceServiceLive,
} from "@/lib/effect/services/schedule-compliance.service";
import {
	StaffingSuggestionService,
	StaffingSuggestionServiceLive,
} from "@/lib/effect/services/staffing-suggestion.service";
import {
	ShiftRequestService,
	ShiftRequestServiceLive,
} from "@/lib/effect/services/shift-request.service";
import { WorkPolicyServiceLive } from "@/lib/effect/services/work-policy.service";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { shiftDateBounds } from "@/lib/scheduling/shift-date";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { loadStatutoryReviewInbox } from "../review-inbox";
import { youthSeed } from "../youth/testing/youth-seed";
import { exceptionReviewsOf } from "./testing/exception-reviews";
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

const { fetchAuditLogs, fetchShifts } = await import("@/lib/export/data-fetchers");
const { getScheduleComplianceSummary, publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");
const { acknowledgeSundayHolidayExceptionAction } =
	await import("@/app/[locale]/(app)/settings/contracts/maternity-sunday-holiday-exception-actions");
const { listStatutoryReviewsAction } =
	await import("@/app/[locale]/(app)/settings/contracts/statutory-review-actions");
const { checkWorkRestrictionsAfterClockOut } =
	await import("@/lib/time-tracking/clock-out-effects");

const NOW = "2027-02-25T09:00:00Z";
/** A Sunday; its week starts on Monday, 1 March. */
const SUNDAY = "2027-03-07";
const RANGE = { startDate: "2027-03-01", endDateExclusive: "2027-04-05" };
const PUBLISHED = { success: true, data: { published: true } };
const REFUSED = { success: false, code: "ValidationError" };
/** Anything that names the law, a rule, a record kind, the exception or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|limits_period|holiday_exception|substitute|arbzg|lone|willing|v1:[0-9a-f]{16}/i;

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

describe("maternity Sunday and holiday work and its exception (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2120");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let subareaId: string;

	const asOwner = () => {
		caller.userId = owner.userId;
		caller.organizationId = org.id;
		caller.membershipRole = "owner";
		caller.employee = null;
	};
	// A preset's holidays hold their categories.
	const cleanup = async () => {
		await admin.query("delete from holiday_preset where organization_id like 't2120-org-%'");
		await admin.query(
			`delete from shift_request where shift_id in
			 (select id from shift where organization_id like 't2120-org-%')`,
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
		asOwner();
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(cleanup);

	const period = (who: FixtureEmployee, startsOn = "2027-02-01", endsOn = "2027-06-30") => ({
		organizationId: org.id,
		employeeId: who.employeeId,
		actorUserId: owner.userId,
		startsOn,
		endsOn,
	});
	const limited = async (label: string, startsOn?: string, endsOn?: string) => {
		const who = await fx.employee(org, label);
		await fx.membership(org, who, "member");
		await recordMaternityLimitsPeriod(db, period(who, startsOn, endsOn));
		return who;
	};

	const shift = (
		who: FixtureEmployee,
		startTime: string,
		endTime: string,
		options: { date?: string; status?: "draft" | "published" } = {},
	) =>
		seed.shift(org, who, {
			subareaId,
			creatorUserId: owner.userId,
			date: options.date ?? SUNDAY,
			startTime,
			endTime,
			status: options.status ?? "draft",
		});
	const setTimes = (id: string, startTime: string, endTime: string) =>
		admin.query("update shift set start_time = $2, end_time = $3 where id = $1", [
			id,
			startTime,
			endTime,
		]);
	const remove = (id: string) => admin.query("delete from shift where id = $1", [id]);
	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;

	const publish = async (range = RANGE) => {
		const handshake = await publishShifts(range);
		return handshake.success && !handshake.data.published
			? publishShifts(range, { evaluationFingerprint: handshake.data.evaluationFingerprint })
			: handshake;
	};

	/** The work restrictions Scheduling shows: which limit, on what, on which day, blocking. */
	const restrictions = async () => {
		const result = await Effect.runPromise(
			Effect.gen(function* () {
				const service = yield* ScheduleComplianceService;
				return yield* service.evaluateScheduleWindow({
					organizationId: org.id,
					startDate: shiftDateBounds(RANGE.startDate, org.timezone).start,
					endDateExclusive: shiftDateBounds(RANGE.endDateExclusive, org.timezone).start,
					timezone: org.timezone,
				});
			}).pipe(Effect.provide(complianceLayer)),
		);
		expect(JSON.stringify(result)).not.toMatch(REVEALING);
		return result.findings.flatMap((finding) =>
			finding.type === "statutory" && finding.domain === "work_restriction"
				? [[finding.restriction, finding.subjectKey, finding.day, finding.blocksPublication]]
				: [],
		);
	};

	const listed = async (includeResolved = false) => {
		const result = await listStatutoryReviewsAction({
			domains: ["maternity_protection"],
			includeResolved,
		});
		if (!result.success) throw new Error(result.error);
		return exceptionReviewsOf(result.data, "maternity_sunday_holiday_exception");
	};

	/** Acknowledges the finding listed for `subjectKey`, as the owner was shown it. */
	const acknowledge = async (
		id: string,
		overrides: Partial<Parameters<typeof acknowledgeSundayHolidayExceptionAction>[0]> = {},
	) => {
		const item = (await listed(true)).find((candidate) => candidate.subjectKey === id);
		if (!item) throw new Error(`no Sunday or holiday finding on ${id}`);
		return acknowledgeSundayHolidayExceptionAction({
			employeeId: item.employeeId,
			subjectKey: item.subjectKey,
			periodStart: item.periodStart,
			expectedFingerprint: item.inputFingerprint,
			willingness: true,
			loneWorkRiskRuledOut: true,
			arbzgGround: "abs_1_nr_3",
			...overrides,
		});
	};
	/** Published shifts from 09:00 to 12:00 on days of March. */
	const published = async (who: FixtureEmployee, ...days: number[]) => {
		for (const day of days) {
			await shift(who, "09:00", "12:00", {
				date: `2027-03-${String(day).padStart(2, "0")}`,
				status: "published",
			});
		}
	};
	/** A holiday calendar for March, assigned to a team (a worksite's) or an employee. */
	const calendar = async (
		target: { teamId: string } | { employeeId: string },
		...days: { day: number; categoryType?: string; holidayType?: string; durationDays?: number }[]
	) => {
		const presetId = randomUUID();
		await admin.query(
			`insert into holiday_preset (id, organization_id, name, country_code, state_code, created_by, updated_at)
			 values ($1, $2, 'Calendar', 'DE', $3, $4, now())`,
			[presetId, org.id, presetId.slice(0, 8), owner.userId],
		);
		for (const { day, categoryType, holidayType, durationDays } of days) {
			const categoryId = categoryType ? randomUUID() : null;
			if (categoryId) {
				await admin.query(
					`insert into holiday_category (id, organization_id, type, name, blocks_time_entry, updated_at)
					 values ($1, $2, $3, 'Category', false, now())`,
					[categoryId, org.id, categoryType],
				);
			}
			await admin.query(
				`insert into holiday_preset_holiday
				   (preset_id, name, month, day, holiday_type, category_id, duration_days)
				 values ($1, $2, 3, $3, $4, $5, $6)`,
				[presetId, `Day ${day}`, day, holidayType ?? null, categoryId, durationDays ?? 1],
			);
		}
		const teamId = "teamId" in target ? target.teamId : null;
		const employeeId = "employeeId" in target ? target.employeeId : null;
		await admin.query(
			`insert into holiday_preset_assignment
			   (preset_id, organization_id, assignment_type, team_id, employee_id, created_by, updated_at)
			 values ($1, $2, $3, $4, $5, $6, now())`,
			[presetId, org.id, teamId ? "team" : "employee", teamId, employeeId, owner.userId],
		);
		return presetId;
	};
	const edit = (who: FixtureEmployee, id: string, date: string, from: string, to: string) =>
		upsertShift({
			id,
			employeeId: who.employeeId,
			subareaId,
			date,
			startTime: from,
			endTime: to,
		});
	const asScopedManager = async (of: FixtureEmployee) => {
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[of.employeeId, manager.employeeId, owner.userId],
		);
		return () => {
			caller.userId = manager.userId;
			caller.organizationId = org.id;
			caller.membershipRole = "member";
			caller.employee = { id: manager.employeeId, role: "manager" };
		};
	};

	it("refuses a shift on a Sunday, and publishes one on a weekday", async () => {
		const employee = await limited("sunday");
		const id = await shift(employee, "09:00", "12:00");
		const refused = await publish();
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).toMatch(/work restriction/);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		expect(await restrictions()).toEqual([["no_sunday_holiday_work", `shift:${id}`, SUNDAY, true]]);
		await remove(id);
		await shift(employee, "09:00", "12:00", { date: "2027-03-08" });
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("judges nobody without a limits period", async () => {
		const employee = await fx.employee(org, "free");
		await shift(employee, "09:00", "12:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("judges a shift across midnight by its hours on the Sunday, also when the clocks change", async () => {
		const employee = await limited("midnight");
		const id = await shift(employee, "16:00", "00:00", { date: "2027-03-27" });
		expect(await restrictions()).not.toContainEqual(
			expect.arrayContaining(["no_sunday_holiday_work"]),
		);
		await setTimes(id, "20:00", "03:30");
		expect(await restrictions()).toContainEqual([
			"no_sunday_holiday_work",
			`shift:${id}`,
			"2027-03-27",
			true,
		]);
		// 00:00 to 03:30 on the day 02:00 becomes 03:00.
		expect(await listed()).toMatchObject([
			{ periodStart: "2027-03-28", minutes: 150, subjectKey: `shift:${id}` },
		]);
	});

	describe("the holidays of the worksite", () => {
		const onTeam = async (label: string) => {
			const employee = await limited(label);
			const teamId = randomUUID();
			await admin.query(
				"insert into team (id, organization_id, name, updated_at) values ($1, $2, $3, now())",
				[teamId, org.id, label],
			);
			await admin.query("update employee set team_id = $2 where id = $1", [
				employee.employeeId,
				teamId,
			]);
			return { employee, teamId };
		};

		it("are those of the calendar assigned to her: one worksite's holiday is another's workday", async () => {
			const munich = await onTeam("munich");
			const berlin = await onTeam("berlin");
			await calendar({ teamId: munich.teamId }, { day: 18 });
			await calendar({ teamId: berlin.teamId }, { day: 19 });
			const shifts: Record<string, string> = {};
			for (const day of [18, 19]) {
				for (const [site, { employee }] of Object.entries({ munich, berlin })) {
					shifts[`${site}-${day}`] = await shift(employee, "09:00", "12:00", {
						date: `2027-03-${day}`,
					});
				}
			}
			expect((await restrictions()).map(([, subject]) => subject).sort()).toEqual(
				[`shift:${shifts["munich-18"]}`, `shift:${shifts["berlin-19"]}`].sort(),
			);
			expect(await publish()).toMatchObject(REFUSED);
			await remove(shifts["munich-18"]);
			await remove(shifts["berlin-19"]);
			expect(await publish()).toMatchObject(PUBLISHED);
		});

		it("are the organization's and her own too, and none of another organization", async () => {
			const employee = await limited("assigned");
			const other = await fx.organization("b");
			const otherOwner = await fx.employee(other, "other-owner", { role: "admin" });
			await seed.publicHoliday(other, otherOwner, "2027-03-16");
			await seed.publicHoliday(org, owner, "2027-03-17");
			await calendar({ employeeId: employee.employeeId }, { day: 18 });
			for (const day of [16, 17, 18]) {
				await shift(employee, "09:00", "12:00", { date: `2027-03-${day}` });
			}
			expect((await restrictions()).map(([, , day]) => day)).toEqual(["2027-03-17", "2027-03-18"]);
		});

		it("are public: no company holiday, training day or imported observance", async () => {
			const employee = await limited("own-days");
			const target = { employeeId: employee.employeeId };
			await calendar(
				target,
				{ day: 15, categoryType: "company_holiday" },
				{ day: 16, categoryType: "training_day" },
				{ day: 17, holidayType: "observance" },
				{ day: 22, holidayType: "public" },
				{ day: 23, holidayType: "bank", categoryType: "public_holiday" },
				{ day: 24, categoryType: "custom" },
				{ day: 25, holidayType: "public", categoryType: "company_holiday" },
			);
			for (const day of [15, 16, 17, 22, 23, 24, 25]) {
				await shift(employee, "09:00", "12:00", { date: `2027-03-${day}` });
			}
			expect((await restrictions()).map(([, , day]) => day)).toEqual([
				"2027-03-22",
				"2027-03-23",
				"2027-03-24",
				"2027-03-25",
			]);
		});

		it("count on the days their calendar is assigned for alone, each assignment's together", async () => {
			const { employee, teamId } = await onTeam("assigned-days");
			const presetId = await calendar({ teamId }, { day: 15, durationDays: 5 });
			await admin.query(
				"update holiday_preset_assignment set effective_until = '2027-03-16 23:59:59.999' where preset_id = $1",
				[presetId],
			);
			await admin.query(
				`insert into holiday_preset_assignment
				   (preset_id, organization_id, assignment_type, employee_id, effective_from, created_by, updated_at)
				 values ($1, $2, 'employee', $3, '2027-03-18 00:00:00', $4, now())`,
				[presetId, org.id, employee.employeeId, owner.userId],
			);
			for (const day of [15, 16, 17, 18, 19, 20]) {
				await shift(employee, "09:00", "12:00", { date: `2027-03-${day}` });
			}
			expect((await restrictions()).map(([, , day]) => day)).toEqual([
				"2027-03-15",
				"2027-03-16",
				"2027-03-18",
				"2027-03-19",
			]);
		});

		it("are none without a calendar: only Sundays are judged", async () => {
			const employee = await limited("unknown");
			await shift(employee, "09:00", "12:00", { date: "2027-03-26" });
			await shift(employee, "09:00", "12:00", { date: "2027-03-28" });
			expect((await restrictions()).map(([, , day]) => day)).toEqual(["2027-03-28"]);
		});

		it("refuses a shift into a public holiday, and one acknowledged that becomes one too", async () => {
			const employee = await limited("into");
			const id = await shift(employee, "20:00", "01:00", { date: "2027-03-28" });
			const restricted = async () =>
				(await restrictions()).filter(([limit]) => limit === "no_sunday_holiday_work");
			expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
			expect(await restricted()).toEqual([]);
			await calendar({ employeeId: employee.employeeId }, { day: 29 });
			expect(await restricted()).toEqual([
				["no_sunday_holiday_work", `shift:${id}`, "2027-03-28", true],
			]);
			expect(await listed()).toMatchObject([{ acknowledgementStatus: "stale", minutes: 300 }]);
		});
	});

	describe("the exception", () => {
		it("allows the shift it was acknowledged for, and no other", async () => {
			const employee = await limited("covered");
			const id = await shift(employee, "09:00", "12:00");
			expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
			// No restriction is left to tell a planner.
			expect(await restrictions()).toEqual([]);
			const next = await shift(employee, "09:00", "12:00", { date: "2027-03-14" });
			expect(await restrictions()).toEqual([
				["no_sunday_holiday_work", `shift:${next}`, "2027-03-14", true],
			]);
			await remove(next);
			await setTimes(id, "09:00", "13:00");
			expect(await publish()).toMatchObject(REFUSED);
			await setTimes(id, "09:00", "12:00");
			expect(await publish()).toMatchObject(PUBLISHED);
			expect(await shiftStatus(id)).toBe("published");
		});

		it("requires every condition and a ground of § 10 ArbZG, and takes no note", async () => {
			const employee = await limited("conditions");
			const id = `shift:${await shift(employee, "09:00", "12:00")}`;
			for (const missing of ["willingness", "loneWorkRiskRuledOut"]) {
				expect(await acknowledge(id, { [missing]: false })).toMatchObject({
					success: false,
					refusal: "maternity_sunday_holiday_conditions",
				});
			}
			for (const invalid of [
				{ arbzgGround: "abs_1_nr_17" },
				{ arbzgGround: undefined },
				{ note: "bakery" },
			]) {
				expect(await acknowledge(id, invalid as never)).toMatchObject({ success: false });
			}
			expect(await acknowledge(id, { periodStart: "2027-02-31" })).toMatchObject({
				success: false,
				refusal: "statutory_finding_not_found",
			});
			expect(await acknowledge(id, { expectedFingerprint: "v1:other" })).toMatchObject({
				success: false,
				refusal: "statutory_finding_changed",
			});
			expect(await acknowledge(id, { arbzgGround: "abs_3" })).toMatchObject({ success: true });
			const { rows } = await admin.query(
				`select review_kind, finding_kind, note, legal_note, metadata
				 from contract_review_acknowledgement where organization_id = $1`,
				[org.id],
			);
			expect(rows).toEqual([
				{
					review_kind: "maternity_sunday_holiday_exception",
					finding_kind: "muschg_sunday_holiday_work",
					note: "conditions_confirmed",
					legal_note: null,
					metadata: {
						willingness: true,
						loneWorkRiskRuledOut: true,
						arbzgGround: "abs_3",
						workDay: SUNDAY,
						shift: { start: "2027-03-07T08:00:00Z", end: "2027-03-07T11:00:00Z" },
					},
				},
			]);
		});

		it("covers Sunday work only: evening work, night work and the rest stay refused", async () => {
			const employee = await limited("others");
			await published(employee, 8);
			await admin.query("update shift set start_time = '06:00' where organization_id = $1", [
				org.id,
			]);
			const id = await shift(employee, "18:00", "23:00");
			expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
			expect((await restrictions()).map(([limit]) => limit).sort()).toEqual([
				"min_rest",
				"no_evening_work",
				"no_night_work",
			]);
			expect(await publish()).toMatchObject(REFUSED);
		});

		it("keeps recorded work documented and lists it for review until then", async () => {
			const employee = await limited("recorded");
			const work = `work:${(await seed.work(org, employee, "2027-02-21", "09:00", 180)).id}`;
			const inbox = async () =>
				(
					await loadStatutoryReviewInbox(db, {
						organizationId: org.id,
						now: parseInstant(NOW),
						read: {},
					})
				).items.filter((item) => item.kind === "muschg_sunday_holiday_work");
			expect(await inbox()).toMatchObject([
				{
					subjectKey: work,
					listed: "review",
					acknowledgeable: true,
					acknowledgementKind: "maternity_sunday_holiday_exception",
					legalReference: "§ 6 Abs. 1 MuSchG",
					reviewDomain: "maternity_protection",
				},
			]);
			expect(await acknowledge(work)).toMatchObject({ success: true });
			expect(await inbox()).toEqual([]);
			expect(await listed()).toEqual([]);
			expect(await listed(true)).toMatchObject([
				{
					employeeName: expect.stringContaining("recorded"),
					minutes: 180,
					from: new Date("2027-02-21T08:00:00Z"),
					until: new Date("2027-02-21T11:00:00Z"),
					acknowledgementStatus: "current",
					withoutSubstituteDay: false,
					acknowledgements: [{ arbzgGround: "abs_1_nr_3", covers: true }],
				},
			]);
		});
	});

	describe("the substitute day", () => {
		it("is needed: without one nothing can be acknowledged, and with it the exception applies again", async () => {
			const employee = await limited("needed");
			await published(employee, 1, 2, 3, 4, 5);
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			const id = await shift(employee, "09:00", "12:00");
			expect(await listed()).toMatchObject([{ withoutSubstituteDay: true }]);
			expect(await acknowledge(`shift:${id}`)).toMatchObject({
				success: false,
				refusal: "maternity_sunday_holiday_substitute_day",
			});
			await remove(saturday);
			expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
			expect(await publish()).toMatchObject(PUBLISHED);
		});

		it("lost, takes the coverage of a draft: both are refused together", async () => {
			const employee = await limited("together");
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00");
			await acknowledge(`shift:${sunday}`);
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			expect(await restrictions()).toEqual([
				["no_sunday_holiday_work", `shift:${sunday}`, SUNDAY, true],
			]);
			expect(await listed()).toMatchObject([
				{
					acknowledgementStatus: "no_longer_applies",
					withoutSubstituteDay: true,
					acknowledgements: [{ arbzgGround: "abs_1_nr_3", covers: false }],
				},
			]);
			expect(await publish()).toMatchObject(REFUSED);
			expect(await shiftStatus(saturday)).toBe("draft");
			await remove(saturday);
			expect(await restrictions()).toEqual([]);
			expect(await publish()).toMatchObject(PUBLISHED);
		});

		describe("in the review inbox (#2196)", () => {
			const review = async () => {
				const inbox = await loadStatutoryReviewInbox(db, {
					organizationId: org.id,
					now: parseInstant(NOW),
					read: {},
				});
				return {
					items: inbox.items.filter((item) => item.kind === "muschg_sunday_holiday_work"),
					summary: inbox.domains.find((domain) => domain.domain === "maternity_protection"),
				};
			};

			it("keeps the finding open but never pending while its week has no substitute day", async () => {
				const employee = await limited("inbox-pending");
				await published(employee, 1, 2, 3, 4, 5);
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				const sunday = await shift(employee, "09:00", "12:00");
				const lost = await review();
				expect(lost.items).toMatchObject([
					{
						subjectKey: `shift:${sunday}`,
						acknowledgeable: false,
						acknowledgementStatus: "none",
					},
				]);
				expect(lost.summary).toMatchObject({ pendingAcknowledgements: 0 });
				await remove(saturday);
				const restored = await review();
				expect(restored.items).toMatchObject([
					{ subjectKey: `shift:${sunday}`, acknowledgeable: true, acknowledgementStatus: "none" },
				]);
				expect(restored.summary).toMatchObject({ pendingAcknowledgements: 1 });
			});

			it("reports an acknowledgement as no longer applying, never stale, while the substitute day is lost (#2228)", async () => {
				const employee = await limited("inbox-stale");
				await published(employee, 1, 2, 3, 4, 5);
				const sunday = await shift(employee, "09:00", "12:00");
				expect(await acknowledge(`shift:${sunday}`)).toMatchObject({ success: true });
				expect((await review()).items).toEqual([]);
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				const lost = await review();
				expect(lost.items).toMatchObject([
					{
						subjectKey: `shift:${sunday}`,
						acknowledgeable: false,
						acknowledgementStatus: "no_longer_applies",
					},
				]);
				const { critical = 0, warning = 0, ...counts } = lost.summary ?? {};
				expect(counts).toMatchObject({ staleAcknowledgements: 0, pendingAcknowledgements: 0 });
				expect(critical + warning).toBeGreaterThanOrEqual(1);
				await remove(saturday);
				expect((await review()).items).toEqual([]);
				expect(await listed(true)).toMatchObject([
					{ acknowledgementStatus: "current", acknowledgements: [{ covers: true }] },
				]);
			});

			it("is stale again with the substitute day back where the work changed meanwhile", async () => {
				const employee = await limited("inbox-changed");
				await published(employee, 1, 2, 3, 4, 5);
				const sunday = await shift(employee, "09:00", "12:00");
				expect(await acknowledge(`shift:${sunday}`)).toMatchObject({ success: true });
				await setTimes(sunday, "09:00", "14:00");
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				expect((await review()).items).toMatchObject([
					{ acknowledgeable: false, acknowledgementStatus: "no_longer_applies" },
				]);
				await remove(saturday);
				const restored = await review();
				expect(restored.items).toMatchObject([
					{ acknowledgeable: true, acknowledgementStatus: "stale" },
				]);
				expect(restored.summary).toMatchObject({ staleAcknowledgements: 1 });
			});
		});

		const ranges = {
			"the whole range": RANGE,
			"its day alone": { startDate: "2027-03-06", endDateExclusive: "2027-03-07" },
		};
		it.each(Object.keys(ranges) as (keyof typeof ranges)[])(
			"is not taken by a publication after the Sunday went live (%s)",
			async (range) => {
				const employee = await limited("taken");
				await published(employee, 1, 2, 3, 4, 5);
				const sunday = await shift(employee, "09:00", "12:00");
				await acknowledge(`shift:${sunday}`);
				expect(await publish()).toMatchObject(PUBLISHED);
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				const refused = await publish(ranges[range]);
				expect(refused).toMatchObject(REFUSED);
				expect(JSON.stringify(refused)).not.toMatch(REVEALING);
				expect(await shiftStatus(saturday)).toBe("draft");
				expect(await shiftStatus(sunday)).toBe("published");
				// Another week's free day is another's.
				await remove(saturday);
				await shift(employee, "09:00", "12:00", { date: "2027-03-08" });
				expect(await publish()).toMatchObject(PUBLISHED);
			},
		);

		it("is not taken by a draft that is not published", async () => {
			const employee = await limited("draft");
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00");
			await acknowledge(`shift:${sunday}`);
			await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			expect(await publish({ startDate: SUNDAY, endDateExclusive: "2027-03-08" })).toMatchObject(
				PUBLISHED,
			);
		});

		it("is not taken by an edit, nor cut short by one of the day before", async () => {
			const employee = await limited("edited");
			await published(employee, 1, 2, 3, 4);
			const friday = await shift(employee, "12:00", "19:00", {
				date: "2027-03-05",
				status: "published",
			});
			const sunday = await shift(employee, "06:30", "12:00");
			const monday = await shift(employee, "09:00", "12:00", {
				date: "2027-03-08",
				status: "published",
			});
			await acknowledge(`shift:${sunday}`);
			expect(await publish()).toMatchObject(PUBLISHED);
			expect(await edit(employee, monday, "2027-03-06", "09:00", "12:00")).toMatchObject(REFUSED);
			// Friday 19:30 to Sunday 06:30 is 35 hours.
			expect(await edit(employee, friday, "2027-03-05", "12:00", "19:31")).toMatchObject(REFUSED);
			expect(await edit(employee, friday, "2027-03-05", "12:00", "19:30")).toMatchObject({
				success: true,
			});
			expect(await edit(employee, monday, "2027-03-09", "09:00", "12:00")).toMatchObject({
				success: true,
			});
		});

		it("once lost does not lock the other shifts of the week", async () => {
			const employee = await limited("unlocked");
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00");
			await acknowledge(`shift:${sunday}`);
			expect(await publish()).toMatchObject(PUBLISHED);
			// Worked without a shift, whatever was planned.
			await seed.work(org, employee, "2027-03-06", "09:00", 60);
			expect(await restrictions()).toEqual([
				["no_sunday_holiday_work", `shift:${sunday}`, SUNDAY, true],
			]);
			expect(await edit(employee, sunday, SUNDAY, "09:00", "11:00")).toMatchObject({
				success: true,
			});
			expect(await edit(employee, sunday, SUNDAY, "09:00", "11:30")).toMatchObject(REFUSED);
			await shift(employee, "13:00", "14:00", { date: "2027-03-05" });
			expect(await publish()).toMatchObject(PUBLISHED);
		});

		it("is not taken after a holiday was worked either", async () => {
			const employee = await limited("worked");
			await calendar({ employeeId: employee.employeeId }, { day: 4 });
			await published(employee, 1, 2, 3, 5);
			const thursday = await shift(employee, "09:00", "12:00", {
				date: "2027-03-04",
				status: "published",
			});
			await acknowledge(`shift:${thursday}`);
			clock.now = "2027-03-05T16:00:00Z";
			for (const day of [1, 2, 3, 4, 5]) {
				await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
			}
			expect(await restrictions()).toEqual([]);
			await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			const refused = await publish({ startDate: "2027-03-06", endDateExclusive: "2027-03-07" });
			expect(refused).toMatchObject(REFUSED);
			expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		});

		describe("of work recorded without a shift", () => {
			/** Thursday, 4 March, a holiday, worked without a shift and acknowledged; Saturday is free. */
			const workedHoliday = async (label: string) => {
				const employee = await limited(label);
				await calendar({ employeeId: employee.employeeId }, { day: 4 });
				clock.now = "2027-03-05T16:00:00Z";
				for (const day of [1, 2, 3, 5]) {
					await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
				}
				const { id } = await seed.work(org, employee, "2027-03-04", "09:00", 180);
				expect(await acknowledge(`work:${id}`)).toMatchObject({ success: true });
				return { employee, work: `work:${id}` };
			};
			const SATURDAY = { startDate: "2027-03-06", endDateExclusive: "2027-03-07" };

			it("is not taken by a publication, but by no other draft", async () => {
				const { employee } = await workedHoliday("unplanned");
				await shift(employee, "09:00", "12:00", { date: "2027-03-08" });
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				expect(
					await publish({ startDate: "2027-03-08", endDateExclusive: "2027-03-09" }),
				).toMatchObject(PUBLISHED);
				for (const range of [SATURDAY, RANGE]) {
					const refused = await publish(range);
					expect(refused).toMatchObject(REFUSED);
					expect(JSON.stringify(refused)).not.toMatch(REVEALING);
					expect(await shiftStatus(saturday)).toBe("draft");
				}
			});

			it("is not taken by an edit, nor by an approved request", async () => {
				const { employee } = await workedHoliday("moved");
				const monday = await shift(employee, "09:00", "12:00", {
					date: "2027-03-08",
					status: "published",
				});
				expect(await edit(employee, monday, "2027-03-06", "09:00", "12:00")).toMatchObject(REFUSED);
				expect(await edit(employee, monday, "2027-03-09", "09:00", "12:00")).toMatchObject({
					success: true,
				});
				const approve = async (date: string) => {
					const open = await shift(employee, "13:00", "15:00", { date, status: "published" });
					await admin.query("update shift set employee_id = null where id = $1", [open]);
					const run = <A, E>(effect: Effect.Effect<A, E, ShiftRequestService>) =>
						Effect.runPromise(
							effect.pipe(
								Effect.provide(ShiftRequestServiceLive.pipe(Layer.provide(DatabaseServiceLive))),
								Effect.result,
							),
						);
					await run(
						Effect.gen(function* () {
							const service = yield* ShiftRequestService;
							return yield* service.requestPickup(org.id, {
								shiftId: open,
								requesterId: employee.employeeId,
							});
						}),
					);
					const { rows } = await admin.query<{ id: string }>(
						"select id from shift_request where shift_id = $1",
						[open],
					);
					return run(
						Effect.gen(function* () {
							const service = yield* ShiftRequestService;
							return yield* service.approveRequest(org.id, rows[0].id, owner.employeeId);
						}),
					);
				};
				const refused = await approve("2027-03-06");
				expect(refused).toMatchObject({ _tag: "Failure" });
				expect(JSON.stringify(refused)).toMatch(/work restriction/);
				expect(await approve("2027-03-08")).toMatchObject({ _tag: "Success" });
			});

			it("is not taken after a draft that was never published was worked", async () => {
				const employee = await limited("worked-draft");
				await calendar({ employeeId: employee.employeeId }, { day: 4 });
				const thursday = await shift(employee, "09:00", "12:00", { date: "2027-03-04" });
				clock.now = "2027-03-05T16:00:00Z";
				for (const day of [1, 2, 3, 4, 5]) {
					await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
				}
				expect(await acknowledge(`shift:${thursday}`)).toMatchObject({ success: true });
				const monday = await shift(employee, "09:00", "12:00", {
					date: "2027-03-08",
					status: "published",
				});
				expect(await edit(employee, monday, "2027-03-06", "09:00", "12:00")).toMatchObject(REFUSED);
				expect(await edit(employee, monday, "2027-03-09", "09:00", "12:00")).toMatchObject({
					success: true,
				});
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				for (const range of [SATURDAY, RANGE]) {
					const refused = await publish(range);
					expect(refused).toMatchObject(REFUSED);
					if (range === SATURDAY) expect(JSON.stringify(refused)).not.toContain(thursday);
					expect(await shiftStatus(saturday)).toBe("draft");
				}
				// Lost anyway: neither the worked draft nor another is locked.
				await seed.work(org, employee, "2027-03-06", "07:00", 60);
				expect(await publish()).toMatchObject(PUBLISHED);
				expect(await shiftStatus(thursday)).toBe("published");
			});

			it("once lost to recorded work does not lock the week", async () => {
				const { employee } = await workedHoliday("lost");
				await seed.work(org, employee, "2027-03-06", "09:00", 60);
				clock.now = "2027-03-06T11:00:00Z";
				await shift(employee, "13:00", "15:00", { date: "2027-03-06" });
				expect(await publish(SATURDAY)).toMatchObject(PUBLISHED);
			});
		});

		it("is told planners on the work that takes it, never on the work it was acknowledged for", async () => {
			const employee = await limited("attributed");
			const asManager = await asScopedManager(employee);
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00");
			await acknowledge(`shift:${sunday}`);
			expect(await publish()).toMatchObject(PUBLISHED);
			const monday = await shift(employee, "09:00", "12:00", {
				date: "2027-03-08",
				status: "published",
			});
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			const saturdayOnly = { startDate: "2027-03-06", endDateExclusive: "2027-03-07" };
			const onSaturday = {
				finding: {
					restriction: "no_sunday_holiday_work",
					subjectKey: `shift:${saturday}`,
					day: "2027-03-06",
				},
				blocksThisPublication: true,
			};
			asManager();
			const summary = await getScheduleComplianceSummary(saturdayOnly);
			expect(summary).toMatchObject({
				success: true,
				data: { statutoryFindings: { items: [onSaturday] } },
			});
			const whole = await getScheduleComplianceSummary(RANGE);
			if (!whole.success) throw new Error(whole.error);
			// The Sunday is listed as it is without an acknowledgement; what is refused is the Saturday.
			expect(whole.data.statutoryFindings.items).toMatchObject([
				onSaturday,
				{ finding: { subjectKey: `shift:${sunday}` }, blocksThisPublication: false },
			]);
			const payloads: unknown[] = [summary];
			for (const range of [saturdayOnly, RANGE]) {
				const refused = await publishShifts(range);
				expect(refused).toMatchObject({
					...REFUSED,
					details: { statutoryFindings: { items: [onSaturday] } },
				});
				payloads.push(refused);
			}
			await remove(saturday);
			asOwner();
			payloads.push(await edit(employee, monday, "2027-03-06", "09:00", "12:00"));
			expect(payloads.at(-1)).toMatchObject(REFUSED);
			for (const payload of payloads) {
				expect(JSON.stringify(payload)).not.toContain(sunday);
				expect(JSON.stringify(payload)).not.toContain(`"day":"${SUNDAY}"`);
				expect(JSON.stringify(payload)).not.toMatch(REVEALING);
			}
		});

		it("is told planners of work already done as it is without an acknowledgement", async () => {
			const employee = await limited("done");
			const asManager = await asScopedManager(employee);
			await calendar({ employeeId: employee.employeeId }, { day: 4 });
			clock.now = "2027-03-05T16:00:00Z";
			for (const day of [1, 2, 3, 5]) {
				await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
			}
			const { id } = await seed.work(org, employee, "2027-03-04", "09:00", 180);
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			const shown = async () => {
				asManager();
				const summary = await getScheduleComplianceSummary(RANGE);
				if (!summary.success) throw new Error(summary.error);
				const refused = await publishShifts(RANGE);
				const { items } = summary.data.statutoryFindings;
				expect(JSON.stringify([summary, refused])).not.toMatch(REVEALING);
				asOwner();
				return {
					worked: JSON.stringify(
						items.filter(({ finding }) => finding.subjectKey === `work:${id}`),
					),
					onSaturday: items.filter(({ finding }) => finding.subjectKey === `shift:${saturday}`),
					refused,
				};
			};
			const never = await shown();
			expect(never.worked).toContain('"blocksPublication":false');
			expect(never.onSaturday).toEqual([]);
			await admin.query("update shift set date = date + interval '2 days' where id = $1", [
				saturday,
			]);
			expect(await acknowledge(`work:${id}`)).toMatchObject({ success: true });
			await admin.query("update shift set date = date - interval '2 days' where id = $1", [
				saturday,
			]);
			const lost = await shown();
			expect(lost.worked).toBe(never.worked);
			expect(lost.onSaturday).toMatchObject([{ blocksThisPublication: true }]);
			expect(lost.refused).toMatchObject(REFUSED);
			expect(JSON.stringify(lost.refused)).not.toContain(id);
			expect(await shiftStatus(saturday)).toBe("draft");
		});

		describe("stays protected though the work belongs to another shift, or to none, since:", () => {
			const SATURDAY = { startDate: "2027-03-06", endDateExclusive: "2027-03-07" };
			/** Thursday, 4 March, is a holiday; the week is worked, now is Friday, Saturday is free. */
			const workedWeek = async (label: string) => {
				const employee = await limited(label);
				await calendar({ employeeId: employee.employeeId }, { day: 4 });
				for (const day of [1, 2, 3, 4, 5]) {
					await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
				}
				return employee;
			};
			const refusesSaturday = async (employee: FixtureEmployee) => {
				const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
				const refused = await publish(SATURDAY);
				expect(refused).toMatchObject(REFUSED);
				expect(JSON.stringify(refused)).not.toMatch(REVEALING);
				expect(await shiftStatus(saturday)).toBe("draft");
				await remove(saturday);
			};
			const worked = async () =>
				(await listed(true)).filter(({ periodStart }) => periodStart === "2027-03-04");

			it("a worked draft is deleted", async () => {
				clock.now = "2027-03-05T16:00:00Z";
				const employee = await workedWeek("deleted");
				const thursday = await shift(employee, "09:00", "12:00", { date: "2027-03-04" });
				await acknowledge(`shift:${thursday}`);
				await remove(thursday);
				expect(await worked()).toMatchObject([
					{ acknowledgementStatus: "current", acknowledgements: [{ covers: true }] },
				]);
				await refusesSaturday(employee);
			});

			it("a draft is saved over recorded work", async () => {
				clock.now = "2027-03-05T16:00:00Z";
				const employee = await workedWeek("saved");
				const [{ subjectKey }] = await worked();
				await acknowledge(subjectKey);
				const draft = await shift(employee, "08:00", "14:00", { date: "2027-03-04" });
				expect(await worked()).toMatchObject([
					{ subjectKey: `shift:${draft}`, acknowledgementStatus: "current" },
				]);
				await refusesSaturday(employee);
			});

			it("a worked published shift is moved, onto the day itself or elsewhere first", async () => {
				const employee = await limited("away");
				await calendar({ employeeId: employee.employeeId }, { day: 4 });
				const thursday = await shift(employee, "09:00", "12:00", {
					date: "2027-03-04",
					status: "published",
				});
				await acknowledge(`shift:${thursday}`);
				clock.now = "2027-03-05T16:00:00Z";
				for (const day of [1, 2, 3, 4, 5]) {
					await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
				}
				const refused = await edit(employee, thursday, "2027-03-06", "09:00", "12:00");
				expect(refused).toMatchObject(REFUSED);
				expect(JSON.stringify(refused)).not.toMatch(/work:|"day":"2027-03-04"/);
				expect(await edit(employee, thursday, "2027-03-08", "09:00", "12:00")).toMatchObject({
					success: true,
				});
				expect(await worked()).toMatchObject([{ acknowledgementStatus: "current" }]);
				expect(await edit(employee, thursday, "2027-03-06", "09:00", "12:00")).toMatchObject(
					REFUSED,
				);
				await refusesSaturday(employee);
				// Lost anyway: the shift is not locked.
				await seed.work(org, employee, "2027-03-06", "07:00", 60);
				expect(await edit(employee, thursday, "2027-03-06", "15:00", "18:00")).toMatchObject({
					success: true,
				});
			});
		});

		it("is lost without the covered Sunday before the week, whose work takes nothing", async () => {
			const employee = await limited("before");
			const before = await shift(employee, "09:00", "12:00");
			await published(employee, 8, 9, 10, 11, 12);
			const sunday = await shift(employee, "09:00", "12:00", {
				date: "2027-03-14",
				status: "published",
			});
			await acknowledge(`shift:${before}`);
			await acknowledge(`shift:${sunday}`);
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-13" });
			const taken = { startDate: SUNDAY, endDateExclusive: "2027-03-14" };
			const summary = await getScheduleComplianceSummary({
				startDate: SUNDAY,
				endDateExclusive: "2027-03-08",
			});
			// The worked Sundays' missing ArbZG § 11 replacement days are told of any adult (#2123).
			expect(summary).toMatchObject({ success: true });
			const told = summary.success ? summary.data.statutoryFindings.items : [];
			expect(told.filter(({ finding }) => finding.domain !== "sunday_holiday_rest")).toEqual([]);
			const refused = await publish(taken);
			expect(refused).toMatchObject({
				...REFUSED,
				details: {
					statutoryFindings: {
						items: [expect.objectContaining({ blocksThisPublication: true })],
					},
				},
			});
			expect(JSON.stringify(refused)).toContain(saturday);
			expect(JSON.stringify(refused)).not.toContain(before);
		});

		it("is told Staffing as the restriction it takes", async () => {
			const employee = await limited("candidate");
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00");
			const warningsOn = async (date: string) => {
				const warnings = await allWarningsOn(date);
				expect(warnings).not.toContain(sunday);
				return warnings;
			};
			const allWarningsOn = async (date: string) => {
				const suggested = await Effect.runPromise(
					Effect.gen(function* () {
						const service = yield* StaffingSuggestionService;
						return yield* service.suggestForShift({
							organizationId: org.id,
							timezone: org.timezone,
							candidates: [
								{ employeeId: employee.employeeId, displayName: "Candidate", isActive: true },
							],
							shift: { subareaId, date, startTime: "09:00", endTime: "12:00" },
						});
					}).pipe(Effect.provide(staffingLayer)),
				);
				const suggestions = withoutSundayRest(suggested);
				expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
				return JSON.stringify(suggestions[0]?.warnings ?? []);
			};
			expect(await warningsOn("2027-03-14")).toContain("no_sunday_holiday_work");
			expect(await warningsOn("2027-03-13")).not.toContain("no_sunday_holiday_work");
			// Not acknowledged: the Sunday is a breach with and without a free Saturday.
			expect(await warningsOn("2027-03-06")).not.toContain("no_sunday_holiday_work");
			await acknowledge(`shift:${sunday}`);
			const warned = await warningsOn("2027-03-06");
			expect(warned).toContain("no_sunday_holiday_work");
			expect(warned).toContain("proposed:2027-03-06");
			expect(warned).toContain('"day":"2027-03-06"');
		});
	});

	it("gives a scoped manager the operative limit and nothing of the exception", async () => {
		const employee = await limited("managed", "2027-02-17", "2027-05-21");
		const id = await shift(employee, "09:00", "12:00");
		const asManager = await asScopedManager(employee);
		const payloads = async () => {
			const summary = await getScheduleComplianceSummary(RANGE);
			expect(summary).toMatchObject({ success: true });
			const published = await publishShifts(RANGE);
			for (const response of [summary, published]) {
				expect(JSON.stringify(response)).not.toMatch(REVEALING);
				expect(JSON.stringify(response)).not.toMatch(/2027-02-17|2027-05-21|"used"/);
			}
			expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);
			return { summary: JSON.stringify(summary), published };
		};
		asManager();
		const before = await payloads();
		expect(before.summary).toContain("no_sunday_holiday_work");
		expect(before.published).toMatchObject(REFUSED);
		asOwner();
		await acknowledge(`shift:${id}`);
		await published(employee, 1, 2, 3, 4, 5);
		const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
		asManager();
		const lost = await payloads();
		expect(lost.summary).toContain("no_sunday_holiday_work");
		expect(lost.published).toMatchObject(REFUSED);
		await remove(saturday);
		const covered = await payloads();
		expect(covered.summary).not.toContain("no_sunday_holiday_work");
		expect(await shiftStatus(id)).toBe("published");
	});

	it("tells planners nothing of a limits period's edge within a shift", async () => {
		const employee = await fx.employee(org, "edge");
		await fx.membership(org, employee, "member");
		await calendar({ employeeId: employee.employeeId }, { day: 29 });
		await shift(employee, "15:00", "01:00", { date: "2027-03-28" });
		const asManager = await asScopedManager(employee);
		asManager();
		const shown = async (startsOn: string, endsOn: string) => {
			const { id } = await recordMaternityLimitsPeriod(db, period(employee, startsOn, endsOn));
			const restricted = (await restrictions()).filter(
				([limit]) => limit === "no_sunday_holiday_work",
			);
			await voidMaternityProtectionRecord(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				recordId: id,
			});
			return restricted;
		};
		const inside = await shown("2027-02-01", "2027-06-30");
		expect(inside).toHaveLength(1);
		expect(await shown("2027-03-29", "2027-06-30")).toEqual(inside);
		expect(await shown("2027-02-01", "2027-03-28")).toEqual(inside);
	});

	it("refuses every operation below org admin and outside the organization", async () => {
		const employee = await limited("protected");
		const id = await shift(employee, "09:00", "12:00");
		const [item] = await listed();
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		const other = await fx.organization("b");
		const otherAdmin = await fx.employee(other, "other", { role: "admin" });
		await fx.membership(other, otherAdmin, "owner");
		const attempt = () =>
			acknowledgeSundayHolidayExceptionAction({
				employeeId: employee.employeeId,
				subjectKey: `shift:${id}`,
				periodStart: SUNDAY,
				expectedFingerprint: item.inputFingerprint,
				willingness: true,
				loneWorkRiskRuledOut: true,
				arbzgGround: "abs_1_nr_1",
			});
		for (const who of [manager, employee]) {
			caller.userId = who.userId;
			caller.membershipRole = "member";
			caller.employee = { id: who.employeeId, role: "manager" };
			expect(await attempt()).toMatchObject({ success: false });
			expect(await listStatutoryReviewsAction({})).toMatchObject({ success: false });
		}
		caller.userId = otherAdmin.userId;
		caller.organizationId = other.id;
		caller.membershipRole = "owner";
		caller.employee = null;
		expect(await attempt()).toMatchObject({ success: false });
		expect(await listStatutoryReviewsAction({ includeResolved: true })).toMatchObject({
			success: true,
			data: { items: [] },
		});
		asOwner();
		expect(await listed()).toMatchObject([{ acknowledgementStatus: "none" }]);
	});

	it("audits with event type, actor, time and an opaque id only, and a repeated one once", async () => {
		const employee = await limited("audited");
		const id = `shift:${await shift(employee, "09:00", "12:00")}`;
		await admin.query("delete from audit_log where organization_id = $1", [org.id]);
		const first = await acknowledge(id);
		expect(await acknowledge(id)).toEqual(first);
		const another = await acknowledge(id, { arbzgGround: "abs_2" });
		const { rows } = await admin.query(
			`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
			 from audit_log where organization_id = $1 order by timestamp, action`,
			[org.id],
		);
		expect(rows.map(({ changes: _, metadata: __, ...row }) => row)).toEqual(
			[first, another].map((result) => ({
				action: "statutory.protection_exception_recorded",
				entity_type: "statutory_context",
				entity_id: result.success ? result.data.id : "",
				performed_by: owner.userId,
				employee_id: null,
			})),
		);
		const revealing = /muschg|maternity|sunday|holiday|arbzg|abs_|2027-0[2-9]|shift:|v1:/i;
		expect(JSON.stringify(rows)).not.toMatch(revealing);
		expect(JSON.stringify(await fetchAuditLogs(org.id))).not.toMatch(
			/muschg|maternity|sunday|holiday|arbzg|abs_|shift:|v1:/i,
		);
	});

	describe("at clock-out", () => {
		async function clockOut(who: FixtureEmployee, date: string, time: string, minutes: number) {
			const work = await seed.work(org, who, date, time, minutes);
			const warnings = await checkWorkRestrictionsAfterClockOut({
				organizationId: org.id,
				employeeId: who.employeeId,
				workPeriodIds: [work.id],
				work,
			});
			expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
			// Recorded, whatever it breaks.
			expect(
				(await admin.query("select 1 from work_period where id = $1", [work.id])).rowCount,
			).toBe(1);
			return warnings;
		}

		it("records the work and warns neutrally on Sundays and public holidays", async () => {
			const employee = await limited("clock");
			await calendar({ employeeId: employee.employeeId }, { day: 4 });
			expect(await clockOut(employee, "2027-03-03", "09:00", 60)).toEqual([]);
			expect(await clockOut(employee, "2027-03-04", "09:00", 60)).toEqual([
				{
					type: "work_restriction",
					restriction: "no_sunday_holiday_work",
					message:
						"This work conflicts with a work restriction: no work on Sundays and public holidays.",
					actualValue: 60,
					limitValue: 0,
					severity: "violation",
				},
			]);
			expect(
				(await clockOut(employee, "2027-03-06", "23:00", 90)).map((item) => item.restriction),
			).toContain("no_sunday_holiday_work");
			expect(
				(await clockOut(employee, "2027-03-13", "23:00", 60)).map((item) => item.restriction),
			).not.toContain("no_sunday_holiday_work");
		});

		it("does not warn about work an exception covers, but does once its week has no free day", async () => {
			const employee = await limited("exception");
			await calendar({ employeeId: employee.employeeId }, { day: 4 });
			await published(employee, 1, 2, 3, 5);
			const thursday = await shift(employee, "09:00", "12:00", {
				date: "2027-03-04",
				status: "published",
			});
			await acknowledge(`shift:${thursday}`);
			// A draft may never be worked.
			const saturday = await shift(employee, "09:00", "12:00", { date: "2027-03-06" });
			expect(await clockOut(employee, "2027-03-04", "09:00", 120)).toEqual([]);
			for (const day of [1, 2, 3]) await seed.work(org, employee, `2027-03-0${day}`, "09:00", 60);
			await admin.query("update shift set status = 'published' where id = $1", [saturday]);
			expect(
				(await clockOut(employee, "2027-03-04", "11:00", 60)).map((item) => item.restriction),
			).toEqual(["no_sunday_holiday_work"]);
			await remove(saturday);
			expect(await clockOut(employee, "2027-03-04", "11:30", 30)).toEqual([]);
			// Past the shift it was given for.
			expect(
				(await clockOut(employee, "2027-03-04", "12:00", 20)).map((item) => item.restriction),
			).toEqual(["no_sunday_holiday_work"]);
		});

		it("warns about work that takes the substitute day of work an exception covered", async () => {
			const employee = await limited("reverse");
			await calendar({ employeeId: employee.employeeId }, { day: 4 });
			clock.now = "2027-03-06T16:00:00Z";
			for (const day of [1, 2, 3, 5]) {
				await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
			}
			const { id } = await seed.work(org, employee, "2027-03-04", "09:00", 180);
			await acknowledge(`work:${id}`);
			const warnings = await clockOut(employee, "2027-03-06", "09:00", 60);
			expect(warnings).toEqual([
				{
					type: "work_restriction",
					restriction: "no_sunday_holiday_work",
					message:
						"This work conflicts with a work restriction: no work on Sundays and public holidays.",
					actualValue: 60,
					limitValue: 0,
					severity: "violation",
				},
			]);
			// After a break, whose part told nobody.
			expect(
				(await clockOut(employee, "2027-03-06", "11:00", 60)).map((item) => item.restriction),
			).toEqual(["no_sunday_holiday_work"]);
		});

		it("warns so also where the acknowledged Sunday is still ahead, and the period starts on it", async () => {
			const employee = await limited("ahead", SUNDAY, "2027-06-30");
			await published(employee, 1, 2, 3, 4, 5);
			const sunday = await shift(employee, "09:00", "12:00", { status: "published" });
			await acknowledge(`shift:${sunday}`);
			for (const day of [1, 2, 3, 4]) {
				await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
			}
			expect(await clockOut(employee, "2027-03-05", "09:00", 180)).toEqual([]);
			expect(
				(await clockOut(employee, "2027-03-06", "09:00", 60)).map((item) => item.restriction),
			).toEqual(["no_sunday_holiday_work"]);
			// Planned and worked as planned: the Saturday took the day.
			expect(await clockOut(employee, "2027-03-05", "09:00", 180)).toEqual([]);
		});

		it("does not warn about a week whose Sunday no exception covered", async () => {
			const employee = await limited("uncovered");
			await published(employee, 1, 2, 3, 4, 5);
			for (const day of [1, 2, 3, 4, 5]) {
				await seed.work(org, employee, `2027-03-0${day}`, "09:00", 180);
			}
			await shift(employee, "09:00", "12:00", { status: "published" });
			expect(await clockOut(employee, "2027-03-06", "09:00", 60)).toEqual([]);
		});
	});
});
