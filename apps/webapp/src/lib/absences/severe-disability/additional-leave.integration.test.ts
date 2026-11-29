/**
 * #2139: the additional leave for severe disability (§ 208 SGB IX) in the shared vacation
 * balance, against PostgreSQL. A distinct statutory component derived when read: counted exactly
 * once, never written into accrual adjustments, only under a German-designated policy behind the
 * rollout gate, German-protected through carryover and expiry, and shown only to the employee and
 * holders of the severe disability permission; everyone else gets figures that add up to the
 * totals without it.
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
const { getEmployeeAdjustmentSummary, getEmployeeVacationBalance, getEmployeesWithAllowances } =
	await import("@/app/[locale]/(app)/settings/vacation/actions");
const { getManagerAbsenceEmployees } = await import("@/app/[locale]/(app)/team/absences/actions");
const {
	employeeManagers,
	vacationAdjustment,
	vacationAllowance,
	vacationEarningYearLeave,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { generateAccrualProjectionResult } = await import("@/lib/reporting/vacation-reports");
const { mondayToFriday } = await import("../absence-days");
const { accrueVacationPeriods } = await import("../vacation-accrual");
const { loadVacationBalances } = await import("../vacation-balance-store");
const { commitAnnualVacationCarryover, expireCommittedVacationCarryover } =
	await import("../vacation-carryover");
const { findYearsExceedingBalance } = await import("../vacation-year-balance-store");
const { recordSevereDisabilityPeriod } = await import("./severe-disability");
const { mayViewAdditionalLeave } = await import("./additional-leave-visibility");

type PolicyOptions = {
	annualDays?: string;
	accrualType?: "annual" | "monthly";
	isCompanyDefault?: boolean;
	separateTerms?: boolean;
	/** A zero cap forfeits every day the policy's own carryover terms govern. */
	maxCarryoverDays?: string;
};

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

	/**
	 * A policy from 2025, designated as `expiryRules` (unclassified when null); the company default
	 * unless said otherwise.
	 */
	async function vacationPolicy(
		expiryRules: "german" | "policy_terms" | null,
		options: PolicyOptions = {},
	) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${randomUUID()}`,
				startDate: "2025-01-01",
				isCompanyDefault: options.isCompanyDefault ?? true,
				defaultAnnualDays: options.annualDays ?? "30",
				statutoryMinimumDays: "20",
				accrualType: options.accrualType ?? "annual",
				...(options.maxCarryoverDays !== undefined
					? {
							allowCarryover: true,
							maxCarryoverDays: options.maxCarryoverDays,
							carryoverExpiryMonths: 3,
						}
					: {}),
				createdBy: fixture.ownerUserId,
			})
			.returning();
		if (expiryRules) {
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules,
				...(options.separateTerms
					? { extraDaysSeparateTerms: true, extraDaysTermsBasis: "Contract § 7" }
					: {}),
				classifiedBy: fixture.ownerUserId,
			});
		}
		return created.id;
	}

	/** Assigns the worker `policyId` from `from` on. */
	async function assign(policyId: string, from: string) {
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId: worker.employeeId,
			effectiveStartDate: from,
			createdBy: fixture.ownerUserId,
		});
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

	async function balancesOf(year = 2026, currentDate?: Date) {
		return loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [worker.employeeId],
			year,
			timezone: "UTC",
			...(currentDate ? { currentDate } : {}),
		});
	}

	async function seedManager() {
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
		return manager;
	}

	/** The worker's committed earning-year rows received in `year`. */
	async function carriedRows(year: number) {
		return fixture.db
			.select({
				portion: vacationEarningYearLeave.portion,
				days: vacationEarningYearLeave.days,
				earningPolicyId: vacationEarningYearLeave.earningPolicyId,
				expiredAt: vacationEarningYearLeave.expiredAt,
			})
			.from(vacationEarningYearLeave)
			.where(
				and(
					eq(vacationEarningYearLeave.employeeId, worker.employeeId),
					eq(vacationEarningYearLeave.receivingYear, year),
				),
			);
	}

	it("adds one working week on top of the policy, once, in totals and own-year leave", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");

		const result = await balancesOf();
		const revealable = result.additionalLeave.get(worker.employeeId);
		expect(revealable?.leave).toEqual({ days: 5, rule: "status_all_year" });
		// Everyone else gets the days folded into the allowance, without a line of their own.
		const folded = result.balances.get(worker.employeeId);
		expect(folded).toMatchObject({ allowanceDays: 35, totalDays: 35, remainingDays: 35 });
		expect(folded).not.toHaveProperty("additionalLeave");
		// The split balance, for the employee and permission holders.
		expect(revealable?.balance).toMatchObject({
			allowanceDays: 30,
			totalDays: 35,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});
		// The year-end transfer plans from this own-year leave: 35 days, German-protected.
		const own = result.yearLeave.get(worker.employeeId)?.leave ?? [];
		expect(own.reduce((sum, item) => sum + item.capacity, 0)).toBe(35);
		expect(own.every((item) => item.protection === "german_protection")).toBe(true);
	});

	it("is never written into accrual adjustments and counts exactly once on an accrual policy", async () => {
		await vacationPolicy("german", { annualDays: "24", accrualType: "monthly" });
		await recordStatus("2024-05-01");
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
		const result = await balancesOf();
		expect(result.balances.get(worker.employeeId)).toMatchObject({
			allowanceDays: 0,
			totalDays: 11,
		});
		// The accrual to date others see takes the days; the stored accrual is the policy's alone.
		expect(result.adjustments.get(worker.employeeId)).toMatchObject({ manual: 0, accrual: 11 });
		expect(result.additionalLeave.get(worker.employeeId)?.adjustments).toMatchObject({
			accrual: 6,
		});
	});

	it("follows the status of part of the year: 1/12 per full month, rounded up from ½ day", async () => {
		await vacationPolicy("german");
		await recordStatus("2026-07-01");

		expect((await balancesOf()).balances.get(worker.employeeId)?.totalDays).toBe(33);
	});

	it.each(["policy_terms", null] as const)(
		"does not apply under a policy designated %s",
		async (expiryRules) => {
			await vacationPolicy(expiryRules);
			await recordStatus("2024-05-01");
			const result = await balancesOf();
			expect(result.additionalLeave.size).toBe(0);
			expect(result.balances.get(worker.employeeId)?.totalDays).toBe(30);
		},
	);

	it("does not apply outside the rollout gate", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		await fixture.pool.query(
			"update vacation_policy_rollout set calculations_enabled=false where organization_id=$1",
			[fixture.organizationId],
		);
		const result = await balancesOf();
		expect(result.additionalLeave.size).toBe(0);
		expect(result.balances.get(worker.employeeId)?.totalDays).toBe(30);
	});

	it("keeps German protection after a mid-year switch to a policy following its own terms", async () => {
		// German-designated January to June earns 3 days; from 1 July a policy with a zero cap holds.
		await vacationPolicy("german");
		const ownTerms = await vacationPolicy("policy_terms", {
			isCompanyDefault: false,
			maxCarryoverDays: "0",
		});
		await assign(ownTerms, "2026-07-01");
		await recordStatus("2024-05-01");

		const source = await balancesOf();
		expect(source.additionalLeave.get(worker.employeeId)?.leave.days).toBe(3);
		const own = source.yearLeave.get(worker.employeeId)?.leave ?? [];
		expect(
			own.map(({ portion, protection, capacity }) => ({ portion, protection, capacity })),
		).toEqual([
			{ portion: "all", protection: "policy_terms", capacity: 30 },
			{ portion: "statutory", protection: "german_protection", capacity: 3 },
		]);

		const committed = await commitAnnualVacationCarryover(
			fixture.organizationId,
			2026,
			fixture.ownerUserId,
			"UTC",
		);
		expect(committed.errors).toEqual([]);
		// The zero cap forfeits the policy's own days; the German-protected 3 days carry.
		const rows = await carriedRows(2027);
		expect(
			rows.filter((row) => Number(row.days) > 0).map((row) => ({ ...row, days: Number(row.days) })),
		).toMatchObject([{ portion: "statutory", days: 3, expiredAt: null }]);

		// No leave notice: the expiry job leaves them, and they stay requestable after the deadline.
		const afterDeadline = new Date("2027-06-01T00:00:00.000Z");
		await expireCommittedVacationCarryover(
			fixture.organizationId,
			fixture.ownerUserId,
			afterDeadline,
			"UTC",
		);
		expect((await carriedRows(2027)).every((row) => row.expiredAt === null)).toBe(true);
		const receiving = await balancesOf(2027, afterDeadline);
		expect(receiving.balances.get(worker.employeeId)?.carryoverDays).toBe(3);
		expect(receiving.balances.get(worker.employeeId)?.earningYears).toMatchObject([
			{
				earningYear: 2026,
				portion: "statutory",
				protection: "german_protection",
				remainingDays: 3,
				expired: false,
				expiryDate: null,
			},
		]);
	});

	it("carries the days in the German statutory portion under separate terms for extra days", async () => {
		await vacationPolicy("german", { separateTerms: true, maxCarryoverDays: "0" });
		await recordStatus("2024-05-01");

		const own = (await balancesOf()).yearLeave.get(worker.employeeId)?.leave ?? [];
		expect(own.map(({ portion, protection, capacity }) => [portion, protection, capacity])).toEqual(
			[
				["statutory", "german_protection", 25],
				["extra", "separate_terms", 10],
			],
		);

		const committed = await commitAnnualVacationCarryover(
			fixture.organizationId,
			2026,
			fixture.ownerUserId,
			"UTC",
		);
		expect(committed.errors).toEqual([]);
		const statutoryRow = (await carriedRows(2027)).find((row) => row.portion === "statutory");
		expect(Number(statutoryRow?.days)).toBe(25);
		expect(statutoryRow?.expiredAt).toBeNull();

		const afterDeadline = new Date("2027-06-01T00:00:00.000Z");
		await expireCommittedVacationCarryover(
			fixture.organizationId,
			fixture.ownerUserId,
			afterDeadline,
			"UTC",
		);
		const statutory = (await balancesOf(2027, afterDeadline)).balances
			.get(worker.employeeId)
			?.earningYears?.find((row) => row.portion === "statutory");
		expect(statutory).toMatchObject({
			protection: "german_protection",
			remainingDays: 25,
			expired: false,
		});
	});

	it("adds to a minor's youth minimum in the statutory portion under separate terms", async () => {
		// 15 on 1 January 2026: 30 Werktage are 25 days on a five-day week (#2135), plus 5 § 208 days.
		await vacationPolicy("german", { separateTerms: true });
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("2010-06-01T00:00:00.000Z"),
			worker.employeeId,
		]);
		await recordStatus("2024-05-01");

		const result = await balancesOf();
		expect(result.additionalLeave.get(worker.employeeId)?.balance).toMatchObject({
			allowanceDays: 30,
			totalDays: 35,
		});
		const own = result.yearLeave.get(worker.employeeId)?.leave ?? [];
		expect(own.map(({ portion, protection, capacity }) => [portion, protection, capacity])).toEqual(
			[
				["statutory", "german_protection", 30],
				["extra", "separate_terms", 5],
			],
		);
	});

	it("lets a request draw on the days and refuses one beyond the combined balance", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		const check = (endDate: string) =>
			findYearsExceedingBalance(fixture.db, {
				organizationId: fixture.organizationId,
				employeeId: worker.employeeId,
				absence: {
					startDate: "2026-03-02",
					startPeriod: "full_day",
					endDate,
					endPeriod: "full_day",
				},
				isWorkingDay: mondayToFriday,
				currentDate: new Date("2026-02-01T00:00:00.000Z"),
			});

		// 2 March to 15 April: 33 working days, beyond the 30-day allowance but within 35.
		expect(await check("2026-04-15")).toEqual([]);
		// Through 20 April: 36 working days.
		expect((await check("2026-04-20")).map((impact) => impact.year)).toEqual([2026]);
	});

	it("shows the § 208 line to the employee and an admin; a manager sees only totals", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		const manager = await seedManager();

		harness.userId = manager.userId;
		const managed = await getEmployeeVacationBalance(worker.employeeId);
		if (!managed.success) throw new Error(managed.error);
		expect(managed.data.balance).toMatchObject({ allowanceDays: 35, totalDays: 35 });
		expect(JSON.stringify(managed.data)).not.toContain("additionalLeave");

		harness.userId = fixture.ownerUserId;
		const admin = await getEmployeeVacationBalance(worker.employeeId);
		if (!admin.success) throw new Error(admin.error);
		expect(admin.data.balance).toMatchObject({
			allowanceDays: 30,
			totalDays: 35,
			additionalLeave: { days: 5, rule: "status_all_year" },
		});

		// The employee's own Absences page balance.
		expect(await getVacationBalance(worker.employeeId, 2026)).toMatchObject({
			allowanceDays: 30,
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

	it("gives a manager's allowance table and team view figures that add up without the days", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		const manager = await seedManager();
		harness.userId = manager.userId;

		const table = await getEmployeesWithAllowances(2026);
		if (!table.success) throw new Error(table.error);
		const row = table.data.find((candidate) => candidate.id === worker.employeeId);
		const serialized = JSON.parse(JSON.stringify(row));
		expect(JSON.stringify(row)).not.toContain("additionalLeave");
		const { vacationBalance: balance, vacationAdjustments: sums } = serialized;
		expect(balance.allowanceDays + (balance.carryoverDays ?? 0) + sums.manual + sums.accrual).toBe(
			balance.totalDays,
		);
		expect(balance.allowance).toMatchObject({ days: 35, fullAllowance: 35 });

		const team = await getManagerAbsenceEmployees({ year: 2026 });
		if (!team.success) throw new Error(team.error);
		const teamRow = JSON.parse(
			JSON.stringify(team.data.rows.find((candidate) => candidate.id === worker.employeeId)),
		);
		expect(JSON.stringify(teamRow)).not.toContain("additionalLeave");
		expect(teamRow).toMatchObject({ vacationAllowance: 35, proratedAllowance: { days: 35 } });
	});

	it("folds the days into a manager's accrual to date on an accrual policy", async () => {
		await vacationPolicy("german", { annualDays: "24", accrualType: "monthly" });
		await recordStatus("2024-05-01");
		await accrueVacationPeriods(fixture.organizationId, { year: 2026, months: [1, 2, 3] });
		const manager = await seedManager();

		harness.userId = manager.userId;
		const managed = await getEmployeeVacationBalance(worker.employeeId);
		const summary = await getEmployeeAdjustmentSummary({
			employeeId: worker.employeeId,
			year: 2026,
		});
		if (!managed.success) throw new Error(managed.error);
		if (!summary.success) throw new Error(summary.error);
		expect(managed.data.balance?.totalDays).toBe(11);
		expect(summary.data).toMatchObject({ manual: 0, accrual: 11 });
		expect(JSON.stringify({ managed, summary })).not.toContain("additionalLeave");

		harness.userId = fixture.ownerUserId;
		const admin = await getEmployeeAdjustmentSummary({ employeeId: worker.employeeId, year: 2026 });
		if (!admin.success) throw new Error(admin.error);
		expect(admin.data).toMatchObject({ manual: 0, accrual: 6 });
	});

	it("projects the days once: folded into the first credit, or on their own when revealed", async () => {
		await vacationPolicy("german", { annualDays: "24", accrualType: "monthly" });
		await recordStatus("2024-05-01");

		const folded = await generateAccrualProjectionResult(
			worker.employeeId,
			2026,
			fixture.organizationId,
		);
		expect(folded.additionalLeave).toBeUndefined();
		expect(folded.projections[0]).toMatchObject({ accrued: 7, cumulativeAccrued: 7 });
		expect(folded.projections[11]).toMatchObject({ cumulativeAccrued: 29, projectedBalance: 29 });

		const revealed = await generateAccrualProjectionResult(
			worker.employeeId,
			2026,
			fixture.organizationId,
			{ revealAdditionalLeave: true },
		);
		expect(revealed.additionalLeave).toEqual({ days: 5, rule: "status_all_year" });
		expect(revealed.projections[0]).toMatchObject({
			accrued: 2,
			cumulativeAccrued: 2,
			projectedBalance: 7,
		});
		expect(revealed.projections[11]).toMatchObject({ cumulativeAccrued: 24, projectedBalance: 29 });
	});
});
