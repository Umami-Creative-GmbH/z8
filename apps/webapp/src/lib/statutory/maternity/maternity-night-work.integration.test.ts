/**
 * #2119: night work (§ 5 MuSchG) and the evening exception (§ 28) against real PostgreSQL. In a limits
 * period a shift past 20:00 or before 06:00 is refused publication. An org admin's acknowledgement of
 * the exception's conditions allows 20:00 to 22:00 and nothing later, until a refusal or provisional
 * prohibition is recorded, which judges published shifts anew and unpublishes none. Restricted
 * readers learn the operative limit only; the audit log, event type, actor, time and an opaque id.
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
import { loadStatutoryMonitorFindings, loadStatutoryReviewInbox } from "../review-inbox";
import { youthSeed } from "../youth/testing/youth-seed";
import {
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
	voidMaternityProtectionRecord,
} from "./protection-records";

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

const { fetchAuditLogs, fetchShifts } = await import("@/lib/export/data-fetchers");
const { getScheduleComplianceSummary, publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");
const { acknowledgeEveningExceptionAction, listEveningExceptionsAction } =
	await import("@/app/[locale]/(app)/settings/contracts/maternity-evening-exception-actions");
const { listEveningEndingsAction, recordEveningEndingAction, withdrawEveningEndingAction } =
	await import("@/app/[locale]/(app)/settings/employees/maternity-protection-actions");
const { checkWorkRestrictionsAfterClockOut } =
	await import("@/lib/time-tracking/clock-out-effects");

const NOW = "2027-02-25T09:00:00Z";
const DAY = "2027-03-04";
const RANGE = { startDate: "2027-03-01", endDateExclusive: "2027-04-05" };
const PUBLISHED = { success: true, data: { published: true } };
const REFUSED = { success: false, code: "ValidationError" };
/** Anything that names the law, a rule, a record kind, the exception or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|limits_period|evening_exception|prohibition|application|clearance|willing|v1:[0-9a-f]{16}/i;

const complianceLayer = ScheduleComplianceServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);
const staffingLayer = StaffingSuggestionServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

describe("maternity night work and the evening exception (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2119");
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
	beforeEach(async () => {
		clock.now = NOW;
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		subareaId = await seed.subarea(org, owner);
		asOwner();
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(fx.cleanup);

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
			date: options.date ?? DAY,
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
	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;

	const publish = async () => {
		const handshake = await publishShifts(RANGE);
		return handshake.success && !handshake.data.published
			? publishShifts(RANGE, { evaluationFingerprint: handshake.data.evaluationFingerprint })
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

	const listed = async (includeAcknowledged = false) => {
		const result = await listEveningExceptionsAction({ includeAcknowledged });
		if (!result.success) throw new Error(result.error);
		return result.data.items;
	};

	/** Acknowledges the evening finding listed for `subjectKey`, as the owner was shown it. */
	const acknowledge = async (
		id: string,
		overrides: Partial<Parameters<typeof acknowledgeEveningExceptionAction>[0]> = {},
	) => {
		const item = (await listed(true)).find((candidate) => candidate.subjectKey === id);
		if (!item) throw new Error(`no evening finding on ${id}`);
		return acknowledgeEveningExceptionAction({
			employeeId: item.employeeId,
			subjectKey: item.subjectKey,
			periodStart: item.periodStart,
			expectedFingerprint: item.inputFingerprint,
			willingness: true,
			medicalClearance: true,
			loneWorkRiskRuledOut: true,
			applicationReceivedOn: "2027-02-20",
			...overrides,
		});
	};
	const endFor = async (
		who: FixtureEmployee,
		endingKind: "refusal" | "provisional_prohibition" = "refusal",
	) => {
		const result = await recordEveningEndingAction({ employeeId: who.employeeId, endingKind });
		if (!result.success) throw new Error(result.error);
		return result.data.id;
	};

	it("publishes work from 06:00 to 20:00 and refuses a minute more on either side", async () => {
		const employee = await limited("bounds");
		const id = await shift(employee, "14:00", "20:01");
		const refused = await publish();
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).toMatch(/work restriction/);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		expect(await restrictions()).toEqual([["no_evening_work", `shift:${id}`, DAY, true]]);
		await setTimes(id, "05:59", "12:00");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await restrictions()).toEqual([["no_night_work", `shift:${id}`, DAY, true]]);
		await setTimes(id, "14:00", "20:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("refuses a shift across midnight, and one across DST, by the hours on the period's days", async () => {
		const employee = await limited("midnight", "2027-03-28", "2027-04-30");
		const id = await shift(employee, "22:00", "03:30", { date: "2027-03-27" });
		expect(await restrictions()).toEqual([["no_night_work", `shift:${id}`, "2027-03-27", true]]);
		expect(await publish()).toMatchObject(REFUSED);
		await setTimes(id, "22:00", "00:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("judges nobody without a limits period", async () => {
		const employee = await fx.employee(org, "free");
		await shift(employee, "19:00", "23:00");
		expect(await restrictions()).toEqual([]);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("allows 20:00 to 22:00 once the exception is acknowledged, and not a minute after 22:00", async () => {
		const employee = await limited("covered");
		const id = await shift(employee, "16:00", "22:00");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
		// No restriction is left to tell a planner.
		expect(await restrictions()).toEqual([]);

		// Another end is other work, and what lies after 22:00 stays refused whatever is acknowledged.
		await setTimes(id, "16:00", "22:01");
		expect(await publish()).toMatchObject(REFUSED);
		expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
		expect(await restrictions()).toEqual([["no_night_work", `shift:${id}`, DAY, true]]);
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(id)).toBe("draft");

		await setTimes(id, "16:00", "22:00");
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(id)).toBe("published");
	});

	it("goes stale with the shift: other times need another acknowledgement", async () => {
		const employee = await limited("stale");
		const id = await shift(employee, "16:00", "21:00");
		expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
		await setTimes(id, "16:00", "21:30");
		expect(await listed()).toMatchObject([{ acknowledgementStatus: "stale", ended: false }]);
		expect(await publish()).toMatchObject(REFUSED);
		const [{ inputFingerprint }] = await listed();
		await setTimes(id, "16:00", "21:15");
		// The admin saw 21:30.
		expect(
			await acknowledge(`shift:${id}`, { expectedFingerprint: inputFingerprint }),
		).toMatchObject({ success: false, refusal: "statutory_finding_changed" });
	});

	it("requires every condition and an application received by today and the day of the work", async () => {
		const employee = await limited("conditions");
		const id = `shift:${await shift(employee, "16:00", "21:00")}`;
		for (const missing of ["willingness", "medicalClearance", "loneWorkRiskRuledOut"]) {
			expect(await acknowledge(id, { [missing]: false })).toMatchObject({
				success: false,
				refusal: "maternity_evening_conditions",
			});
		}
		for (const applicationReceivedOn of ["2027-02-26", "2027-02-30"]) {
			expect(await acknowledge(id, { applicationReceivedOn })).toMatchObject({
				success: false,
				refusal: "maternity_evening_application_date",
			});
		}
		// No note, reason or health detail.
		expect(await acknowledge(id, { note: "certificate of 12 February" } as never)).toMatchObject({
			success: false,
		});
		expect(await acknowledge(id, { periodStart: "2027-02-31" })).toMatchObject({
			success: false,
			refusal: "statutory_finding_not_found",
		});
		const earlier = `work:${(await seed.work(org, employee, "2027-02-24", "18:00", 150)).id}`;
		expect(await acknowledge(earlier, { applicationReceivedOn: "2027-02-25" })).toMatchObject({
			success: false,
			refusal: "maternity_evening_application_date",
		});
		expect(await acknowledge(earlier, { applicationReceivedOn: "2027-02-24" })).toMatchObject({
			success: true,
		});
		expect(await acknowledge(id, { applicationReceivedOn: "2027-02-25" })).toMatchObject({
			success: true,
		});
		const { rows } = await admin.query(
			`select review_kind, finding_kind, note, legal_note, metadata
			 from contract_review_acknowledgement where organization_id = $1 and subject_key = $2`,
			[org.id, id],
		);
		expect(rows).toEqual([
			{
				review_kind: "maternity_evening_exception",
				finding_kind: "muschg_evening_work",
				note: "conditions_confirmed",
				legal_note: null,
				metadata: {
					willingness: true,
					medicalClearance: true,
					loneWorkRiskRuledOut: true,
					applicationReceivedOn: "2027-02-25",
					workDay: DAY,
				},
			},
		]);
	});

	it("acknowledges neither a work ban, nor the rest, nor night work", async () => {
		const employee = await limited("never");
		await recordMaternityWorkBan(db, {
			...period(employee, "2027-03-10", "2027-03-20"),
			banKind: "mandatory",
		});
		const banned = await shift(employee, "16:00", "21:00", { date: "2027-03-12" });
		const late = await shift(employee, "16:00", "21:00", { date: "2027-03-23" });
		const early = await shift(employee, "07:59", "12:00", { date: "2027-03-24" });
		const night = await shift(employee, "22:00", "23:00", { date: "2027-03-30" });
		for (const id of [banned, late]) {
			expect(await acknowledge(`shift:${id}`)).toMatchObject({ success: true });
		}
		expect(await restrictions()).toEqual(
			expect.arrayContaining([
				["no_work", `shift:${banned}`, "2027-03-12", true],
				["min_rest", `shift:${early}`, "2027-03-24", true],
				["no_night_work", `shift:${night}`, "2027-03-30", true],
			]),
		);
		expect(await restrictions()).toHaveLength(3);
		expect(await publish()).toMatchObject(REFUSED);
		expect((await listed(true)).map((item) => item.subjectKey)).not.toContain(`shift:${night}`);
		for (const [id, day] of [
			[early, "2027-03-24"],
			[night, "2027-03-30"],
		]) {
			expect(
				await acknowledge(`shift:${late}`, { subjectKey: `shift:${id}`, periodStart: day }),
			).toMatchObject({ success: false, refusal: "statutory_finding_not_found" });
		}
	});

	describe.each(["refusal", "provisional_prohibition"] as const)("a recorded %s", (endingKind) => {
		it("ends the exception: published shifts become findings and stay published", async () => {
			const employee = await limited("ended");
			const id = await shift(employee, "16:00", "21:00");
			await acknowledge(`shift:${id}`);
			expect(await publish()).toMatchObject(PUBLISHED);
			clock.now = "2027-03-01T09:00:00Z";
			await endFor(employee, endingKind);

			expect(await shiftStatus(id)).toBe("published");
			expect(await restrictions()).toEqual([["no_evening_work", `shift:${id}`, DAY, true]]);
			expect(await listed()).toMatchObject([
				{ subjectKey: `shift:${id}`, acknowledgementStatus: "stale", ended: true },
			]);
			const inbox = await loadStatutoryReviewInbox(db, {
				organizationId: org.id,
				now: parseInstant(clock.now),
				read: {},
			});
			expect(
				inbox.domains.find((summary) => summary.domain === "maternity_protection"),
			).toMatchObject({ critical: 1, staleAcknowledgements: 1 });

			// The application it decided on is acknowledged for no shift any more.
			const next = await shift(employee, "16:00", "21:00", { date: "2027-03-11" });
			for (const subject of [id, next]) {
				expect(await acknowledge(`shift:${subject}`)).toMatchObject({
					success: false,
					refusal: "maternity_evening_ended",
				});
			}
			expect(await publish()).toMatchObject(REFUSED);
			expect(await shiftStatus(next)).toBe("draft");

			// A later application is.
			clock.now = "2027-03-03T09:00:00Z";
			for (const subject of [id, next]) {
				expect(
					await acknowledge(`shift:${subject}`, { applicationReceivedOn: "2027-03-02" }),
				).toMatchObject({ success: true });
			}
			expect(await restrictions()).toEqual([]);
			expect(await publish()).toMatchObject(PUBLISHED);
		});
	});

	it("ends with what is recorded the day the application came in, and only the employee's", async () => {
		const employee = await limited("same-day");
		const colleague = await limited("colleague");
		const id = await shift(employee, "16:00", "21:00");
		const other = await shift(colleague, "16:00", "21:00");
		for (const subject of [id, other]) {
			await acknowledge(`shift:${subject}`, { applicationReceivedOn: "2027-02-25" });
		}
		await endFor(employee);
		expect(await restrictions()).toEqual([["no_evening_work", `shift:${id}`, DAY, true]]);
		// The original date again, the same day and later: it is the application decided on.
		for (const now of ["2027-02-25T10:00:00Z", "2027-02-27T09:00:00Z"]) {
			clock.now = now;
			expect(
				await acknowledge(`shift:${id}`, { applicationReceivedOn: "2027-02-25" }),
			).toMatchObject({ success: false, refusal: "maternity_evening_ended" });
			expect(await publish()).toMatchObject(REFUSED);
		}
		expect(await acknowledge(`shift:${id}`, { applicationReceivedOn: "2027-02-26" })).toMatchObject(
			{ success: true },
		);
		expect(await restrictions()).toEqual([]);
	});

	it("applies again when the ending is withdrawn, once", async () => {
		const employee = await limited("withdrawn");
		const id = await shift(employee, "16:00", "21:00");
		await acknowledge(`shift:${id}`);
		const endingId = await endFor(employee);
		expect(await publish()).toMatchObject(REFUSED);
		const withdraw = () =>
			withdrawEveningEndingAction({ employeeId: employee.employeeId, endingId });
		clock.now = "2027-02-26T09:00:00Z";
		expect(await withdraw()).toMatchObject({ success: true });
		expect(await withdraw()).toMatchObject({ success: false });
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await listEveningEndingsAction({ employeeId: employee.employeeId })).toMatchObject({
			success: true,
			data: {
				timezone: "Europe/Berlin",
				endings: [
					{
						id: endingId,
						endingKind: "refusal",
						recordedAt: new Date(NOW),
						withdrawnAt: new Date(clock.now),
					},
				],
			},
		});
	});

	it("keeps work done before the ending documented", async () => {
		const employee = await limited("done");
		const work = await seed.work(org, employee, "2027-02-24", "18:00", 150);
		await acknowledge(`work:${work.id}`);
		await endFor(employee);
		expect(await listed()).toEqual([]);
		expect(await listed(true)).toMatchObject([{ acknowledgementStatus: "current" }]);
	});

	describe("an ending that does not stand today", () => {
		/** Evening work from 20:00 to 20:30 on 24 February. */
		const work = async (who: FixtureEmployee) =>
			`work:${(await seed.work(org, who, "2027-02-24", "18:00", 150)).id}`;

		it("acknowledges no work begun before it was withdrawn", async () => {
			const employee = await limited("withdrawn-during");
			const id = await work(employee);
			clock.now = "2027-02-24T09:00:00Z";
			const endingId = await endFor(employee);
			clock.now = "2027-02-24T19:15:00Z";
			await withdrawEveningEndingAction({ employeeId: employee.employeeId, endingId });
			clock.now = NOW;
			expect(await acknowledge(id)).toMatchObject({
				success: false,
				refusal: "maternity_evening_ended",
			});
			const { rows } = await admin.query(
				"select 1 from contract_review_acknowledgement where organization_id = $1",
				[org.id],
			);
			expect(rows).toEqual([]);
		});

		it("acknowledges work done after it was withdrawn", async () => {
			const employee = await limited("withdrawn-before");
			const id = await work(employee);
			clock.now = "2027-02-24T09:00:00Z";
			const endingId = await endFor(employee);
			clock.now = "2027-02-24T19:00:00Z";
			await withdrawEveningEndingAction({ employeeId: employee.employeeId, endingId });
			clock.now = NOW;
			expect(await acknowledge(id)).toMatchObject({ success: true });
			expect(await listed(true)).toMatchObject([{ acknowledgementStatus: "current" }]);
		});

		it("acknowledges work done before it was recorded, though it stands", async () => {
			const employee = await limited("done-before");
			const id = await work(employee);
			await endFor(employee);
			expect(await acknowledge(id)).toMatchObject({ success: true });
			expect(await listed()).toEqual([]);
			expect(await listed(true)).toMatchObject([
				{ acknowledgementStatus: "current", acknowledgements: [{ covers: true }] },
			]);
		});

		it("acknowledges no work still under way when it was recorded", async () => {
			const employee = await limited("done-after");
			const id = await work(employee);
			clock.now = "2027-02-24T19:29:00Z";
			await endFor(employee);
			clock.now = NOW;
			expect(await acknowledge(id)).toMatchObject({
				success: false,
				refusal: "maternity_evening_ended",
			});
		});
	});

	it("refuses an ending for an employee without a limits period", async () => {
		const employee = await fx.employee(org, "unlimited");
		expect(
			await recordEveningEndingAction({ employeeId: employee.employeeId, endingKind: "refusal" }),
		).toMatchObject({ success: false, refusal: "maternity_evening_no_limits_period" });
	});

	it("refuses an edit that takes a published shift further into the evening or past 22:00", async () => {
		const employee = await limited("edited");
		const id = await shift(employee, "16:00", "21:00");
		await acknowledge(`shift:${id}`);
		expect(await publish()).toMatchObject(PUBLISHED);
		const edit = (startTime: string, endTime: string, date = DAY) =>
			upsertShift({ id, employeeId: employee.employeeId, subareaId, date, startTime, endTime });
		for (const refused of [
			await edit("16:00", "21:30"),
			await edit("18:00", "22:30"),
			await edit("16:00", "21:00", "2027-03-05"),
		]) {
			expect(refused).toMatchObject(REFUSED);
			expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		}
		expect(await edit("16:00", "20:30")).toMatchObject({ success: true });
		expect(await edit("15:00", "20:00")).toMatchObject({ success: true });
		expect(await edit("15:00", "20:01")).toMatchObject(REFUSED);
	});

	it("allows an edit of a published shift that reduces its night work in the period", async () => {
		const employee = await limited("edited-edge", "2027-03-05");
		const id = await shift(employee, "01:00", "06:00", {
			date: "2027-03-05",
			status: "published",
		});
		const edit = (date: string, startTime: string, endTime: string) =>
			upsertShift({ id, employeeId: employee.employeeId, subareaId, date, startTime, endTime });
		// Judged on both days: four hours of the fifth, once.
		expect(await edit("2027-03-04", "23:00", "04:00")).toMatchObject({ success: true });
		expect(await edit("2027-03-05", "00:00", "05:00")).toMatchObject(REFUSED);
	});

	it("tells planners nothing of a limits period's edge within a shift", async () => {
		const employee = await fx.employee(org, "edge");
		await fx.membership(org, employee, "member");
		await shift(employee, "22:00", "05:00", { date: "2027-03-17" });
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		caller.userId = manager.userId;
		caller.membershipRole = "member";
		caller.employee = { id: manager.employeeId, role: "manager" };
		const shown = async (startsOn: string, endsOn: string) => {
			const { id } = await recordMaternityLimitsPeriod(db, period(employee, startsOn, endsOn));
			const summary = await getScheduleComplianceSummary(RANGE);
			const refusal = await publishShifts(RANGE);
			expect(summary).toMatchObject({ success: true });
			expect(refusal).toMatchObject(REFUSED);
			await voidMaternityProtectionRecord(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				recordId: id,
			});
			return JSON.stringify([summary, refusal]);
		};
		const inside = await shown("2027-02-01", "2027-06-30");
		expect(inside).toContain("no_night_work");
		expect(await shown("2027-03-18", "2027-06-30")).toBe(inside);
		expect(await shown("2027-02-01", "2027-03-17")).toBe(inside);
	});

	it("shows org admins the detail: evening work to acknowledge, night work to act on", async () => {
		const employee = await limited("review");
		const id = await shift(employee, "19:00", "23:00");
		const now = parseInstant(NOW);
		const inbox = await loadStatutoryReviewInbox(db, { organizationId: org.id, now, read: {} });
		const items = inbox.items.filter((item) => item.reviewDomain === "maternity_protection");
		expect(items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "muschg_evening_work",
					subjectKey: `shift:${id}`,
					listed: "review",
					acknowledgeable: true,
					acknowledgementKind: "maternity_evening_exception",
					legalReference: "§ 5 Abs. 1 MuSchG",
				}),
				expect.objectContaining({
					kind: "muschg_night_work",
					listed: "monitor",
					acknowledgeable: false,
				}),
			]),
		);
		const monitor = await loadStatutoryMonitorFindings(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now,
		});
		expect(monitor.map((item) => item.kind)).toContain("muschg_night_work");
		expect(monitor.map((item) => item.kind)).not.toContain("muschg_evening_work");
		await acknowledge(`shift:${id}`);
		expect(await listed()).toEqual([]);
		expect(await listed(true)).toMatchObject([
			{
				employeeName: expect.stringContaining("review"),
				minutes: 120,
				from: new Date("2027-03-04T19:00:00Z"),
				until: new Date("2027-03-04T21:00:00Z"),
				acknowledgementStatus: "current",
				acknowledgements: [{ applicationReceivedOn: "2027-02-20", covers: true }],
			},
		]);
	});

	it("warns Staffing about evening and night work, neutrally", async () => {
		const employee = await limited("candidate");
		const warningsFor = async (startTime: string, endTime: string) => {
			const suggestions = await Effect.runPromise(
				Effect.gen(function* () {
					const service = yield* StaffingSuggestionService;
					return yield* service.suggestForShift({
						organizationId: org.id,
						timezone: org.timezone,
						candidates: [
							{ employeeId: employee.employeeId, displayName: "Candidate", isActive: true },
						],
						shift: { subareaId, date: DAY, startTime, endTime },
					});
				}).pipe(Effect.provide(staffingLayer)),
			);
			expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
			return JSON.stringify(suggestions[0]?.warnings ?? []);
		};
		expect(await warningsFor("16:00", "20:00")).not.toContain("work_restriction");
		expect(await warningsFor("16:00", "20:01")).toContain("no_evening_work");
		const through = await warningsFor("21:00", "23:00");
		expect(through).toContain("no_evening_work");
		expect(through).toContain("no_night_work");
	});

	it("gives a scoped manager the operative limit and nothing of the exception", async () => {
		const employee = await limited("managed", "2027-02-17", "2027-05-21");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		const id = await shift(employee, "19:00", "23:00");
		const asManager = () => {
			caller.userId = manager.userId;
			caller.membershipRole = "member";
			caller.employee = { id: manager.employeeId, role: "manager" };
		};
		const expectNeutral = async (shown: readonly string[], hidden: readonly string[]) => {
			const summary = await getScheduleComplianceSummary(RANGE);
			const refusal = await publishShifts(RANGE);
			expect(summary).toMatchObject({ success: true });
			expect(refusal).toMatchObject(REFUSED);
			for (const response of [summary, refusal]) {
				const payload = JSON.stringify(response);
				for (const limit of shown) expect(payload).toContain(limit);
				for (const limit of hidden) expect(payload).not.toContain(limit);
				expect(payload).not.toMatch(REVEALING);
				expect(payload).not.toMatch(/2027-02-17|2027-05-21|2027-02-20|"used"/);
			}
			expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);
		};
		asManager();
		await expectNeutral(["no_evening_work", "no_night_work"], []);
		asOwner();
		await acknowledge(`shift:${id}`);
		asManager();
		await expectNeutral(["no_night_work"], ["no_evening_work"]);
		asOwner();
		await endFor(employee);
		asManager();
		await expectNeutral(["no_evening_work", "no_night_work"], []);
	});

	it("refuses every operation below org admin and outside the organization", async () => {
		const employee = await limited("protected");
		const id = await shift(employee, "16:00", "21:00");
		const [item] = await listed();
		const endingId = await endFor(employee);
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		const other = await fx.organization("b");
		const otherAdmin = await fx.employee(other, "other", { role: "admin" });
		await fx.membership(other, otherAdmin, "owner");

		const attempts = async () => [
			await acknowledgeEveningExceptionAction({
				employeeId: employee.employeeId,
				subjectKey: `shift:${id}`,
				periodStart: DAY,
				expectedFingerprint: item.inputFingerprint,
				willingness: true,
				medicalClearance: true,
				loneWorkRiskRuledOut: true,
				applicationReceivedOn: "2027-02-25",
			}),
			await recordEveningEndingAction({ employeeId: employee.employeeId, endingKind: "refusal" }),
			await withdrawEveningEndingAction({ employeeId: employee.employeeId, endingId }),
			await listEveningEndingsAction({ employeeId: employee.employeeId }),
		];
		for (const who of [manager, employee]) {
			caller.userId = who.userId;
			caller.membershipRole = "member";
			caller.employee = { id: who.employeeId, role: "manager" };
			for (const result of await attempts()) expect(result).toMatchObject({ success: false });
			expect(await listEveningExceptionsAction({})).toMatchObject({ success: false });
		}
		caller.userId = otherAdmin.userId;
		caller.organizationId = other.id;
		caller.membershipRole = "owner";
		caller.employee = null;
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		expect(await listEveningExceptionsAction({ includeAcknowledged: true })).toMatchObject({
			success: true,
			data: { items: [] },
		});
		asOwner();
		expect(await listEveningEndingsAction({ employeeId: employee.employeeId })).toMatchObject({
			data: { endings: [{ id: endingId, withdrawnAt: null }] },
		});
		expect(await listed()).toMatchObject([{ acknowledgementStatus: "none" }]);
	});

	it("audits each write with event type, actor, time and an opaque id only, and a repeated one once", async () => {
		const employee = await limited("audited");
		const id = `shift:${await shift(employee, "16:00", "21:00")}`;
		await admin.query("delete from audit_log where organization_id = $1", [org.id]);
		const first = await acknowledge(id);
		expect(await acknowledge(id)).toEqual(first);
		const endingId = await endFor(employee, "provisional_prohibition");
		await withdrawEveningEndingAction({ employeeId: employee.employeeId, endingId });
		const { rows } = await admin.query(
			`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
			 from audit_log where organization_id = $1 order by timestamp, action`,
			[org.id],
		);
		const entry = {
			entity_type: "statutory_context",
			performed_by: owner.userId,
			employee_id: null,
		};
		expect(rows.map(({ changes: _, metadata: __, ...row }) => row)).toEqual([
			{
				...entry,
				action: "statutory.protection_exception_recorded",
				entity_id: first.success ? first.data.id : "",
			},
			{ ...entry, action: "statutory.protection_exception_ended", entity_id: endingId },
			{ ...entry, action: "statutory.protection_exception_ending_withdrawn", entity_id: endingId },
		]);
		expect(JSON.stringify(rows)).not.toMatch(
			/muschg|maternity|evening|refusal|prohibition|2027-0[2-9]|shift:|v1:/i,
		);
		expect(JSON.stringify(await fetchAuditLogs(org.id))).not.toMatch(
			/muschg|maternity|evening|refusal|prohibition|shift:|v1:/i,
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

		it("records the work and warns neutrally past 20:00, past 22:00 and before 06:00", async () => {
			const employee = await limited("clock");
			expect(await clockOut(employee, "2027-03-01", "14:00", 360)).toEqual([]);
			expect(await clockOut(employee, "2027-03-03", "14:00", 361)).toEqual([
				{
					type: "work_restriction",
					restriction: "no_evening_work",
					message: "This work conflicts with a work restriction: no work after 20:00.",
					actualValue: 361,
					limitValue: 0,
					severity: "violation",
				},
			]);
			const through = await clockOut(employee, "2027-03-05", "18:00", 300);
			expect(through.map((warning) => warning.restriction)).toEqual([
				"no_evening_work",
				"no_night_work",
			]);
			expect(through[1].message).toBe(
				"This work conflicts with a work restriction: no work between 22:00 and 06:00.",
			);
			expect(
				(await clockOut(employee, "2027-03-08", "05:30", 120)).map((item) => item.restriction),
			).toEqual(["no_night_work"]);
		});

		it("warns about the evening before midnight of work that ends after it", async () => {
			const employee = await limited("overnight");
			expect(
				(await clockOut(employee, "2027-03-01", "21:30", 180)).map((item) => item.restriction),
			).toEqual(["no_evening_work", "no_night_work"]);
		});

		it("does not warn about the shift's evening work an exception covers, but past it", async () => {
			const employee = await limited("exception");
			const covered = await shift(employee, "16:00", "21:00", { status: "published" });
			const overrun = await shift(employee, "16:00", "21:00", {
				date: "2027-03-08",
				status: "published",
			});
			const ended = await shift(employee, "16:00", "21:00", {
				date: "2027-03-11",
				status: "published",
			});
			for (const id of [covered, overrun, ended]) await acknowledge(`shift:${id}`);
			clock.now = "2027-03-09T09:00:00Z";
			await endFor(employee);
			expect(await clockOut(employee, DAY, "16:00", 300)).toEqual([]);
			expect(
				(await clockOut(employee, "2027-03-08", "16:00", 310)).map((item) => item.restriction),
			).toEqual(["no_evening_work"]);
			expect(
				(await clockOut(employee, "2027-03-11", "16:00", 300)).map((item) => item.restriction),
			).toEqual(["no_evening_work"]);
		});
	});
});
