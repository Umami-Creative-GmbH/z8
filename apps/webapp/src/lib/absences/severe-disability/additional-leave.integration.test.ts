/**
 * #2139: the additional leave for severe disability (§ 208 SGB IX) in the shared vacation
 * balance, against PostgreSQL. A distinct statutory component derived when read: counted exactly
 * once, never written into accrual adjustments, only under a German-designated policy behind the
 * rollout gate, and shown only to the employee and holders of the severe disability permission.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/absences/severe-disability
 */

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	LifecycleDatabaseFixture,
	SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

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
			getSession: async () =>
				harness.userId
					? {
							user: { id: harness.userId, role: "user", email: `${harness.userId}@example.test` },
							session: {
								id: `session-${harness.userId}`,
								userId: harness.userId,
								activeOrganizationId: harness.organizationId,
							},
						}
					: null,
		},
	},
}));

const { getVacationBalance } = await import("@/app/[locale]/(app)/absences/queries");
const { getEmployeeVacationBalance } =
	await import("@/app/[locale]/(app)/settings/vacation/actions");
const {
	employeeManagers,
	vacationAdjustment,
	vacationAllowance,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { accrueVacationPeriods } = await import("../vacation-accrual");
const { loadVacationBalances } = await import("../vacation-balance-store");
const { recordSevereDisabilityPeriod } = await import("./severe-disability");
const { mayViewAdditionalLeave } = await import("./additional-leave-visibility");

describe("additional leave for severe disability in the vacation balance (#2139)", () => {
	let fixture: LifecycleDatabaseFixture;
	let worker: SeededEmployee;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01' where organization_id=$1",
			[fixture.organizationId],
		);
		worker = await fixture.seedEmployee({ startDate: new Date("2020-01-01T00:00:00.000Z") });
		harness.userId = fixture.ownerUserId;
		harness.organizationId = fixture.organizationId;
	});
	afterEach(async () => {
		// `adjusted_by` does not cascade, so the organization cleanup needs the rows gone first.
		await fixture?.db
			.delete(vacationAdjustment)
			.where(eq(vacationAdjustment.employeeId, worker.employeeId));
		await fixture?.close();
	});

	async function admit() {
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
	}

	/** The company default from 2025, designated as `expiryRules` (unclassified when null). */
	async function companyPolicy(
		expiryRules: "german" | "policy_terms" | null,
		options: { annualDays?: string; accrualType?: "annual" | "monthly" } = {},
	) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${randomUUID()}`,
				startDate: "2025-01-01",
				isCompanyDefault: true,
				defaultAnnualDays: options.annualDays ?? "30",
				statutoryMinimumDays: "20",
				accrualType: options.accrualType ?? "annual",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		if (expiryRules) {
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules,
				classifiedBy: fixture.ownerUserId,
			});
		}
		return created.id;
	}

	async function recordStatus(validFrom: string, validUntil: string | null = null) {
		await recordSevereDisabilityPeriod({
			organizationId: fixture.organizationId,
			actorUserId: fixture.ownerUserId,
			employeeId: worker.employeeId,
			validFrom,
			validUntil,
		});
	}

	async function balancesOf(year = 2026) {
		return loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [worker.employeeId],
			year,
			timezone: "UTC",
		});
	}

	it("adds one working week on top of the policy, once, in totals and own-year leave", async () => {
		await companyPolicy("german");
		await recordStatus("2024-05-01");
		await admit();

		const result = await balancesOf();
		expect(result.additionalLeave.get(worker.employeeId)).toEqual({
			days: 5,
			rule: "status_all_year",
		});
		const balance = result.balances.get(worker.employeeId);
		expect(balance).toMatchObject({ allowanceDays: 30, totalDays: 35, remainingDays: 35 });
		// The store never puts the component on the balance itself.
		expect(balance).not.toHaveProperty("additionalLeave");
		// The year-end transfer plans from this own-year leave: 35 days, German-protected.
		const own = result.yearLeave.get(worker.employeeId)?.leave ?? [];
		expect(own.reduce((sum, item) => sum + item.capacity, 0)).toBe(35);
		expect(own.every((item) => item.protection === "german_protection")).toBe(true);
	});

	it("is never written into accrual adjustments and counts exactly once on an accrual policy", async () => {
		await companyPolicy("german", { annualDays: "24", accrualType: "monthly" });
		await recordStatus("2024-05-01");
		await admit();
		await accrueVacationPeriods(fixture.organizationId, { year: 2026, months: [1, 2, 3] });

		const rows = await fixture.db
			.select({ days: vacationAdjustment.days })
			.from(vacationAdjustment)
			.where(
				and(
					eq(vacationAdjustment.employeeId, worker.employeeId),
					eq(vacationAdjustment.year, 2026),
				),
			);
		expect(rows.map((row) => row.days)).toEqual(["2.00", "2.00", "2.00"]);
		expect((await balancesOf()).balances.get(worker.employeeId)).toMatchObject({
			allowanceDays: 0,
			totalDays: 11,
		});
	});

	it("follows the status of part of the year: 1/12 per full month, rounded up from ½ day", async () => {
		await companyPolicy("german");
		await recordStatus("2026-07-01");
		await admit();

		expect((await balancesOf()).balances.get(worker.employeeId)?.totalDays).toBe(33);
	});

	it.each(["policy_terms", null] as const)(
		"does not apply under a policy designated %s",
		async (expiryRules) => {
			await companyPolicy(expiryRules);
			await recordStatus("2024-05-01");
			await admit();
			const result = await balancesOf();
			expect(result.additionalLeave.size).toBe(0);
			expect(result.balances.get(worker.employeeId)?.totalDays).toBe(30);
		},
	);

	it("does not apply outside the rollout gate", async () => {
		await companyPolicy("german");
		await recordStatus("2024-05-01");
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=false where organization_id=$1",
			[fixture.organizationId],
		);
		const result = await balancesOf();
		expect(result.additionalLeave.size).toBe(0);
		expect(result.balances.get(worker.employeeId)?.totalDays).toBe(30);
	});

	it("shows the § 208 line to the employee and an admin; a manager sees only totals", async () => {
		await companyPolicy("german");
		await recordStatus("2024-05-01");
		await admit();
		const manager = await fixture.seedEmployee();
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		await fixture.db.insert(employeeManagers).values({
			employeeId: worker.employeeId,
			managerId: manager.employeeId,
			isPrimary: true,
			assignedBy: fixture.ownerUserId,
		});

		harness.userId = manager.userId;
		const managed = await getEmployeeVacationBalance(worker.employeeId);
		if (!managed.success) throw new Error(managed.error);
		expect(managed.data.balance).toMatchObject({ totalDays: 35 });
		expect(managed.data.balance).not.toHaveProperty("additionalLeave");

		harness.userId = fixture.ownerUserId;
		const admin = await getEmployeeVacationBalance(worker.employeeId);
		if (!admin.success) throw new Error(admin.error);
		expect(admin.data.balance).toMatchObject({
			totalDays: 35,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});

		// The employee's own Absences page balance.
		expect(await getVacationBalance(worker.employeeId, 2026)).toMatchObject({
			totalDays: 35,
			additionalLeave: { days: 5 },
		});
		const scope = { organizationId: fixture.organizationId, employeeId: worker.employeeId };
		expect(
			await mayViewAdditionalLeave(fixture.db, { ...scope, viewerUserId: worker.userId }),
		).toBe(true);
		expect(
			await mayViewAdditionalLeave(fixture.db, { ...scope, viewerUserId: manager.userId }),
		).toBe(false);
	});
});
