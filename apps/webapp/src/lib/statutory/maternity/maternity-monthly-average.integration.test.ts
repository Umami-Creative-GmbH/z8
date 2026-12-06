/**
 * #2118: the contractual weekly hours on monthly average (§ 4 Abs. 1 Satz 4 MuSchG) in Scheduling and
 * the Maternity protection review domain (real PostgreSQL). It only warns: publication, edits and
 * approvals go ahead. Restricted readers learn the limit by name, never the contractual hours; that
 * the terms have none is told to org admins alone.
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
import { loadStatutoryMonitorFindings, loadStatutoryReviewInbox } from "../review-inbox";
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

/** Night work (§ 5) has its own suite; here work lies at any hour. */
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
/** February 2027, 28 days: 20 contractual hours a week are exactly 80 in it. */
const RANGE = { startDate: "2027-02-01", endDateExclusive: "2027-03-01" };
type DateRange = typeof RANGE;
/** Anything that names the law, a rule, a record kind or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|limits_period|mandatory|waivable|v1:[0-9a-f]{16}/i;

const complianceLayer = ScheduleComplianceServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);
const staffingLayer = StaffingSuggestionServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

describe("the monthly average of maternity protection (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2118ma");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let subareaId: string;

	const cleanup = async () => {
		// The fixture cleanup does not know shift requests.
		await admin.query(
			`delete from shift_request where shift_id in
			 (select id from shift where organization_id like 't2118ma-org-%')`,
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

	/** Confirmed terms from `from`, with these weekly contract minutes (null: none). */
	const terms = (
		who: FixtureEmployee,
		weeklyMinutes: number | null,
		from = "2026-01-01",
		onCall: { kind: string; weeklyMinutes: number | null } | null = null,
	) =>
		admin.query(
			`insert into employee_employment_history
			 (employee_id, organization_id, valid_from, valid_from_date, contract_type,
			  weekly_contract_minutes, schedule_source, on_call_hours_kind, on_call_weekly_minutes,
			  employment_profile, review_state, created_by, updated_at)
			 values ($1, $2, $3, $4, 'fixed', $5, $6, $7, $8, 'regular', 'confirmed', $9, now())`,
			[
				who.employeeId,
				org.id,
				`${from}T00:00:00Z`,
				from,
				weeklyMinutes,
				onCall ? "on_call" : "policy",
				onCall?.kind ?? null,
				onCall?.weeklyMinutes ?? null,
				owner.userId,
			],
		);

	/** An employee on 20 hours a week, with a limits period around every shift. */
	const limited = async (label: string, weeklyMinutes: number | null = 1200) => {
		const who = await fx.employee(org, label);
		await terms(who, weeklyMinutes);
		await limits(who, "2027-01-01", "2027-06-30");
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

	/** The work restrictions found: which limit, how severe, and whether it blocks. */
	const restrictions = async (range: DateRange = RANGE) =>
		(await evaluateRange(range)).findings.flatMap((finding) =>
			finding.type === "statutory" && finding.domain === "work_restriction"
				? [[finding.restriction, finding.severity, finding.blocksPublication]]
				: [],
		);
	const WARNED = [["monthly_average", "warning", false]];

	const publish = async (range: DateRange = RANGE) => {
		const handshake = await publishShifts(range);
		return handshake.success && !handshake.data.published
			? publishShifts(range, { evaluationFingerprint: handshake.data.evaluationFingerprint })
			: handshake;
	};
	const PUBLISHED = { success: true, data: { published: true } };

	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;

	const setTimes = (id: string, startTime: string, endTime: string) =>
		admin.query("update shift set start_time = $2, end_time = $3 where id = $1", [
			id,
			startTime,
			endTime,
		]);

	/** 8 working hours on ten days of February: 08:00 to 16:30 with the half hour of § 4 ArbZG. */
	const TEN_DAYS = [1, 2, 3, 8, 9, 10, 15, 16, 22, 23];
	const eightHours = async (
		who: FixtureEmployee,
		days: readonly number[],
		status: "draft" | "published" = "draft",
	) => {
		const ids: string[] = [];
		for (const day of days) {
			const date = `2027-02-${String(day).padStart(2, "0")}`;
			ids.push(await shift(who, date, "08:00", "16:30", status));
		}
		return ids;
	};

	const maternityItems = async () => {
		const items = (
			await loadStatutoryReviewInbox(db, {
				organizationId: org.id,
				now: parseInstant(NOW),
				read: {},
			})
		).items.filter((item) => item.reviewDomain === "maternity_protection");
		const monitor = (
			await loadStatutoryMonitorFindings(db, {
				organizationId: org.id,
				timezone: org.timezone,
				now: parseInstant(NOW),
			})
		).filter((item) => item.reviewDomain === "maternity_protection");
		expect(monitor.map((item) => item.id).sort()).toEqual(items.map((item) => item.id).sort());
		return items;
	};

	it("says nothing of the contractual hours, and warns from one minute more", async () => {
		const employee = await limited("threshold");
		const ids = await eightHours(employee, TEN_DAYS);
		expect(await restrictions()).toEqual([]);
		await setTimes(ids[9], "08:00", "16:31");
		expect(await restrictions()).toEqual(WARNED);
		// Judging any week whose work counts tells it too; a week without work does not.
		expect(await restrictions({ startDate: "2027-02-01", endDateExclusive: "2027-02-08" })).toEqual(
			WARNED,
		);
		expect(await restrictions({ startDate: "2027-02-24", endDateExclusive: "2027-02-27" })).toEqual(
			[],
		);
	});

	it("is published, also when already published work is past it", async () => {
		const employee = await limited("published");
		await eightHours(employee, TEN_DAYS, "published");
		const extra = await shift(employee, "2027-02-24", "08:00", "12:00");
		expect(await restrictions()).toEqual(WARNED);
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(extra)).toBe("published");
	});

	it("does not stop the edit of a published shift or the approval of a pickup", async () => {
		const employee = await limited("edits");
		await fx.membership(org, employee, "member");
		const ids = await eightHours(employee, TEN_DAYS, "published");
		expect(
			await upsertShift({
				id: ids[9],
				employeeId: employee.employeeId,
				subareaId,
				date: "2027-02-23",
				startTime: "08:00",
				endTime: "16:45",
			}),
		).toMatchObject({ success: true });
		expect(await restrictions()).toEqual(WARNED);

		const open = await shift(employee, "2027-02-25", "08:00", "12:00", "published");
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
		const { rows } = await admin.query<{ id: string }>(
			"select id from shift_request where shift_id = $1",
			[open],
		);
		expect(
			await run(
				Effect.gen(function* () {
					const service = yield* ShiftRequestService;
					return yield* service.approveRequest(org.id, rows[0].id, owner.employeeId);
				}),
			),
		).toMatchObject({ _tag: "Success" });
	});

	it("splits a night shift at the local end of the month", async () => {
		const employee = await limited("boundary");
		const days = await eightHours(employee, TEN_DAYS.slice(0, 9));
		// 72 hours, 6 more on the 23rd, and 2 of the night shift of the 28th.
		const last = await shift(employee, "2027-02-23", "08:00", "14:00");
		await shift(employee, "2027-02-28", "22:00", "06:00");
		expect(days).toHaveLength(9);
		expect(await restrictions()).toEqual([]);
		await setTimes(last, "07:59", "14:00");
		expect(await restrictions()).toEqual([]); // 6 hours is the most without a break.
		await setTimes(last, "08:00", "14:31");
		expect(await restrictions()).toEqual(WARNED);
		await shift(employee, "2027-03-01", "20:00", "21:00");
		await shift(employee, "2027-03-03", "08:00", "12:00");
		// Judged on the first day of March alone, its night shift helps cause February's average.
		expect(await restrictions({ startDate: "2027-03-01", endDateExclusive: "2027-03-02" })).toEqual(
			WARNED,
		);
		expect(await restrictions({ startDate: "2027-03-02", endDateExclusive: "2027-03-09" })).toEqual(
			[],
		);
	});

	it("takes each day's weekly hours from the terms in force on it", async () => {
		const employee = await limited("raised");
		// 20 hours a week until the 14th, 24 from the 15th: 40 and 48 hours.
		await terms(employee, 1440, "2027-02-15");
		await eightHours(employee, [...TEN_DAYS, 24]);
		expect(await restrictions()).toEqual([]);
		const extra = await shift(employee, "2027-02-25", "08:00", "08:01");
		expect(await restrictions()).toEqual(WARNED);
		await admin.query("delete from shift where id = $1", [extra]);
		expect(await restrictions()).toEqual([]);
	});

	it("takes the agreed weekly hours of on-call terms", async () => {
		const employee = await fx.employee(org, "on-call");
		await terms(employee, null, "2026-01-01", { kind: "minimum", weeklyMinutes: 1200 });
		await limits(employee, "2027-01-01", "2027-06-30");
		const ids = await eightHours(employee, TEN_DAYS);
		expect(await restrictions()).toEqual([]);
		await setTimes(ids[9], "08:00", "16:31");
		expect(await restrictions()).toEqual(WARNED);
	});

	it("counts recorded work, and work before the period, none after it", async () => {
		const employee = await fx.employee(org, "partly");
		await terms(employee, 1200);
		clock.now = "2027-02-20T09:00:00Z";
		for (const day of [1, 2, 3, 8, 9, 10, 15, 16]) {
			await seed.work(org, employee, `2027-02-${String(day).padStart(2, "0")}`, "08:00", 480);
		}
		await eightHours(employee, [22, 23]);
		const over = await shift(employee, "2027-02-24", "08:00", "08:01");
		const record = await limits(employee, "2027-02-24", "2027-06-30");
		expect(await restrictions()).toEqual(WARNED);
		await voidMaternityProtectionRecord(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			recordId: record.id,
			actorUserId: owner.userId,
		});
		expect(await restrictions()).toEqual([]);
		await limits(employee, "2027-01-01", "2027-02-23");
		expect(await restrictions()).toEqual([]);
		expect(over).toBeTruthy();
	});

	it("warns Staffing of a proposal that takes the month past it or further past it", async () => {
		const employee = await limited("candidate");
		const warningsFor = async (date: string, startTime: string, endTime: string) =>
			JSON.stringify(
				await Effect.runPromise(
					Effect.gen(function* () {
						const service = yield* StaffingSuggestionService;
						return yield* service.suggestForShift({
							organizationId: org.id,
							timezone: org.timezone,
							candidates: [
								{ employeeId: employee.employeeId, displayName: "Candidate", isActive: true },
							],
							shift: { subareaId, date, startTime, endTime },
						});
					}).pipe(Effect.provide(staffingLayer)),
				),
			);
		await eightHours(employee, TEN_DAYS.slice(0, 9), "published");
		expect(await warningsFor("2027-02-23", "08:00", "16:30")).not.toContain("work_restriction");
		const warned = await warningsFor("2027-02-23", "08:00", "16:31");
		expect(warned).toContain("monthly_average");
		expect(warned).not.toMatch(REVEALING);
		expect(warned).not.toMatch(/4800|4801|1200|2027-02"|2027-02-01/);
		await shift(employee, "2027-02-23", "08:00", "16:31", "published");
		expect(await warningsFor("2027-02-25", "08:00", "08:01")).toContain("monthly_average");
		expect(await warningsFor("2027-03-02", "08:00", "12:00")).not.toContain("work_restriction");
	});

	it("gives a scoped manager the limit by name, never the contractual hours", async () => {
		const employee = await limited("managed");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		// A day past its own limit too, so publication answers with a refusal.
		await eightHours(employee, [...TEN_DAYS, 24]);
		await shift(employee, "2027-02-25", "08:00", "18:00");
		caller.userId = manager.userId;
		caller.membershipRole = "member";
		caller.employee = { id: manager.employeeId, role: "manager" };

		const summary = await getScheduleComplianceSummary(RANGE);
		const refusal = await publishShifts(RANGE);
		expect(summary).toMatchObject({ success: true });
		expect(refusal).toMatchObject({ success: false });
		expect(JSON.stringify(summary)).toContain('"monthly_average"');
		for (const response of [summary, refusal]) {
			const payload = JSON.stringify(response);
			expect(payload).not.toMatch(REVEALING);
			expect(payload).not.toMatch(/"used"|4800|1200|5850|contract/i);
		}
		expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);
	});

	it("tells a scoped manager no month, in any field of any answer", async () => {
		const employee = await limited("monthless");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "monthless-manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		await eightHours(employee, [...TEN_DAYS, 24]);
		// Twelve March days of 8 hours, past its 88:34 hours.
		for (const day of [1, 2, 3, 8, 9, 10, 15, 16, 17, 22, 23, 24]) {
			await shift(employee, `2027-03-${String(day).padStart(2, "0")}`, "08:00", "16:30");
		}
		caller.userId = manager.userId;
		caller.membershipRole = "member";
		caller.employee = { id: manager.employeeId, role: "manager" };

		const range = { startDate: "2027-02-01", endDateExclusive: "2027-04-01" };
		const summary = await getScheduleComplianceSummary(range);
		const asked = await publishShifts(range);
		expect(summary).toMatchObject({ success: true });
		expect(asked).toMatchObject({ success: true, data: { published: false } });
		for (const response of [summary, asked]) {
			const payload = JSON.stringify(response);
			// Both months are there, and told apart.
			const ids = payload.match(/work_restriction:monthly_average:[^"]+/g) ?? [];
			expect(new Set(ids).size).toBe(2);
			expect(payload).not.toMatch(REVEALING);
			expect(payload).not.toMatch(/2027-0\d/);
		}
		// The same months keep their identifiers when they are judged again.
		expect(JSON.stringify(await getScheduleComplianceSummary(range))).toBe(JSON.stringify(summary));
	});

	it("lists the month with its detail for org admins, who need not and cannot acknowledge it", async () => {
		const employee = await limited("reviewed");
		const ids = await eightHours(employee, TEN_DAYS, "published");
		expect(await maternityItems()).toEqual([]);
		await setTimes(ids[9], "08:00", "16:31");
		expect(await maternityItems()).toEqual([
			expect.objectContaining({
				kind: "muschg_monthly_average",
				subjectKey: "2027-02",
				severity: "warning",
				employeeId: employee.employeeId,
				periodStart: "2027-02-01",
				periodEnd: "2027-03-01",
				legalReference: "§ 4 Abs. 1 Satz 4 MuSchG",
				acknowledgeable: false,
				acknowledgementKind: null,
			}),
		]);
	});

	describe("without contractual weekly hours", () => {
		const MISSING = (employee: FixtureEmployee) =>
			expect.objectContaining({
				kind: "muschg_weekly_hours_missing",
				reviewDomain: "maternity_protection",
				severity: "warning",
				employeeId: employee.employeeId,
				legalReference: "§ 4 Abs. 1 Satz 4 MuSchG",
				acknowledgeable: false,
				listed: "monitor",
			});

		it.each([
			["none", null, null],
			["zero", 0, null],
			["on-call without agreed hours", 1200, { kind: "unspecified", weeklyMinutes: null }],
		])("(%s) asks org admins once and tells planners nothing", async (_, weekly, onCall) => {
			const employee = await fx.employee(org, "gap");
			await terms(employee, weekly, "2026-01-01", onCall);
			await limits(employee, "2027-01-01", "2027-06-30");
			await eightHours(employee, [...TEN_DAYS, 24, 25]);
			const items = await maternityItems();
			expect(items).toEqual([MISSING(employee)]);
			expect(items[0]).not.toHaveProperty("warning");
			expect(await restrictions()).toEqual([]);
			const summary = JSON.stringify(await getScheduleComplianceSummary(RANGE));
			expect(summary).not.toMatch(/weekly_hours|work_restriction/);
			expect(await publish()).toMatchObject(PUBLISHED);
		});

		it("asks without any work planned, also for a gap on part of a month, until it is filled", async () => {
			const employee = await fx.employee(org, "filled");
			await limits(employee, "2027-01-01", "2027-06-30");
			expect(await maternityItems()).toEqual([MISSING(employee)]);
			await terms(employee, 1200, "2027-02-10");
			expect(await maternityItems()).toEqual([MISSING(employee)]);
			// 40 hours past the contractual ones, but the gap leaves the month without an average.
			await eightHours(employee, [...TEN_DAYS, 11, 17, 18, 24, 25]);
			expect(await restrictions()).toEqual([]);
			await terms(employee, 1200, "2026-01-01");
			expect((await maternityItems()).map((item) => item.kind)).toEqual(["muschg_monthly_average"]);
		});

		it("takes the hours she inherits from the organization's contract default", async () => {
			const employee = await fx.employee(org, "inherits");
			await limits(employee, "2027-01-01", "2027-06-30");
			const {
				rows: [template],
			} = await admin.query<{ id: string }>(
				`insert into contract_template (organization_id, name, created_by, updated_at)
				 values ($1, 'Part time', $2, now()) returning id`,
				[org.id, owner.userId],
			);
			const {
				rows: [version],
			} = await admin.query<{ id: string }>(
				`insert into contract_template_version
				 (organization_id, template_id, version_number, weekly_contract_minutes, created_by)
				 values ($1, $2, 1, 1200, $3) returning id`,
				[org.id, template.id, owner.userId],
			);
			await admin.query(
				`insert into contract_default
				 (organization_id, scope, template_version_id, effective_from_date, created_by)
				 values ($1, 'organization', $2, '2026-01-01', $3)`,
				[org.id, version.id, owner.userId],
			);
			expect(await maternityItems()).toEqual([]);
			await eightHours(employee, [...TEN_DAYS, 24]);
			expect(await restrictions()).toEqual(WARNED);
		});

		it("asks only for employees with a limits period in the horizon, of this organization", async () => {
			const gone = await fx.employee(org, "gone");
			await limits(gone, "2026-11-01", "2027-01-20");
			const later = await fx.employee(org, "later");
			await limits(later, "2027-04-15", "2027-06-30");
			await fx.employee(org, "unprotected");
			const voided = await fx.employee(org, "voided");
			const record = await limits(voided);
			await voidMaternityProtectionRecord(db, {
				organizationId: org.id,
				employeeId: voided.employeeId,
				recordId: record.id,
				actorUserId: owner.userId,
			});
			expect(await maternityItems()).toEqual([]);

			const contractor = await fx.employee(org, "contractor");
			await fx.stint(contractor, "contractor", "2026-01-01T00:00:00Z");
			await limits(contractor);
			expect(await maternityItems()).toEqual([]);

			const employee = await fx.employee(org, "here");
			await limits(employee);
			expect(await maternityItems()).toEqual([MISSING(employee)]);
			const other = await fx.organization("b");
			const inbox = await loadStatutoryReviewInbox(db, {
				organizationId: other.id,
				now: parseInstant(NOW),
				read: {},
			});
			expect(inbox.items).toEqual([]);
		});
	});
});
