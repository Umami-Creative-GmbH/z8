/**
 * #2115: mandatory maternity work-ban periods in Scheduling (real PostgreSQL). Without any
 * organization preference, a shift in a work-ban period is a neutral work-restriction finding that
 * blocks publishing and editing it in; it cannot be acknowledged. Voiding the record re-judges
 * published shifts without unpublishing them, and a record entered over published shifts makes
 * them findings without unpublishing them either.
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
import { shiftDateBounds } from "@/lib/scheduling/shift-date";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { youthSeed } from "../youth/testing/youth-seed";
import { recordMaternityWorkBan, voidMaternityProtectionRecord } from "./protection-records";
import { recordOwnWillingness } from "./willingness-events";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant willingness events take effect by; null: the real time. */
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

const { fetchShifts } = await import("@/lib/export/data-fetchers");
const { getScheduleComplianceSummary, publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");

const WEEK = { startDate: "2027-03-01", endDateExclusive: "2027-03-08" };
/** Anything that names the law, a rule, a record kind or a fingerprint. */
const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|mandatory|waivable|v1:[0-9a-f]{16}/i;

const complianceLayer = ScheduleComplianceServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);
const staffingLayer = StaffingSuggestionServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

describe("maternity work-ban periods in Scheduling (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115sc");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let subareaId: string;

	beforeEach(async () => {
		await fx.cleanup();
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
	afterAll(fx.cleanup);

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

	const ban = (who: FixtureEmployee, startsOn: string, endsOn: string) =>
		recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: who.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn,
			endsOn,
		});

	const evaluateWeek = () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const service = yield* ScheduleComplianceService;
				return yield* service.evaluateScheduleWindow({
					organizationId: org.id,
					startDate: shiftDateBounds(WEEK.startDate, org.timezone).start,
					endDateExclusive: shiftDateBounds(WEEK.endDateExclusive, org.timezone).start,
					timezone: org.timezone,
				});
			}).pipe(Effect.provide(complianceLayer)),
		);

	const restrictions = async () =>
		(await evaluateWeek()).findings.filter(
			(finding) => finding.type === "statutory" && finding.domain === "work_restriction",
		);

	const shiftStatus = async (id: string) =>
		(await admin.query<{ status: string }>("select status from shift where id = $1", [id])).rows[0]
			?.status;

	it("shows a shift in a work-ban period as a neutral work restriction that blocks publishing", async () => {
		const employee = await fx.employee(org, "protected");
		await ban(employee, "2027-03-03", "2027-04-20");
		const before = await shift(employee, "2027-03-02", "08:00", "14:00");
		// A night shift into the first day of the period: its 00:00–06:00 is inside it.
		const night = await shift(employee, "2027-03-02", "22:00", "06:00");
		const inside = await shift(employee, "2027-03-04", "08:00", "14:00");

		const evaluation = await evaluateWeek();
		const found = await restrictions();
		expect(found).toEqual([
			expect.objectContaining({
				employeeId: employee.employeeId,
				statutoryKind: "work_restriction",
				domain: "work_restriction",
				subjectKey: `shift:${night}`,
				legalReference: "",
				restriction: "no_work",
				summary: {
					limit: { unit: "minutes", value: 0 },
				},
				acknowledgementStatus: null,
				blocksPublication: true,
			}),
			expect.objectContaining({ subjectKey: `shift:${inside}`, blocksPublication: true }),
		]);
		expect(JSON.stringify(evaluation)).not.toMatch(REVEALING);

		const refused = await publishShifts(WEEK);
		expect(refused).toMatchObject({ success: false, code: "ValidationError" });
		expect(JSON.stringify(refused)).toMatch(/work restriction/);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		expect(JSON.stringify(refused)).not.toMatch(/JArbSchG|youth/i);
		for (const id of [before, night, inside]) expect(await shiftStatus(id)).toBe("draft");
		// The organization's shift export names no restriction at all.
		expect(JSON.stringify(await fetchShifts(org.id))).not.toMatch(REVEALING);

		// Outside the period the same employee's shifts publish.
		const range = { startDate: "2027-03-01", endDateExclusive: "2027-03-02" };
		const outside = await shift(employee, "2027-03-01", "08:00", "14:00");
		const handshake = await publishShifts(range);
		const published =
			handshake.success && !handshake.data.published
				? await publishShifts(range, {
						evaluationFingerprint: handshake.data.evaluationFingerprint,
					})
				: handshake;
		expect(published).toMatchObject({ success: true, data: { published: true } });
		expect(await shiftStatus(outside)).toBe("published");
	});

	it("keeps the publish fingerprint whatever the overlap with the period", async () => {
		const employee = await fx.employee(org, "probed");
		// 22:00 to 06:00: the first period covers six hours of it, the second all eight.
		await shift(employee, "2027-03-02", "22:00", "06:00");
		const fingerprints: string[] = [];
		for (const startsOn of ["2027-03-03", "2027-03-02"]) {
			const record = await ban(employee, startsOn, "2027-04-20");
			const evaluation = await evaluateWeek();
			expect(evaluation.findings).toHaveLength(1);
			fingerprints.push(evaluation.evaluationFingerprint);
			await voidMaternityProtectionRecord(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				recordId: record.id,
				actorUserId: owner.userId,
			});
		}
		expect(fingerprints[0]).toBe(fingerprints[1]);
	});

	it("re-judges published shifts when a record is entered or voided, never unpublishing them", async () => {
		const employee = await fx.employee(org, "published");
		const published = await shift(employee, "2027-03-04", "08:00", "14:00", "published");
		expect(await restrictions()).toEqual([]);

		const record = await ban(employee, "2027-03-01", "2027-03-31");
		expect(await restrictions()).toEqual([
			expect.objectContaining({ subjectKey: `shift:${published}`, blocksPublication: true }),
		]);
		expect(await shiftStatus(published)).toBe("published");

		// Another employee's draft still publishes: the published shift's restriction is not its own.
		const colleague = await fx.employee(org, "colleague");
		const draft = await shift(colleague, "2027-03-05", "08:00", "14:00");
		const handshake = await publishShifts(WEEK);
		const result =
			handshake.success && !handshake.data.published
				? await publishShifts(WEEK, { evaluationFingerprint: handshake.data.evaluationFingerprint })
				: handshake;
		expect(result).toMatchObject({ success: true, data: { published: true } });
		expect(await shiftStatus(draft)).toBe("published");

		await voidMaternityProtectionRecord(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			recordId: record.id,
			actorUserId: owner.userId,
		});
		expect(await restrictions()).toEqual([]);
		expect(await shiftStatus(published)).toBe("published");
	});

	it("refuses an edit that moves a published shift into the period, without an override", async () => {
		const employee = await fx.employee(org, "edited");
		await ban(employee, "2027-03-04", "2027-03-31");
		const published = await shift(employee, "2027-03-02", "08:00", "14:00", "published");

		const refused = await upsertShift({
			id: published,
			employeeId: employee.employeeId,
			subareaId,
			date: "2027-03-05",
			startTime: "08:00",
			endTime: "14:00",
		});
		expect(refused).toMatchObject({ success: false, code: "ValidationError" });
		expect(JSON.stringify(refused)).toMatch(/work restriction/);
		expect(JSON.stringify(refused)).not.toMatch(REVEALING);
		const { rows } = await admin.query<{ status: string; start_time: string }>(
			"select status, start_time from shift where id = $1",
			[published],
		);
		expect(rows[0]?.status).toBe("published");
		expect(await restrictions()).toEqual([]);
	});

	it("warns Staffing neutrally about a candidate in a work-ban period", async () => {
		const employee = await fx.employee(org, "candidate");
		const colleague = await fx.employee(org, "free");
		await ban(employee, "2027-03-01", "2027-03-31");
		const suggestions = await Effect.runPromise(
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
					shift: { subareaId, date: "2027-03-04", startTime: "08:00", endTime: "16:00" },
				});
			}).pipe(Effect.provide(staffingLayer)),
		);
		const warningsOf = (who: FixtureEmployee) =>
			suggestions.find((suggestion) => suggestion.employeeId === who.employeeId)?.warnings ?? [];
		expect(warningsOf(employee)).toContainEqual(
			expect.objectContaining({ type: "compliance", findingType: "statutory" }),
		);
		expect(JSON.stringify(warningsOf(employee))).toMatch(/work_restriction/);
		expect(warningsOf(colleague)).toEqual([]);
		expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
	});

	it("refuses a night shift on the range's last day that runs into a period starting the day after", async () => {
		const employee = await fx.employee(org, "night");
		await ban(employee, "2027-03-08", "2027-04-20");
		const night = await shift(employee, "2027-03-07", "22:00", "06:00");
		expect(await publishShifts(WEEK)).toMatchObject({ success: false, code: "ValidationError" });
		expect(await shiftStatus(night)).toBe("draft");
	});

	it("gives a scoped manager's findings list and refusal nothing but the neutral restriction", async () => {
		const employee = await fx.employee(org, "managed");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, owner.userId],
		);
		const record = await ban(employee, "2027-02-17", "2027-04-21");
		await shift(employee, "2027-03-04", "08:00", "14:00");
		caller.userId = manager.userId;
		caller.membershipRole = "member";
		caller.employee = { id: manager.employeeId, role: "manager" };

		const summary = await getScheduleComplianceSummary(WEEK);
		const refusal = await publishShifts(WEEK);
		expect(summary).toMatchObject({ success: true });
		expect(refusal).toMatchObject({ success: false, code: "ValidationError" });
		for (const response of [summary, refusal]) {
			const payload = JSON.stringify(response);
			expect(payload).toContain("work_restriction");
			expect(payload).not.toMatch(REVEALING);
			// Neither the record nor its dates, nor how far the shift overlaps it.
			expect(payload).not.toContain(record.id);
			expect(payload).not.toMatch(/2027-02-17|2027-04-21|"used"/);
		}
	});

	it("judges no work for a voided record and none outside the employee's organization", async () => {
		const employee = await fx.employee(org, "scoped");
		await shift(employee, "2027-03-04", "08:00", "14:00");
		const other = await fx.organization("b");
		// A record cannot name another organization's employee.
		await expect(
			recordMaternityWorkBan(db, {
				organizationId: other.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				banKind: "mandatory",
				startsOn: "2027-03-01",
				endsOn: "2027-03-31",
			}),
		).rejects.toThrow();
		expect(await restrictions()).toEqual([]);
	});

	describe("a waivable period (#2116)", () => {
		const waivable = async (who: FixtureEmployee) => {
			const { id } = await recordMaternityWorkBan(db, {
				organizationId: org.id,
				employeeId: who.employeeId,
				actorUserId: owner.userId,
				banKind: "waivable",
				startsOn: "2027-03-03",
				endsOn: "2027-04-20",
			});
			return (eventKind: "declaration" | "revocation") => {
				clock.now = "2027-02-01T09:00:00Z";
				return recordOwnWillingness(db, {
					organizationId: org.id,
					employeeId: who.employeeId,
					actorUserId: who.userId,
					recordId: id,
					eventKind,
				});
			};
		};
		const publish = async () => {
			const handshake = await publishShifts(WEEK);
			return handshake.success && !handshake.data.published
				? publishShifts(WEEK, { evaluationFingerprint: handshake.data.evaluationFingerprint })
				: handshake;
		};

		it("refuses a shift without willingness, publishes it with, and finds it again once revoked", async () => {
			const employee = await fx.employee(org, "declaring");
			const write = await waivable(employee);
			const id = await shift(employee, "2027-03-04", "08:00", "14:00");

			const refused = await publish();
			expect(refused).toMatchObject({ success: false, code: "ValidationError" });
			expect(JSON.stringify(refused)).toMatch(/work restriction/);
			expect(JSON.stringify(refused)).not.toMatch(REVEALING);
			expect(JSON.stringify(refused)).not.toMatch(/willing/i);

			await write("declaration");
			expect(await restrictions()).toEqual([]);
			expect(await publish()).toMatchObject({ success: true, data: { published: true } });
			expect(await shiftStatus(id)).toBe("published");

			await write("revocation");
			expect(await restrictions()).toEqual([
				expect.objectContaining({ subjectKey: `shift:${id}`, blocksPublication: true }),
			]);
			expect(await shiftStatus(id)).toBe("published");
			expect(JSON.stringify(await evaluateWeek())).not.toMatch(REVEALING);

			// A new draft of hers is refused again.
			const next = await shift(employee, "2027-03-05", "08:00", "14:00");
			expect(await publish()).toMatchObject({ success: false, code: "ValidationError" });
			expect(await shiftStatus(next)).toBe("draft");
			expect(await shiftStatus(id)).toBe("published");
		});

		it("looks to restricted readers exactly like a mandatory one", async () => {
			const findingsIn = async (banKind: "mandatory" | "waivable") => {
				const employee = await fx.employee(org, banKind === "mandatory" ? "one" : "two");
				if (banKind === "mandatory") await ban(employee, "2027-03-03", "2027-04-20");
				else {
					const write = await waivable(employee);
					await write("declaration");
					await write("revocation");
				}
				const id = await shift(employee, "2027-03-04", "08:00", "14:00");
				const found = (await restrictions()).filter(
					(finding) => "employeeId" in finding && finding.employeeId === employee.employeeId,
				);
				return JSON.stringify(found).replaceAll(id, "id").replaceAll(employee.employeeId, "who");
			};
			const mandatory = await findingsIn("mandatory");
			expect(mandatory).toContain("no_work");
			expect(await findingsIn("waivable")).toBe(mandatory);
		});

		it("stays banned under a mandatory period that overlaps it", async () => {
			const employee = await fx.employee(org, "both");
			const write = await waivable(employee);
			await write("declaration");
			await ban(employee, "2027-03-04", "2027-03-04");
			const inside = await shift(employee, "2027-03-04", "08:00", "14:00");
			await shift(employee, "2027-03-05", "08:00", "14:00");
			expect(await restrictions()).toEqual([
				expect.objectContaining({ subjectKey: `shift:${inside}` }),
			]);
		});

		it("needs a new declaration for a corrected period", async () => {
			const employee = await fx.employee(org, "corrected");
			const write = await waivable(employee);
			await write("declaration");
			await shift(employee, "2027-03-04", "08:00", "14:00");
			expect(await restrictions()).toEqual([]);
			const { rows } = await admin.query<{ id: string }>(
				"select id from employee_maternity_protection where employee_id = $1",
				[employee.employeeId],
			);
			await voidMaternityProtectionRecord(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				recordId: rows[0].id,
				actorUserId: owner.userId,
			});
			await waivable(employee);
			expect(await restrictions()).toHaveLength(1);
		});

		it("warns Staffing about a candidate only while she is not willing", async () => {
			const employee = await fx.employee(org, "candidate");
			const write = await waivable(employee);
			const warnings = async () => {
				const suggestions = await Effect.runPromise(
					Effect.gen(function* () {
						const service = yield* StaffingSuggestionService;
						return yield* service.suggestForShift({
							organizationId: org.id,
							timezone: org.timezone,
							candidates: [
								{ employeeId: employee.employeeId, displayName: "Candidate", isActive: true },
							],
							shift: { subareaId, date: "2027-03-04", startTime: "08:00", endTime: "16:00" },
						});
					}).pipe(Effect.provide(staffingLayer)),
				);
				expect(JSON.stringify(suggestions)).not.toMatch(REVEALING);
				return suggestions[0]?.warnings ?? [];
			};
			expect(JSON.stringify(await warnings())).toMatch(/work_restriction/);
			await write("declaration");
			expect(await warnings()).toEqual([]);
			await write("revocation");
			expect(JSON.stringify(await warnings())).toMatch(/work_restriction/);
		});
	});
});
