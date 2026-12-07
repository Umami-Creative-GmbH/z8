import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";
import type { HeldEmployeeLock } from "@/lib/employee-lifecycle/testing/employee-lock.test.fixture";

/**
 * #2200 (spec #2198): one save writes an employee's direct vacation policy, custom allowance and
 * manual adjustment in one transaction with their audit entries, replays a committed adjustment
 * without writing, and answers the statutory floor after the commit. Run through the server
 * actions against PostgreSQL; only the session and the app clock are replaced.
 */

const harness = vi.hoisted(() => ({
	userId: "",
	organizationId: "",
	balanceReads: 0,
	/** Makes the next balance read fail, as a floor lookup after the commit might. */
	failNextBalanceRead: false,
}));
// The app clock (`Temporal.Now`) follows the faked Date.
vi.mock("temporal-polyfill", async (original) =>
	(await import("@/test/integration-harness")).temporalPolyfill(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: harness.userId, role: "user", email: `${harness.userId}@lifecycle.test` },
				session: {
					id: `session-${harness.userId}`,
					userId: harness.userId,
					activeOrganizationId: harness.organizationId,
				},
			}),
		},
	},
}));
vi.mock("@/lib/absences/vacation-balance-store", async (original) => {
	const actual = await original<typeof import("@/lib/absences/vacation-balance-store")>();
	return {
		...actual,
		loadVacationBalances: (...args: Parameters<typeof actual.loadVacationBalances>) => {
			harness.balanceReads += 1;
			if (!harness.failNextBalanceRead) return actual.loadVacationBalances(...args);
			harness.failNextBalanceRead = false;
			return Promise.reject(new Error("balance read failed"));
		},
	};
});

