/**
 * #2136: on an accrual policy, a minor's available balance is floored at the youth minimum
 * (§ 19 Abs. 2 JArbSchG) on read, against PostgreSQL, without writing any adjustment.
 *
 * Local contract: bun run --filter webapp test:integration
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
	employeeVacationAllowance,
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

	async function germanMonthlyPolicy(annualDays: string, expiryRules: "german" | null = "german") {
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
		if (expiryRules)
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules,
				classifiedBy: fixture.ownerUserId,
			});
		return created.id;
	}

	/** An adult (born 1990), employed since 2020. */
	async function adultOn(policyId: string, lastWorkingDay: string | null) {
		const employeeId = await minorOn(policyId, lastWorkingDay);
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("1990-06-01T00:00:00.000Z"),
			employeeId,
		]);
		return employeeId;
	}

	/** A 14-year-old on 1 January 2027 (30 Werktage → 25 days), employed since 2020. */
	async function minorOn(
		policyId: string,
		lastWorkingDay: string | null,
		startDate = "2020-01-01",
	) {
		const { employeeId } = await fixture.seedEmployee({
			withPeriod: false,
			isActive: lastWorkingDay === null,
			startDate: new Date(`${startDate}T00:00:00.000Z`),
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

	describe("request validation as of the request date", () => {
		const request = (employeeId: string, input: { from: string; to: string; on: string }) =>
			findYearsExceedingBalance(fixture.db, {
				organizationId: fixture.organizationId,
				employeeId,
				absence: {
					startDate: input.from,
					startPeriod: "full_day",
					endDate: input.to,
					endPeriod: "full_day",
				},
				isWorkingDay: mondayToFriday,
				currentDate: new Date(`${input.on}T12:00:00.000Z`),
			});

		it("never lets a September hire spend the floor before it has arisen", async () => {
			// 12 days a year accrue 1 day a month, below the youth minimum's 25/12 per month.
			const employeeId = await minorOn(await germanMonthlyPolicy("12"), null, "2027-09-01");
			await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: [9] });
			// Mid-September: one day posted, no full month yet, so no floor: two days exceed it.
			expect(
				await request(employeeId, { from: "2027-10-11", to: "2027-10-12", on: "2027-09-15" }),
			).toEqual([expect.objectContaining({ year: 2027 })]);

			// After the first full month: 25/12 = 2.09 days have arisen, above the 2 posted.
			await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: [10] });
			expect(
				await request(employeeId, { from: "2027-10-11", to: "2027-10-12", on: "2027-10-01" }),
			).toEqual([]);
			const { balances } = await loadVacationBalances(fixture.db, {
				organizationId: fixture.organizationId,
				employeeIds: [employeeId],
				year: 2027,
				timezone: "UTC",
				currentDate: new Date("2027-10-01T12:00:00.000Z"),
			});
			expect(balances.get(employeeId)).toMatchObject({ totalDays: 2.09 });
			// Three days are still more than has arisen.
			expect(
				await request(employeeId, { from: "2027-10-11", to: "2027-10-13", on: "2027-10-01" }),
			).toEqual([expect.objectContaining({ year: 2027 })]);
		});

		it("credits nothing of a German designation before it starts", async () => {
			// Hired 1 January under a policy without the German designation, German-designated
			// from 1 July; 12 days a year accrue 1 a month.
			const plain = await germanMonthlyPolicy("12", null);
			const german = await germanMonthlyPolicy("12");
			const employeeId = await minorOn(plain, null, "2027-01-01");
			await fixture.pool.query(
				"update vacation_policy_assignment set effective_end_date=DATE '2027-07-01' where employee_id=$1",
				[employeeId],
			);
			await fixture.db.insert(vacationPolicyAssignment).values({
				organizationId: fixture.organizationId,
				policyId: german,
				assignmentType: "employee",
				employeeId,
				effectiveStartDate: "2027-07-01",
				createdBy: fixture.ownerUserId,
			});

			// 31 January: a full month, but none of it German-designated, and nothing posted yet.
			expect(
				await request(employeeId, { from: "2027-02-01", to: "2027-02-01", on: "2027-01-31" }),
			).toEqual([expect.objectContaining({ year: 2027 })]);

			// 15 July: waiting period complete, the German half of the youth minimum (12.5 days)
			// floors the 7 days posted.
			await accrueVacationPeriods(fixture.organizationId, {
				year: 2027,
				months: [1, 2, 3, 4, 5, 6, 7],
			});
			expect(
				await request(employeeId, { from: "2027-08-02", to: "2027-08-13", on: "2027-07-15" }),
			).toEqual([]);
			expect(
				await request(employeeId, { from: "2027-08-02", to: "2027-08-18", on: "2027-07-15" }),
			).toEqual([expect.objectContaining({ year: 2027 })]);
		});

		it("gives a continuing minor the whole floor in January", async () => {
			const employeeId = await minorOn(await germanMonthlyPolicy("20"), null);
			await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: [1] });
			// Twenty working days in February against 1.67 posted: the 25-day floor covers them.
			expect(
				await request(employeeId, { from: "2027-02-01", to: "2027-02-26", on: "2027-01-10" }),
			).toEqual([]);
		});
	});

	it("gives an adult leaving in July after the waiting period the policy's statutory minimum", async () => {
		const employeeId = await adultOn(await germanMonthlyPolicy("30"), "2027-07-31");
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		// Seven monthly shares of 2.5 posted, floored at the policy's 20-day statutory minimum.
		expect(await adjustmentsOf(employeeId)).toHaveLength(7);
		const balance = await balanceOf(employeeId);
		expect(balance).toMatchObject({ totalDays: 20, remainingDays: 20 });
		expect(balance?.allowance).toMatchObject({
			accrualFloorDays: 20,
			accrualFloorRaisedFrom: 17.5,
			statutoryMinimum: { policyDays: 20, youth: null, days: 20 },
		});
	});

	it("floors the accrual of a custom allowance on an accrual policy", async () => {
		const employeeId = await adultOn(await germanMonthlyPolicy("30"), "2027-07-31");
		await fixture.db.insert(employeeVacationAllowance).values({
			employeeId,
			year: 2027,
			customAnnualDays: "12",
		});
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		// Seven monthly shares of the custom 12 days, floored at the policy's 20-day minimum.
		expect(await adjustmentsOf(employeeId)).toHaveLength(7);
		const balance = await balanceOf(employeeId);
		expect(balance).toMatchObject({ totalDays: 20 });
		expect(balance?.allowance).toMatchObject({
			days: 12,
			accrualFloorDays: 20,
			accrualFloorRaisedFrom: 7,
			statutoryFloor: { days: 20 },
		});
	});

	it("does not floor an adult's accrual under a policy not designated for German leave rules", async () => {
		const employeeId = await adultOn(await germanMonthlyPolicy("30", null), "2027-07-31");
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });
		const balance = await balanceOf(employeeId);
		expect(balance?.allowance?.accrualFloorDays).toBeUndefined();
		expect(balance?.totalDays).toBe(17.5);
	});

	it("does not floor the balance while the rollout gate is closed", async () => {
		const policyId = await germanMonthlyPolicy("20");
		await fixture.pool.query("update vacation_allowance set is_company_default=true where id=$1", [
			policyId,
		]);
		const employeeId = await minorOn(policyId, "2027-07-31");
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=false where organization_id=$1",
			[fixture.organizationId],
		);
		await accrueVacationPeriods(fixture.organizationId, { year: 2027, months: ALL_MONTHS });

		const balance = await balanceOf(employeeId);
		expect(balance?.allowance?.accrualFloorDays).toBeUndefined();
		expect(balance?.totalDays).toBe(11.69);
	});
});
