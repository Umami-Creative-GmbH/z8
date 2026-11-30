/**
 * #2121: an authority's authorizations (§ 29 Abs. 3 MuSchG) against real PostgreSQL. Overtime past § 4 or night
 * work from 22:00 to 06:00 is published only while it lies whole in the validity of one for its scope; a
 * work ban, the rest and the evening never are. An expired or voided one judges published shifts anew and
 * unpublishes none. Restricted readers learn the operative limit only; the audit log, event type, actor,
 * time and an opaque id.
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
import { recordMaternityLimitsPeriod, recordMaternityWorkBan } from "./protection-records";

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
const {
	listMaternityAuthorizationsAction,
	recordMaternityAuthorizationAction,
	voidMaternityAuthorizationAction,
} = await import("@/app/[locale]/(app)/settings/employees/maternity-protection-actions");
const { checkWorkRestrictionsAfterClockOut } =
	await import("@/lib/time-tracking/clock-out-effects");

const NOW = "2027-02-25T09:00:00Z";
const DAY = "2027-03-04";
const RANGE = { startDate: "2027-03-01", endDateExclusive: "2027-04-05" };
const PUBLISHED = { success: true, data: { published: true } };
const REFUSED = { success: false, code: "ValidationError" };
/** Anything that names the law, a rule, a record kind, the exception or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|limits_period|evening_exception|prohibition|application|authori[sz]|bezirksregierung|v1:[0-9a-f]{16}/i;

const complianceLayer = ScheduleComplianceServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);
const staffingLayer = StaffingSuggestionServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

describe("maternity authorizations (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2121");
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

	type Grant = Parameters<typeof recordMaternityAuthorizationAction>[0];
	const attempt = (who: FixtureEmployee, overrides: Partial<Grant> = {}) =>
		recordMaternityAuthorizationAction({
			employeeId: who.employeeId,
			coversOvertime: true,
			coversNightWork: true,
			authority: "Bezirksregierung Teststadt",
			decidedOn: "2027-02-20",
			validFrom: "2027-03-01",
			validUntil: "2027-03-31",
			...overrides,
		});
	const grant = async (who: FixtureEmployee, overrides: Partial<Grant> = {}) => {
		const result = await attempt(who, overrides);
		if (!result.success) throw new Error(result.error);
		return result.data.id;
	};
	const revoke = (who: FixtureEmployee, authorizationId: string) =>
		voidMaternityAuthorizationAction({ employeeId: who.employeeId, authorizationId });
	const edit = (who: FixtureEmployee, id: string, startTime: string, endTime: string, date = DAY) =>
		upsertShift({ id, employeeId: who.employeeId, subareaId, date, startTime, endTime });

	const asManagerOf = async (who: FixtureEmployee) => {
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[who.employeeId, manager.employeeId, owner.userId],
		);
		return () => {
			caller.userId = manager.userId;
			caller.membershipRole = "member";
			caller.employee = { id: manager.employeeId, role: "manager" };
		};
	};

	it("publishes night work of one authorized for it, and of nobody else", async () => {
		const employee = await limited("night");
		const colleague = await limited("colleague");
		const id = await shift(employee, "22:00", "02:00");
		const other = await shift(colleague, "22:00", "02:00");
		await grant(employee, { coversOvertime: false });
		expect(await restrictions()).toEqual([["no_night_work", `shift:${other}`, DAY, true]]);
		const refused = await publish();
		expect(refused).toMatchObject(REFUSED);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		await admin.query("delete from shift where id = $1", [other]);
		expect(await publish()).toMatchObject(PUBLISHED);
		expect(await shiftStatus(id)).toBe("published");
	});

	it.each([
		["before its validity", { validFrom: "2027-03-06" }],
		["after its validity", { validUntil: "2027-03-03" }],
		["partly before: across its first midnight", { validFrom: "2027-03-05" }],
		["partly after: across its last midnight", { validUntil: "2027-03-04" }],
		["of overtime alone", { coversNightWork: false }],
	])("refuses night work %s", async (_, overrides) => {
		const employee = await limited("unmatched");
		const id = await shift(employee, "22:00", "02:00");
		await grant(employee, overrides);
		expect(await restrictions()).toEqual([["no_night_work", `shift:${id}`, DAY, true]]);
		expect(await publish()).toMatchObject(REFUSED);
		expect(await shiftStatus(id)).toBe("draft");
	});

	it("publishes overtime of a day within the validity, not a day that runs out of it", async () => {
		const employee = await limited("overtime");
		const id = await shift(employee, "08:00", "18:00");
		const night = await grant(employee, { coversOvertime: false });
		expect(await publish()).toMatchObject(REFUSED);
		await revoke(employee, night);
		const last = await grant(employee, { coversNightWork: false, validUntil: DAY });
		expect(await restrictions()).toEqual([]);
		await setTimes(id, "14:00", "00:30");
		expect(await restrictions()).toContainEqual(["max_daily_hours", `shift:${id}`, DAY, true]);
		await setTimes(id, "08:00", "18:00");
		expect(await publish()).toMatchObject(PUBLISHED);
		// Nothing of it is the next day's.
		await revoke(employee, last);
		await grant(employee, { validUntil: DAY });
		await shift(employee, "08:00", "18:00", { date: "2027-03-08" });
		expect(await publish()).toMatchObject(REFUSED);
	});

	it("covers neither a work ban nor a short rest, whatever it is for", async () => {
		const employee = await limited("never");
		await grant(employee);
		const banned = await shift(employee, "10:00", "12:00", { date: "2027-03-10" });
		await recordMaternityWorkBan(db, {
			...period(employee, "2027-03-10", "2027-03-10"),
			banKind: "mandatory",
		});
		expect(await restrictions()).toEqual([["no_work", `shift:${banned}`, "2027-03-10", true]]);
		expect(await publish()).toMatchObject(REFUSED);
		await admin.query("delete from shift where id = $1", [banned]);

		await shift(employee, "12:00", "20:00", { date: "2027-03-16" });
		const early = await shift(employee, "06:59", "12:00", { date: "2027-03-17" });
		expect(await restrictions()).toEqual([["min_rest", `shift:${early}`, "2027-03-17", true]]);
		expect(await publish()).toMatchObject(REFUSED);
		await setTimes(early, "07:00", "12:00");
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("takes a night authorization and the evening exception together for work past 22:00", async () => {
		const employee = await limited("composed");
		const id = await shift(employee, "19:00", "23:00");
		const authorizationId = await grant(employee);
		expect(await restrictions()).toEqual([["no_evening_work", `shift:${id}`, DAY, true]]);
		expect(await publish()).toMatchObject(REFUSED);

		const list = await listEveningExceptionsAction({});
		if (!list.success) throw new Error(list.error);
		const [item] = list.data.items;
		expect(
			await acknowledgeEveningExceptionAction({
				employeeId: item.employeeId,
				subjectKey: item.subjectKey,
				periodStart: item.periodStart,
				expectedFingerprint: item.inputFingerprint,
				willingness: true,
				medicalClearance: true,
				loneWorkRiskRuledOut: true,
				applicationReceivedOn: "2027-02-20",
			}),
		).toMatchObject({ success: true });
		expect(await restrictions()).toEqual([]);

		// The exception alone covers nothing past 22:00.
		await revoke(employee, authorizationId);
		expect(await restrictions()).toEqual([["no_night_work", `shift:${id}`, DAY, true]]);
		expect(await publish()).toMatchObject(REFUSED);
		await grant(employee);
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("judges published shifts anew when the validity ends earlier, and keeps them published", async () => {
		const employee = await limited("expiry");
		const within = await shift(employee, "22:00", "23:00", { date: "2027-03-02" });
		const beyond = await shift(employee, "22:00", "23:00", { date: "2027-03-16" });
		const id = await grant(employee);
		expect(await publish()).toMatchObject(PUBLISHED);
		const now = parseInstant(NOW);
		const inbox = async () =>
			(await loadStatutoryReviewInbox(db, { organizationId: org.id, now })).items
				.filter((item) => item.reviewDomain === "maternity_protection")
				.map((item) => [item.kind, item.subjectKey]);
		const monitor = async () =>
			(
				await loadStatutoryMonitorFindings(db, {
					organizationId: org.id,
					timezone: org.timezone,
					now,
				})
			).flatMap((item) => (item.kind === "muschg_night_work" ? [item.subjectKey] : []));
		expect(await inbox()).toEqual([["muschg_weekly_hours_missing", expect.any(String)]]);
		expect(await monitor()).toEqual([]);

		expect(await revoke(employee, id)).toMatchObject({ success: true });
		expect(await revoke(employee, id)).toMatchObject({ success: false });
		await grant(employee, { validUntil: "2027-03-10" });
		expect(await restrictions()).toEqual([
			["no_night_work", `shift:${beyond}`, "2027-03-16", true],
		]);
		expect(await inbox()).toContainEqual(["muschg_night_work", `shift:${beyond}`]);
		expect(await monitor()).toEqual([`shift:${beyond}`]);
		expect(await shiftStatus(within)).toBe("published");
		expect(await shiftStatus(beyond)).toBe("published");
		// Eased it may be, and other shifts are published as before.
		expect(await edit(employee, beyond, "22:00", "22:30", "2027-03-16")).toMatchObject({
			success: true,
		});
		await shift(employee, "08:00", "12:00", { date: "2027-03-22" });
		expect(await publish()).toMatchObject(PUBLISHED);
	});

	it("refuses an edit that takes a published shift out of the validity, also with less work", async () => {
		const employee = await limited("edited");
		const id = await shift(employee, "22:00", "00:00");
		const long = await shift(employee, "08:00", "18:00", { date: "2027-03-01" });
		await grant(employee, { validUntil: DAY });
		expect(await publish()).toMatchObject(PUBLISHED);
		for (const refused of [
			await edit(employee, id, "23:30", "00:15"),
			await edit(employee, id, "22:00", "23:00", "2027-03-05"),
			await edit(employee, long, "08:00", "18:00", "2027-03-08"),
		]) {
			expect(refused).toMatchObject(REFUSED);
			expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		}
		expect(await edit(employee, id, "22:30", "00:00")).toMatchObject({ success: true });
		expect(await edit(employee, long, "07:00", "19:00", "2027-03-01")).toMatchObject({
			success: true,
		});
	});

	it("leaves a minor's own limits to the youth rules", async () => {
		const employee = await limited("minor");
		await admin.query("update employee set birthday = '2010-06-01' where id = $1", [
			employee.employeeId,
		]);
		await shift(employee, "08:00", "18:30");
		const shown = async () => JSON.stringify(await getScheduleComplianceSummary(RANGE));
		expect(await shown()).toContain("max_daily_hours");
		await grant(employee);
		expect(await shown()).not.toContain("max_daily_hours");
		expect(await shown()).toContain("jarbschg_daily_max");
	});

	it("tells Staffing of a proposal outside the validity, and nothing within it", async () => {
		const employee = await limited("candidate");
		await grant(employee);
		const warningsFor = async (date: string, startTime: string, endTime: string) => {
			const suggestions = await Effect.runPromise(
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
			);
			expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
			return JSON.stringify(suggestions[0]?.warnings ?? []);
		};
		expect(await warningsFor(DAY, "22:00", "02:00")).not.toContain("work_restriction");
		expect(await warningsFor(DAY, "08:00", "18:00")).not.toContain("work_restriction");
		expect(await warningsFor("2027-03-31", "22:00", "02:00")).toContain("no_night_work");
		expect(await warningsFor("2027-04-01", "08:00", "18:00")).toContain("max_daily_hours");
	});

	it("shows a scoped manager the same of uncovered work, whether or not an authorization exists", async () => {
		const employee = await limited("managed");
		await shift(employee, "22:00", "02:00");
		const asManager = await asManagerOf(employee);
		const shown = async () => {
			asManager();
			const summary = await getScheduleComplianceSummary(RANGE);
			const refusal = await publishShifts(RANGE);
			expect(summary).toMatchObject({ success: true });
			expect(refusal).toMatchObject(REFUSED);
			const payload = JSON.stringify([summary, refusal]);
			expect(payload).not.toMatch(REVEALING);
			expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);
			asOwner();
			return payload;
		};
		const without = await shown();
		expect(without).toContain("no_night_work");
		const id = await grant(employee, { validUntil: DAY });
		expect(await shown()).toBe(without);
		await revoke(employee, id);
		expect(await shown()).toBe(without);
	});

	it("records only a scope, an authority, a past decision and a validity in a limits period", async () => {
		const employee = await limited("recorded");
		for (const [overrides, refusal] of [
			[{ coversOvertime: false, coversNightWork: false }, "maternity_authorization_scope"],
			[{ authority: "  " }, "maternity_authorization_authority"],
			[{ decidedOn: "2027-02-26" }, "maternity_authorization_decision"],
			[{ decidedOn: "2027-02-30" }, "maternity_authorization_decision"],
			[{ validFrom: "2027-02-19" }, "maternity_authorization_validity"],
			[{ validUntil: "2027-02-28" }, "maternity_authorization_validity"],
			[{ validUntil: "2029-03-01" }, "maternity_authorization_validity"],
			[
				{ validFrom: "2027-07-01", validUntil: "2027-07-31" },
				"maternity_authorization_no_limits_period",
			],
		] as const) {
			expect(await attempt(employee, overrides), JSON.stringify(overrides)).toMatchObject({
				success: false,
				refusal,
			});
		}
		// No note, reason or health detail.
		expect(await attempt(employee, { note: "certificate" } as never)).toMatchObject({
			success: false,
		});
		const unlimited = await fx.employee(org, "unlimited");
		expect(await attempt(unlimited)).toMatchObject({
			success: false,
			refusal: "maternity_authorization_no_limits_period",
		});
		const id = await grant(employee, { decidedOn: "2027-02-25", validFrom: "2027-02-25" });
		expect(await listMaternityAuthorizationsAction({ employeeId: employee.employeeId })).toEqual({
			success: true,
			data: [
				{
					id,
					coversOvertime: true,
					coversNightWork: true,
					authority: "Bezirksregierung Teststadt",
					decidedOn: "2027-02-25",
					validFrom: "2027-02-25",
					validUntil: "2027-03-31",
					createdAt: new Date(NOW),
					voidedAt: null,
				},
			],
		});
	});

	it("refuses every operation below org admin and outside the organization", async () => {
		const employee = await limited("protected");
		const authorizationId = await grant(employee);
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		const other = await fx.organization("b");
		const otherAdmin = await fx.employee(other, "other", { role: "admin" });
		await fx.membership(other, otherAdmin, "owner");
		const refuseAll = async () => {
			for (const result of [
				await attempt(employee),
				await revoke(employee, authorizationId),
				await listMaternityAuthorizationsAction({ employeeId: employee.employeeId }),
			]) {
				expect(result).toMatchObject({ success: false });
				expect(JSON.stringify(result)).not.toMatch(/bezirksregierung/i);
			}
		};
		for (const who of [manager, employee]) {
			caller.userId = who.userId;
			caller.membershipRole = "member";
			caller.employee = { id: who.employeeId, role: "manager" };
			await refuseAll();
		}
		caller.userId = otherAdmin.userId;
		caller.organizationId = other.id;
		caller.membershipRole = "owner";
		caller.employee = null;
		await refuseAll();
		asOwner();
		// Another employee's authorization is not voided by the way.
		const colleague = await limited("colleague");
		expect(await revoke(colleague, authorizationId)).toMatchObject({ success: false });
		expect(
			await listMaternityAuthorizationsAction({ employeeId: employee.employeeId }),
		).toMatchObject({ success: true, data: [{ id: authorizationId, voidedAt: null }] });
	});

	it("audits each write with event type, actor, time and an opaque id only", async () => {
		const employee = await limited("audited");
		await admin.query("delete from audit_log where organization_id = $1", [org.id]);
		const id = await grant(employee);
		await revoke(employee, id);
		const { rows } = await admin.query(
			`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
			 from audit_log where organization_id = $1 order by timestamp, action`,
			[org.id],
		);
		const entry = {
			entity_type: "statutory_context",
			entity_id: id,
			performed_by: owner.userId,
			employee_id: null,
		};
		expect(rows.map(({ changes: _, metadata: __, ...row }) => row)).toEqual([
			{ ...entry, action: "statutory.protection_exception_recorded" },
			{ ...entry, action: "statutory.protection_exception_voided" },
		]);
		const hidden = /muschg|maternity|authori[sz]|overtime|night|bezirksregierung|2027-0[2-9]/i;
		expect(JSON.stringify(rows)).not.toMatch(hidden);
		expect(JSON.stringify(await fetchAuditLogs(org.id))).not.toMatch(
			/muschg|maternity|authorization|overtime|bezirksregierung/i,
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
			return warnings.map((warning) => warning.restriction);
		}

		it("records the work and warns neutrally of what no authorization covers", async () => {
			const employee = await limited("clock");
			await grant(employee, { validUntil: DAY });
			expect(await clockOut(employee, "2027-03-01", "09:00", 600)).toEqual([]);
			expect(await clockOut(employee, "2027-03-03", "22:00", 60)).toEqual([]);
			// Over the midnight the validity ends at.
			expect(await clockOut(employee, DAY, "22:00", 121)).toEqual(["no_night_work"]);
			expect(await clockOut(employee, "2027-03-08", "09:00", 600)).toEqual(["max_daily_hours"]);
			// The evening before is another matter.
			expect(await clockOut(employee, "2027-03-02", "21:00", 90)).toEqual(["no_evening_work"]);
		});
	});
});
