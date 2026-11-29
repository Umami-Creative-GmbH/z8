/**
 * #2136: on an accrual policy, a minor's available balance is floored at the youth minimum
 * (§ 19 Abs. 2 JArbSchG) on read, against PostgreSQL, without writing any adjustment.
 *
 * Local contract: pnpm --filter webapp test:integration
 */

import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);

const {
	vacationAdjustment,
	vacationAllowance,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { mondayToFriday } = await import("./absence-days");
const { accrueVacationPeriods } = await import("./vacation-accrual");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { findYearsExceedingBalance } = await import("./vacation-year-balance-store");

const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

describe("youth minimum floor on accrual policies (#2136)", () => {
	let fixture: LifecycleDatabaseFixture;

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

	async function germanMonthlyPolicy(annualDays: string) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Monthly ${crypto.randomUUID()}`,
				startDate: "2027-01-01",
				isCompanyDefault: false,
				defaultAnnualDays: annualDays,
				statutoryMinimumDays: "20",
				accrualType: "monthly",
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

	/** A 14-year-old on 1 January 2027 (30 Werktage → 25 days), employed since 2020. */
	async function minorOn(policyId: string, lastWorkingDay: string | null) {
		const { employeeId } = await fixture.seedEmployee({
			withPeriod: false,
			isActive: lastWorkingDay === null,
			startDate: new Date("2020-01-01T00:00:00.000Z"),
			endDate: lastWorkingDay ? new Date(`${lastWorkingDay}T00:00:00.000Z`) : null,
		});
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("2012-06-01T00:00:00.000Z"),
			employeeId,
		]);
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
			currentDate: new Date("2027-08-15T00:00:00.000Z"),
		});
		return balances.get(employeeId);
	}

	async function adjustmentsOf(employeeId: string) {
		return fixture.db
			.select({ kind: vacationAdjustment.kind, days: vacationAdjustment.days })
			.from(vacationAdjustment)
			.where(and(eq(vacationAdjustment.employeeId, employeeId), eq(vacationAdjustment.year, 2027)));
	}

	it("gives a minor leaving in July after the waiting period at least the youth minimum", async () => {
		const employeeId = await minorOn(await germanMonthlyPolicy("20"), "2027-07-31");
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		// Seven monthly shares of 20/12, posted as 1.67 each.
		const posted = await adjustmentsOf(employeeId);
		expect(posted).toHaveLength(7);

		const balance = await balanceOf(employeeId);
		expect(balance).toMatchObject({ totalDays: 25, remainingDays: 25 });
		expect(balance?.allowance?.accrualFloorDays).toBe(25);
	});

	it("writes no adjustment for the floor and never counts it twice", async () => {
		const leaver = await minorOn(await germanMonthlyPolicy("20"), "2027-07-31");
		const fullYear = await minorOn(await germanMonthlyPolicy("30"), null);
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		const before = {
			leaver: await adjustmentsOf(leaver),
			fullYear: await adjustmentsOf(fullYear),
		};

		await balanceOf(leaver);
		await balanceOf(fullYear);
		expect(await adjustmentsOf(leaver)).toEqual(before.leaver);
		expect(await adjustmentsOf(fullYear)).toEqual(before.fullYear);
		expect(before.leaver.every((row) => row.kind === "accrual")).toBe(true);

		// Twelve shares of 2.5 are above the 25-day floor: the balance is the accrual alone.
		expect(await balanceOf(fullYear)).toMatchObject({ totalDays: 30, allowanceDays: 0 });
	});

	it("validates a vacation request against the floored balance", async () => {
		const employeeId = await minorOn(await germanMonthlyPolicy("20"), "2027-07-31");
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		const exceeding = (endDate: string) =>
			findYearsExceedingBalance(fixture.db, {
				organizationId: fixture.organizationId,
				employeeId,
				// Fifteen working days from Monday 7 June 2027: more than the 11.69 days posted.
				absence: {
					startDate: "2027-06-07",
					startPeriod: "full_day",
					endDate,
					endPeriod: "full_day",
				},
				isWorkingDay: mondayToFriday,
				currentDate: new Date("2027-05-15T00:00:00.000Z"),
			});

		expect(await exceeding("2027-06-25")).toEqual([]);
		// Six weeks, thirty working days: beyond the 25-day floor.
		expect(await exceeding("2027-07-16")).toEqual([expect.objectContaining({ year: 2027 })]);
	});
});