const {
	employeeManagers,
	vacationAllowance,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { db } = await import("@/db");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { holdEmployeeLock } =
	await import("@/lib/employee-lifecycle/testing/employee-lock.test.fixture");
const { saveEmployeeAllowanceAction } =
	await import("@/app/[locale]/(app)/settings/vacation/employee-allowance-actions");
const { saveEmployeeAllowance } = await import("./employee-allowance-save");
const { calculateAnnualCarryover, expireCarryoverDays } = await import("./vacation.service");
const { auditLogCollector } = await import("@/lib/personal-data-export/collectors/audit-log");

type SaveInput = Parameters<typeof saveEmployeeAllowanceAction>[0];

const TODAY = "2027-07-01";

const adjustment = (
	given: Partial<NonNullable<SaveInput["adjustment"]>> = {},
): NonNullable<SaveInput["adjustment"]> => ({
	id: crypto.randomUUID(),
	days: "2",
	reason: "Relocation",
	...given,
});

describe("saveEmployeeAllowanceAction (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let lock: HeldEmployeeLock | undefined;

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T10:00:00Z`) });
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01', calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
		employeeId = fixture.employeeId;
		harness.userId = fixture.ownerUserId;
		harness.organizationId = fixture.organizationId;
		harness.balanceReads = 0;
		harness.failNextBalanceRead = false;
	});
	afterEach(async () => {
		vi.useRealTimers();
		await lock?.abandon();
		lock = undefined;
		// An adjustment keeps its adjuster's employee row from being deleted.
		await fixture?.pool.query(
			`delete from vacation_adjustment where employee_id in (select id from employee where organization_id = $1)`,
			[fixture.organizationId],
		);
		await fixture?.close();
	});

	/** An active policy from 2026 with 30 annual days; annual accrual unless overridden. */
	async function policy(terms: Partial<typeof vacationAllowance.$inferInsert> = {}) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${crypto.randomUUID()}`,
				startDate: "2026-01-01",
				defaultAnnualDays: "30",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: fixture.ownerUserId,
				...terms,
			})
			.returning();
		return created.id;
	}
	async function classify(policyId: string, expiryRules: "german" | "policy_terms") {
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId,
			expiryRules,
			classifiedBy: fixture.ownerUserId,
		});
	}
	async function assign(policyId: string, effectiveStartDate = "2026-01-01") {
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId,
			effectiveStartDate,
			createdBy: fixture.ownerUserId,
		});
	}
	const save = (input: Partial<SaveInput>) =>
		saveEmployeeAllowanceAction({ employeeId, year: 2028, ...input });

	async function stored(of = employeeId) {
		const [assignments, allowances, adjustments, audits] = await Promise.all([
			fixture.pool.query(
				`select policy_id as "policyId", effective_start_date::text as "from", effective_end_date::text as "until"
				 from vacation_policy_assignment where employee_id = $1 order by effective_start_date, created_at`,
				[of],
			),
			fixture.pool.query(
				`select custom_annual_days::float8 as "annualDays", custom_carryover_days::float8 as "carryoverDays"
				 from employee_vacation_allowance where employee_id = $1 order by updated_at desc, id desc`,
				[of],
			),
			fixture.pool.query(
				`select id, year, days, reason, kind, adjusted_by as "adjustedBy"
				 from vacation_adjustment where employee_id = $1 order by created_at`,
				[of],
			),
			fixture.pool.query<{
				action: string;
				performedBy: string;
				changes: string;
				metadata: string;
			}>(
				`select action, performed_by as "performedBy", employee_id as "employeeId", changes, metadata
				 from audit_log where organization_id = $1 and entity_id = $2 order by timestamp, id`,
				[fixture.organizationId, of],
			),
		]);
		return {
			assignments: assignments.rows,
			allowances: allowances.rows,
			adjustments: adjustments.rows,
			audits: audits.rows.map((row) => ({
				...row,
				changes: JSON.parse(row.changes),
				metadata: JSON.parse(row.metadata),
			})),
		};
	}

	it("commits a policy, a custom allowance and an adjustment with three audit entries", async () => {
		const before = await policy();
		const next = await policy();
		await assign(before);
		const given = adjustment({ reason: "  Relocation " });

		expect(
			await save({
				policy: { policyId: next },
				customAllowance: { annualDays: "28", carryoverDays: " " },
				adjustment: given,
			}),
		).toEqual({ success: true, data: { belowStatutoryMinimum: false } });

		const after = await stored();
		expect(after.assignments).toEqual([
			{ policyId: before, from: "2026-01-01", until: TODAY },
			{ policyId: next, from: TODAY, until: null },
		]);
		expect(after.allowances).toEqual([{ annualDays: 28, carryoverDays: null }]);
		expect(after.adjustments).toEqual([
			{
				id: given.id,
				year: 2028,
				days: "2.00",
				reason: "Relocation",
				kind: "manual",
				adjustedBy: fixture.ownerEmployeeId,
			},
		]);
		const entry = {
			performedBy: fixture.ownerUserId,
			employeeId,
			metadata: { year: 2028, employeeId, actorEmail: `${fixture.ownerUserId}@lifecycle.test` },
		};
		expect(after.audits).toHaveLength(3);
		expect(after.audits).toEqual(
			expect.arrayContaining([
				{
					...entry,
					action: "vacation.policy_assignment_updated",
					changes: { policyId: { from: before, to: next }, effectiveStartDate: TODAY },
					metadata: { employeeId, actorEmail: entry.metadata.actorEmail },
				},
				{
					...entry,
					action: "vacation.allowance_updated",
					changes: { customAnnualDays: "28", customCarryoverDays: null },
				},
				{
					...entry,
					action: "vacation.allowance_updated",
					changes: { adjustmentDays: "2" },
					metadata: { ...entry.metadata, reason: "Relocation", adjustmentId: given.id },
				},
			]),
		);
	});

	// ADR 0018: an action the export does not declare is withheld from the employee's own export.
	it("shows the employee every saved section in their own personal data export", async () => {
		const worker = await fixture.seedEmployee();
		employeeId = worker.employeeId;
		const next = await policy();
		expect(
			await save({
				policy: { policyId: next },
				customAllowance: { annualDays: "28" },
				adjustment: adjustment(),
			}),
		).toMatchObject({ success: true });

		const exported = await auditLogCollector.collect(db, {
			organizationId: fixture.organizationId,
			employeeId,
			userId: worker.userId,
			kind: "employee",
		});
		const entries = exported.parts.find((part) => part.key === "entries");
		if (entries?.kind !== "table") throw new Error("no audit entries part");
		expect(
			entries.rows.map((row) => [row.action, row.entity_id, JSON.parse(String(row.changes))]),
		).toEqual(
			expect.arrayContaining([
				[
					"vacation.policy_assignment_updated",
					employeeId,
					{ policyId: { from: null, to: next }, effectiveStartDate: TODAY },
				],
				[
					"vacation.allowance_updated",
					employeeId,
					{ customAnnualDays: "28", customCarryoverDays: null },
				],
				["vacation.allowance_updated", employeeId, { adjustmentDays: "2" }],
			]),
		);
		expect(entries.rows).toHaveLength(3);
	});

	describe("rolls everything back, audit included", () => {
		/** A full save whose policy change is valid; each case below breaks one thing. */
		async function fullSave(): Promise<Partial<SaveInput>> {
			await policy({ isCompanyDefault: true });
			return {
				policy: { policyId: await policy() },
				customAllowance: { annualDays: "28" },
				adjustment: adjustment(),
			};
		}
		const nothing = { assignments: [], allowances: [], adjustments: [], audits: [] };

		it("when the accrual method would change mid-year, with a message naming nobody", async () => {
			const given = await fullSave();
			const monthly = await policy({ accrualType: "monthly" });

			expect(await save({ ...given, policy: { policyId: monthly } })).toEqual({
				success: false,
				code: "ValidationError",
				refusal: "policy_configuration",
				details: { section: "policy" },
				error: "This vacation policy cannot apply from today",
			});
			expect(await stored()).toEqual(nothing);
			expect(harness.balanceReads).toBe(0);
		});

		it("when the chosen policy is not an active one of the organization", async () => {
			const given = await fullSave();

			expect(await save({ ...given, policy: { policyId: crypto.randomUUID() } })).toMatchObject({
				refusal: "policy_configuration",
				details: { section: "policy" },
				error: "This vacation policy cannot apply from today",
			});
			expect(await stored()).toEqual(nothing);
		});

		it("when the last audit entry fails", async () => {
			const given = await fullSave();
			const trigger = `z8_fail_adjustment_audit_${crypto.randomUUID().replaceAll("-", "")}`;
			await fixture.pool.query(`
				create function ${trigger}() returns trigger language plpgsql as $$
				begin raise exception 'audit insert failed'; end $$;
				create trigger ${trigger} before insert on audit_log for each row
				when (new.organization_id = '${fixture.organizationId}' and new.changes like '%adjustmentDays%')
				execute function ${trigger}();
			`);
			try {
				expect(await save(given)).toMatchObject({ success: false, code: "DatabaseError" });
			} finally {
				await fixture.pool.query(
					`drop trigger ${trigger} on audit_log; drop function ${trigger}();`,
				);
			}
			expect(await stored()).toEqual(nothing);
		});

		it("when the adjustment's actor has no employee profile", async () => {
			const given = await fullSave();
			const outsider = await fixture.seedEmployee({
				organizationId: await fixture.createOrganization(),
			});
			await fixture.pool.query(
				`insert into member (id, organization_id, user_id, role, status, created_at)
				 values ($1, $2, $3, 'owner', 'approved', now())`,
				[crypto.randomUUID(), fixture.organizationId, outsider.userId],
			);
			harness.userId = outsider.userId;

			expect(await save(given)).toMatchObject({
				success: false,
				code: "ValidationError",
				refusal: "adjustment_needs_employee_profile",
				details: { section: "adjustment" },
			});
			expect(await stored()).toEqual(nothing);

			// Without the adjustment, the same actor may save.
			expect(await save({ ...given, adjustment: undefined })).toMatchObject({ success: true });
		});
	});

	describe("a resent save", () => {
		/** Another org admin, with their own employee profile. */
		const secondAdmin = async () => (await fixture.seedEmployee({ role: "admin" })).userId;
		const replayed = { success: true, data: { belowStatutoryMinimum: null } };
		const mismatch = {
			success: false,
			code: "ValidationError",
			refusal: "adjustment_replay_mismatch",
			details: { section: "adjustment" },
		};

		it("writes nothing over a later save and keeps one adjustment", async () => {
			await policy({ isCompanyDefault: true });
			const given = {
				policy: { policyId: await policy() },
				customAllowance: { annualDays: "18" },
				adjustment: adjustment(),
			};
			expect(await save(given)).toMatchObject({ success: true });
			const admin = harness.userId;
			harness.userId = await secondAdmin();
			expect(
				await save({ policy: { policyId: null }, customAllowance: { annualDays: "22" } }),
			).toMatchObject({ success: true });
			harness.userId = admin;
			const before = await stored();
			harness.balanceReads = 0;

			expect(await save(given)).toEqual(replayed);

			expect(harness.balanceReads).toBe(0);
			expect(await stored()).toEqual(before);
			expect(before.allowances).toEqual([{ annualDays: 22, carryoverDays: null }]);
			expect(before.adjustments).toHaveLength(1);
		});

		it("replays an adjustment-only save, whatever the stored scale of its days", async () => {
			for (const days of ["2", "-1.5", "1.250"]) {
				const given = { adjustment: adjustment({ days, reason: " Relocation" }) };
				expect(await save(given)).toEqual({
					success: true,
					data: { belowStatutoryMinimum: false },
				});
				expect(await save(given)).toEqual(replayed);
			}
			expect((await stored()).adjustments.map((row) => row.days)).toEqual([
				"2.00",
				"-1.50",
				"1.25",
			]);
			expect(harness.balanceReads).toBe(0);
		});

		it("records one adjustment when both requests run at once", async () => {
			const given = { customAllowance: { annualDays: "25" }, adjustment: adjustment() };
			lock = await holdEmployeeLock(fixture.pool, employeeId);
			const saves = [save(given), save(given)];
			await lock.waitForWaiters(2, saves);
			await lock.release();

			// Either request may win; the other replays it.
			const results = await Promise.all(saves);
			expect(results).toHaveLength(2);
			expect(results).toEqual(
				expect.arrayContaining([
					{ success: true, data: { belowStatutoryMinimum: false } },
					replayed,
				]),
			);
			const after = await stored();
			expect(after.adjustments).toHaveLength(1);
			expect(after.audits).toHaveLength(2);
		});

		it("is refused when its content, year, actor or employee differs", async () => {
			const given = adjustment();
			expect(await save({ adjustment: given })).toMatchObject({ success: true });
			const before = await stored();
			const colleague = await fixture.seedEmployee();
			const customAllowance = { annualDays: "28" };

			expect(await save({ customAllowance, adjustment: { ...given, days: "3" } })).toMatchObject(
				mismatch,
			);
			expect(
				await save({ customAllowance, adjustment: { ...given, reason: "Other" } }),
			).toMatchObject(mismatch);
			expect(await save({ customAllowance, year: 2029, adjustment: given })).toMatchObject(
				mismatch,
			);
			expect(
				await save({ employeeId: colleague.employeeId, customAllowance, adjustment: given }),
			).toMatchObject(mismatch);
			harness.userId = await secondAdmin();
			expect(await save({ customAllowance, adjustment: given })).toMatchObject(mismatch);

			expect(await stored()).toEqual(before);
			expect((await stored(colleague.employeeId)).allowances).toEqual([]);
		});

		it("is refused when its days differ by less than the column stores", async () => {
			const given = adjustment({ days: "2" });
			expect(await save({ adjustment: given })).toMatchObject({ success: true });
			const before = await stored();

			expect(
				await save({
					customAllowance: { annualDays: "28" },
					adjustment: { ...given, days: "2.01" },
				}),
			).toMatchObject(mismatch);
			// The action refuses a third decimal itself, so this one calls the store.
			await expect(
				saveEmployeeAllowance(db, {
					organizationId: fixture.organizationId,
					employeeId,
					year: 2028,
					actor: { userId: fixture.ownerUserId, employeeId: fixture.ownerEmployeeId },
					customAllowance: { annualDays: "28" },
					adjustment: { ...given, days: "2.004" },
				}),
			).rejects.toMatchObject({ code: "adjustment_replay_mismatch" });

			expect(await stored()).toEqual(before);
		});

		it("is refused when another employee's save records the same id first", async () => {
			const colleague = await fixture.seedEmployee();
			const given = adjustment();
			lock = await holdEmployeeLock(fixture.pool, colleague.employeeId);
			await lock.client.query(
				`insert into vacation_adjustment (id, employee_id, year, days, reason, adjusted_by)
				 values ($1, $2, 2028, 2, 'Relocation', $3)`,
				[given.id, colleague.employeeId, fixture.ownerEmployeeId],
			);
			const racing = save({ customAllowance: { annualDays: "28" }, adjustment: given });
			await lock.waitForWaiters(1, [racing]);
			await lock.release();

			expect(await racing).toMatchObject(mismatch);
			expect(await stored()).toMatchObject({ allowances: [], adjustments: [], audits: [] });
		});

		it("records equal adjustments with fresh ids as two", async () => {
			expect(await save({ adjustment: adjustment() })).toMatchObject({ success: true });
			expect(await save({ adjustment: adjustment() })).toMatchObject({ success: true });
			expect((await stored()).adjustments).toHaveLength(2);
		});
	});

	describe("the statutory floor", () => {
		/** German policies: the employee's current one owes 20 days, the next one 25. */
		async function changeToHigherMinimum() {
			const current = await policy();
			const next = await policy({ statutoryMinimumDays: "25" });
			await classify(current, "german");
			await classify(next, "german");
			await assign(current);
			return next;
		}

		it("is the new policy's when the policy changes in the same save, and is never audited", async () => {
			const next = await changeToHigherMinimum();
			const customAllowance = { annualDays: "22" };

			expect(await save({ customAllowance })).toEqual({
				success: true,
				data: { belowStatutoryMinimum: false },
			});
			expect(await save({ policy: { policyId: next }, customAllowance })).toEqual({
				success: true,
				data: { belowStatutoryMinimum: true },
			});

			const { audits } = await stored();
			expect(audits).toHaveLength(3);
			expect(JSON.stringify(audits.map((row) => [row.changes, row.metadata]))).not.toMatch(
				/floor|minimum|basis|"25"|:25\b/i,
			);
		});

		it("is unknown when its lookup fails, and the save stands", async () => {
			await changeToHigherMinimum();
			harness.failNextBalanceRead = true;

			expect(await save({ customAllowance: { annualDays: "18" } })).toEqual({
				success: true,
				data: { belowStatutoryMinimum: null },
			});
			expect((await stored()).allowances).toEqual([{ annualDays: 18, carryoverDays: null }]);
		});

		it("is checked against the stored amount when only the carryover changes", async () => {
			await changeToHigherMinimum();
			await save({ customAllowance: { annualDays: "18" } });

			expect(await save({ customAllowance: { carryoverDays: "3" } })).toEqual({
				success: true,
				data: { belowStatutoryMinimum: true },
			});
			expect((await stored()).allowances).toEqual([{ annualDays: 18, carryoverDays: 3 }]);
		});

		it("is not read without a written custom amount", async () => {
			const next = await changeToHigherMinimum();
			await save({ customAllowance: { annualDays: "18" } });
			harness.balanceReads = 0;
			const notBelow = { success: true, data: { belowStatutoryMinimum: false } };

			expect(await save({ adjustment: adjustment() })).toEqual(notBelow);
			expect(await save({ policy: { policyId: next } })).toEqual(notBelow);
			expect(await save({ customAllowance: { annualDays: "", carryoverDays: " " } })).toEqual(
				notBelow,
			);
			expect(await save({ year: 2029, customAllowance: { carryoverDays: "3" } })).toEqual(notBelow);
			expect(harness.balanceReads).toBe(0);
		});
	});

	describe("beside the other allowance writers", () => {
		it("leaves one row when first custom amounts are saved in parallel", async () => {
			lock = await holdEmployeeLock(fixture.pool, employeeId);
			const saves = [
				save({ customAllowance: { annualDays: "28" } }),
				save({ customAllowance: { annualDays: "28" } }),
				save({ customAllowance: { carryoverDays: "4" } }),
			];
			await lock.waitForWaiters(3, saves);
			await lock.release();

			for (const result of await Promise.all(saves))
				expect(result).toMatchObject({ success: true });
			expect((await stored()).allowances).toEqual([{ annualDays: 28, carryoverDays: 4 }]);
		});

		it("writes to the canonical row when legacy duplicates exist", async () => {
			// Inserted oldest first; the two newest tie on updated_at, so the greater id decides.
			const legacy = [
				["00000000-0000-4000-8000-00000000000f", "2027-02-01T00:00:00Z"],
				["00000000-0000-4000-8000-000000000001", "2027-03-01T00:00:00Z"],
				["00000000-0000-4000-8000-000000000002", "2027-03-01T00:00:00Z"],
			] as const;
			for (const [id, updatedAt] of legacy)
				await fixture.pool.query(
					`insert into employee_vacation_allowance
					 (id, employee_id, year, custom_annual_days, custom_carryover_days, created_at, updated_at)
					 values ($1, $2, 2028, 25, 3, $3, $3)`,
					[id, employeeId, updatedAt],
				);

			expect(await save({ customAllowance: { annualDays: "28" } })).toMatchObject({
				success: true,
			});

			const { rows } = await fixture.pool.query(
				`select right(id::text, 1) as id, custom_annual_days::float8 as "annualDays", custom_carryover_days::float8 as "carryoverDays"
				 from employee_vacation_allowance where employee_id = $1 order by id`,
				[employeeId],
			);
			expect(rows).toEqual([
				{ id: "1", annualDays: 25, carryoverDays: 3 },
				{ id: "2", annualDays: 28, carryoverDays: 3 },
				{ id: "f", annualDays: 25, carryoverDays: 3 },
			]);
		});

		/** A company default whose unused days carry over and expire after June, and another policy. */
		async function carryoverPolicies() {
			const terms = { allowCarryover: true, maxCarryoverDays: "7", carryoverExpiryMonths: 6 };
			const companyDefault = await policy({ ...terms, isCompanyDefault: true });
			const next = await policy(terms);
			await classify(companyDefault, "policy_terms");
			await classify(next, "policy_terms");
			return next;
		}
		const carryOver = () =>
			calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, "UTC");

		// Both saves hold their own employee's lock before either records an adjustment, whose
		// `adjusted_by` check then needs a key share lock on the other's row.
		it("lets two people adjust each other at once", async () => {
			const admin = await fixture.seedEmployee({ role: "admin" });
			const people = [fixture.ownerEmployeeId, admin.employeeId];
			await fixture.pool.query(
				`insert into employee_vacation_allowance (employee_id, year, custom_annual_days, updated_at)
				 select unnest($1::uuid[]), 2028, 25, now()`,
				[people],
			);
			lock = await holdEmployeeLock(fixture.pool, fixture.employeeId);
			await lock.client.query(
				"select id from employee_vacation_allowance where employee_id = any($1::uuid[]) for update",
				[people],
			);
			const given = () => ({ customAllowance: { annualDays: "28" }, adjustment: adjustment() });
			const byOwner = save({ ...given(), employeeId: admin.employeeId });
			await lock.waitForWaiters(1, [byOwner]);
			harness.userId = admin.userId;
			const byAdmin = save({ ...given(), employeeId: fixture.ownerEmployeeId });
			await lock.waitForWaiters(2, [byOwner, byAdmin]);
			await lock.release();

			expect(await byOwner).toMatchObject({ success: true });
			expect(await byAdmin).toMatchObject({ success: true });
			for (const person of people) expect((await stored(person)).adjustments).toHaveLength(1);
		});

		// The save queues on the employee row first: had it not taken the policy lock before, the
		// carryover would take that lock and wait behind it, and each would wait for the other.
		it("does not deadlock with the year-end carryover", async () => {
			const next = await carryoverPolicies();
			lock = await holdEmployeeLock(fixture.pool, employeeId);
			const saving = save({ policy: { policyId: next }, customAllowance: { annualDays: "28" } });
			await lock.waitForWaiters(1, [saving]);
			const carrying = carryOver();
			await lock.waitForWaiters(2, [saving, carrying]);
			await lock.release();

			expect(await saving).toMatchObject({ success: true });
			const carried = await carrying;
			expect(carried.errors).toEqual([]);
			expect(carried.results.find((row) => row.employeeId === employeeId)).toMatchObject({
				carryoverApplied: 7,
			});
			expect((await stored()).allowances).toEqual([{ annualDays: 28, carryoverDays: 7 }]);
		});

		it("does not deadlock with the carryover expiry", async () => {
			const next = await carryoverPolicies();
			await carryOver();
			lock = await holdEmployeeLock(fixture.pool, employeeId);
			const saving = save({ policy: { policyId: next }, customAllowance: { annualDays: "28" } });
			await lock.waitForWaiters(1, [saving]);
			const expiring = expireCarryoverDays(
				fixture.organizationId,
				fixture.ownerUserId,
				new Date("2028-07-02T00:00:00Z"),
				"UTC",
			);
			await lock.waitForWaiters(2, [saving, expiring]);
			await lock.release();

			expect(await saving).toMatchObject({ success: true });
			expect((await expiring).details.map((row) => row.employeeId)).toContain(employeeId);
			expect((await stored()).allowances).toEqual([{ annualDays: 28, carryoverDays: 0 }]);
		});
	});

	describe("whom and what it accepts", () => {
		it("lets a scoped manager save for their reports only", async () => {
			const manager = await fixture.seedEmployee();
			const stranger = await fixture.seedEmployee();
			await fixture.pool.query("update employee set role = 'manager' where id = $1", [
				manager.employeeId,
			]);
			await fixture.db.insert(employeeManagers).values({
				employeeId,
				managerId: manager.employeeId,
				isPrimary: true,
				assignedBy: fixture.ownerUserId,
			});
			harness.userId = manager.userId;
			const given = { customAllowance: { annualDays: "28" }, adjustment: adjustment() };

			expect(await save(given)).toMatchObject({ success: true });
			const after = await stored();
			expect(after.adjustments).toMatchObject([
				{ id: given.adjustment.id, adjustedBy: manager.employeeId },
			]);
			expect(after.audits.map((row) => row.performedBy)).toEqual([manager.userId, manager.userId]);

			// The committed adjustment too: a replay refusal would tell the manager that its id exists.
			for (const resent of [adjustment(), given.adjustment])
				expect(
					await save({ ...given, employeeId: stranger.employeeId, adjustment: resent }),
				).toMatchObject({ success: false, code: "AuthorizationError" });
			expect(await stored()).toEqual(after);
			expect(await stored(stranger.employeeId)).toMatchObject({
				allowances: [],
				adjustments: [],
				audits: [],
			});
		});

		it("does not find another organization's employee", async () => {
			const other = await fixture.seedEmployee({
				organizationId: await fixture.createOrganization(),
			});
			expect(
				await save({ employeeId: other.employeeId, customAllowance: { annualDays: "28" } }),
			).toMatchObject({ success: false, code: "NotFoundError" });
			expect((await stored(other.employeeId)).allowances).toEqual([]);
		});

		it("gives a former employee no policy, but ends theirs and saves the rest", async () => {
			const current = await policy();
			const next = await policy();
			const former = await fixture.seedEmployee({ isActive: false });
			employeeId = former.employeeId;
			await assign(current);
			const customAllowance = { annualDays: "28" };

			expect(await save({ policy: { policyId: next }, customAllowance })).toMatchObject({
				success: false,
				code: "ValidationError",
				refusal: "former_employee",
			});
			expect((await stored()).allowances).toEqual([]);

			expect(await save({ policy: { policyId: null }, customAllowance })).toMatchObject({
				success: true,
			});
			const after = await stored();
			expect(after.assignments).toEqual([{ policyId: current, from: "2026-01-01", until: TODAY }]);
			expect(after.audits.map((row) => row.changes)).toContainEqual({
				policyId: { from: current, to: null },
				effectiveStartDate: TODAY,
			});
		});

		it("neither writes nor audits a policy that already applies today", async () => {
			const current = await policy();
			expect(await save({ policy: { policyId: null } })).toMatchObject({ success: true });
			await assign(current);
			expect(await save({ policy: { policyId: current } })).toMatchObject({ success: true });

			expect(await stored()).toMatchObject({
				assignments: [{ policyId: current, from: "2026-01-01", until: null }],
				audits: [],
			});
		});

		// A validation failure is definite; a database error would leave the save unconfirmed.
		it.each<[string, Partial<SaveInput>]>([
			["an adjustment id that is no UUID", { adjustment: adjustment({ id: "draft-1" }) }],
			["adjustment days that are no number", { adjustment: adjustment({ days: "two" }) }],
			["more adjustment days than can be stored", { adjustment: adjustment({ days: "1000" }) }],
			["adjustment days with a third decimal", { adjustment: adjustment({ days: "2.004" }) }],
			["adjustment days with an exponent", { adjustment: adjustment({ days: "2e0" }) }],
			["an adjustment with a blank reason", { adjustment: adjustment({ reason: " " }) }],
			["annual days that are no finite number", { customAllowance: { annualDays: "NaN" } }],
			["carryover days that are no number", { customAllowance: { carryoverDays: "3 days" } }],
		])("refuses %s before any write", async (_case, given) => {
			expect(
				await save({ ...given, customAllowance: { annualDays: "28", ...given.customAllowance } }),
			).toMatchObject({ success: false, code: "ValidationError" });
			expect(await stored()).toMatchObject({ allowances: [], adjustments: [], audits: [] });
		});
	});
});
