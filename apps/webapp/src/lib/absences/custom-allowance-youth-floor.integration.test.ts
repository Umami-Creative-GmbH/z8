/**
 * #2137: the shared balance store reads a minor's custom allowance floored at the youth minimum
 * (§ 19 Abs. 2 JArbSchG) without rewriting it, and marks a missing birthday as "not assessed" for
 * HR, against PostgreSQL, under a German-designated policy behind the rollout gate.
 *
 * Local contract: pnpm --filter webapp test:integration
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);

const {
	employeeVacationAllowance,
	vacationAllowance,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { explainVacationAllowance, explainYouthMinimumAssessment } =
	await import("./prorated-allowance-explanation");
const { createTestTolgee } = await import("@/test/render-with-translations");

describe("custom allowance youth floor (#2137)", () => {
	let fixture: LifecycleDatabaseFixture;
	let t: (key: string, fallback: string, params?: Record<string, string | number>) => string;

	beforeAll(async () => {
		const tolgee = createTestTolgee("en");
		await tolgee.run();
		t = (key, fallback, params) => tolgee.t(key, fallback, params);
	});
	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01', calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
	});
	afterEach(async () => {
		await fixture?.close();
	});

	async function germanPolicy() {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${crypto.randomUUID()}`,
				startDate: "2027-01-01",
				isCompanyDefault: false,
				defaultAnnualDays: "20",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId: created.id,
			expiryRules: "german",
			classifiedBy: fixture.ownerUserId,
		});
		return created.id;
	}

	async function employeeUnder(policyId: string, birthday: Date | null) {
		const { employeeId } = await fixture.seedEmployee();
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [birthday, employeeId]);
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId,
			effectiveStartDate: "2027-01-01",
			createdBy: fixture.ownerUserId,
		});
		return employeeId;
	}

	async function balanceOf(employeeId: string) {
		const { balances } = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2027,
			timezone: "UTC",
		});
		return balances.get(employeeId);
	}

	it("reads a minor's custom allowance at the youth minimum and leaves the stored value", async () => {
		// 15 on 1 January 2027: 30 Werktage on a five-day week = 25 days.
		const employeeId = await employeeUnder(
			await germanPolicy(),
			new Date("2011-06-01T00:00:00.000Z"),
		);
		await fixture.db
			.insert(employeeVacationAllowance)
			.values({ employeeId, year: 2027, customAnnualDays: "18" });

		const balance = await balanceOf(employeeId);
		expect(balance).toMatchObject({
			allowanceDays: 25,
			allowance: {
				days: 25,
				customAllowanceDays: 18,
				youthFloorDays: 25,
				reason: { kind: "none", cause: "custom_allowance" },
			},
		});
		expect(
			explainVacationAllowance({
				allowance: balance?.allowance as NonNullable<typeof balance>["allowance"] & object,
				year: 2027,
				locale: "en-GB",
				t,
			}),
		).toContain("§ 19 Abs. 2 JArbSchG");
		const stored = await fixture.pool.query(
			"select custom_annual_days from employee_vacation_allowance where employee_id=$1",
			[employeeId],
		);
		expect(Number(stored.rows[0].custom_annual_days)).toBe(18);
	});

	it("gives an employee without a birthday the policy allowance and HR a 'not assessed' note", async () => {
		const employeeId = await employeeUnder(await germanPolicy(), null);

		const balance = await balanceOf(employeeId);
		expect(balance?.allowanceDays).toBe(20);
		expect(balance?.allowance?.statutoryMinimum).toEqual({
			policyDays: 20,
			youth: null,
			days: 20,
			youthNotAssessed: true,
		});
		const allowance = balance?.allowance as NonNullable<typeof balance>["allowance"] & object;
		// HR's note; the employee's explanation of the allowance never carries it.
		expect(explainYouthMinimumAssessment({ allowance, t })).toMatch(/not assessed/);
		expect(
			explainVacationAllowance({ allowance, year: 2027, locale: "en-GB", t }) ?? "",
		).not.toMatch(/not assessed/);
	});
});
