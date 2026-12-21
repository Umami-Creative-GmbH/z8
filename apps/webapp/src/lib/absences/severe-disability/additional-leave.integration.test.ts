/**
 * #2139: the additional leave for severe disability (§ 208 SGB IX) in the shared vacation
 * balance, against PostgreSQL. A distinct statutory component derived when read: counted exactly
 * once, never written into accrual adjustments, only under a German-designated policy behind the
 * rollout gate, German-protected through carryover and expiry, and shown only to the employee and
 * holders of the severe disability permission; everyone else gets figures that add up to the
 * totals without it.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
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
	absenceCategory,
	employeeManagers,
	employeeVacationAllowance,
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
const { loadProrationNotice } = await import("../proration-notice-store");
const { previewVacationReconciliation } = await import("../vacation-reconciliation");
const { loadVacationBalances } = await import("../vacation-balance-store");
const { commitAnnualVacationCarryover, expireCommittedVacationCarryover } =
	await import("../vacation-carryover");
const { findYearsExceedingBalance } = await import("../vacation-year-balance-store");
const { recordSevereDisabilityPeriod } = await import("./severe-disability");
const { additionalLeaveVisibility } = await import("./additional-leave-visibility");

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
	/** Assigns the worker `policyId` from `from` on, until the exclusive `until` when given. */
	async function assign(policyId: string, from: string, until?: string) {
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId: worker.employeeId,
			effectiveStartDate: from,
			...(until ? { effectiveEndDate: until } : {}),
			createdBy: fixture.ownerUserId,
		});
	}

	async function recordStatus(
		validFrom: string,
		validUntil: string | null = null,
		employeeId = worker.employeeId,
	) {
		await recordSevereDisabilityPeriod(
			{
				organizationId: fixture.organizationId,
				actorUserId: fixture.ownerUserId,
				employeeId,
				validFrom,
				validUntil,
			},
			{ database: fixture.db },
		);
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

	/** A line manager of `reports` (the worker by default), without the permission. */
	async function seedManager(reports: readonly SeededEmployee[] = [worker]) {
		const manager = await fixture.seedEmployee();
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		for (const report of reports)
			await fixture.db.insert(employeeManagers).values({
				employeeId: report.employeeId,
				managerId: manager.employeeId,
				isPrimary: true,
				assignedBy: fixture.ownerUserId,
			});
		return manager;
	}

	/** Keys of a serialized response that a totals-only viewer must never receive. */
	const COMPONENT_KEYS = [
		"additionalLeave",
		"allowanceDays",
		'"allowance"',
		"fullAllowance",
		"workingWeek",
		"statutoryMinimum",
		"employments",
		"earningYears",
		"proratedAllowance",
	];
	const expectTotalsOnly = (response: unknown) => {
		const serialized = JSON.stringify(response);
		for (const key of COMPONENT_KEYS) expect(serialized).not.toContain(key);
	};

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
		expect(result.additionalLeave.get(worker.employeeId)).toMatchObject({
			days: 5,
			rule: "status_all_year",
		});
		// The store's balance: the allowance stays the policy's; the line goes on only for viewers
		// allowed to see it (`balanceView`).
		const balance = result.balances.get(worker.employeeId);
		expect(balance).toMatchObject({ allowanceDays: 30, totalDays: 35, remainingDays: 35 });
		expect(balance).not.toHaveProperty("additionalLeave");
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
		// The German policy's statutory floor (#2136) raises the 6 days posted to 20, derived on
		// read; the 5 days of additional leave come on top of it, once.
		expect(result.balances.get(worker.employeeId)).toMatchObject({
			allowanceDays: 14,
			totalDays: 25,
		});
		expect(result.adjustments.get(worker.employeeId)).toMatchObject({ manual: 0, accrual: 6 });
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
		const german = await vacationPolicy("german");
		const ownTerms = await vacationPolicy("policy_terms", {
			isCompanyDefault: false,
			maxCarryoverDays: "0",
		});
		await assign(ownTerms, "2026-07-01");
		await recordStatus("2024-05-01");
		const manager = await seedManager();

		const source = await balancesOf();
		expect(source.additionalLeave.get(worker.employeeId)?.days).toBe(3);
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
		).toMatchObject([{ portion: "statutory", days: 3, earningPolicyId: german, expiredAt: null }]);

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

		// 2027 has no additional leave of its own, yet the carried row names German statutory days:
		// a manager gets carryover as one figure only; an admin keeps the earning-year rows.
		harness.userId = manager.userId;
		const table = await getEmployeesWithAllowances(2027);
		if (!table.success) throw new Error(table.error);
		const managedRow = table.data.find((candidate) => candidate.id === worker.employeeId);
		expect(managedRow?.vacationBalance).toMatchObject({ totalsOnly: true, carryoverDays: 3 });
		expectTotalsOnly(managedRow?.vacationBalance);
		harness.userId = fixture.ownerUserId;
		const adminTable = await getEmployeesWithAllowances(2027);
		if (!adminTable.success) throw new Error(adminTable.error);
		expect(
			adminTable.data.find((candidate) => candidate.id === worker.employeeId)?.vacationBalance,
		).toMatchObject({ earningYears: [{ portion: "statutory", protection: "german_protection" }] });
	});

	it("records the German policy whose dates earned the days, not a later designated one", async () => {
		// Status ends in June under German policy A; German policy B holds from July; December follows
		// a non-German policy with a zero cap. The 3 days were earned under A.
		const policyA = await vacationPolicy("german");
		const policyB = await vacationPolicy("german", { isCompanyDefault: false });
		const ownTerms = await vacationPolicy("policy_terms", {
			isCompanyDefault: false,
			maxCarryoverDays: "0",
		});
		await assign(policyB, "2026-07-01", "2026-12-01");
		await assign(ownTerms, "2026-12-01");
		await recordStatus("2024-05-01", "2026-06-30");

		const entitlement = (await balancesOf()).additionalLeave.get(worker.employeeId);
		expect(entitlement).toMatchObject({ days: 3, earningPolicyId: policyA });
		expect(entitlement?.earningPolicyId).not.toBe(policyB);

		const committed = await commitAnnualVacationCarryover(
			fixture.organizationId,
			2026,
			fixture.ownerUserId,
			"UTC",
		);
		expect(committed.errors).toEqual([]);
		expect((await carriedRows(2027)).find((row) => row.portion === "statutory")).toMatchObject({
			earningPolicyId: policyA,
			expiredAt: null,
		});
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
		expect(result.balances.get(worker.employeeId)).toMatchObject({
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
		// A colleague without additional leave: the manager gets the same totals-only shape.
		const colleague = await fixture.seedEmployee({
			startDate: new Date("2020-01-01T00:00:00.000Z"),
		});
		const manager = await seedManager([worker, colleague]);

		harness.userId = manager.userId;
		for (const [employee, totalDays] of [
			[worker, 35],
			[colleague, 30],
		] as const) {
			const managed = await getEmployeeVacationBalance(employee.employeeId);
			if (!managed.success) throw new Error(managed.error);
			expect(managed.data.balance).toEqual({
				totalsOnly: true,
				year: 2026,
				totalDays,
				usedDays: 0,
				pendingDays: 0,
				remainingDays: totalDays,
				overdrawnDays: 0,
			});
			expect(managed.data.policy).toMatchObject({ defaultAnnualDays: null });
			expectTotalsOnly(managed.data);
		}

		harness.userId = fixture.ownerUserId;
		const colleagueForAdmin = await getEmployeeVacationBalance(colleague.employeeId);
		if (!colleagueForAdmin.success) throw new Error(colleagueForAdmin.error);
		expect(colleagueForAdmin.data.balance).toMatchObject({
			allowanceDays: 30,
			allowance: { fullAllowance: 30 },
		});
		const admin = await getEmployeeVacationBalance(worker.employeeId);
		if (!admin.success) throw new Error(admin.error);
		expect(admin.data.balance).toMatchObject({
			allowanceDays: 30,
			totalDays: 35,
			allowance: { fullAllowance: 30, reason: { kind: "none" } },
			additionalLeave: { days: 5, rule: "status_all_year" },
		});
		expect(admin.data.policy).toMatchObject({ defaultAnnualDays: "30.00" });

		// The employee's own Absences page balance.
		expect(await getVacationBalance(worker.employeeId, 2026)).toMatchObject({
			allowanceDays: 30,
			totalDays: 35,
			allowance: { fullAllowance: 30 },
			additionalLeave: { days: 5 },
		});
		const scope = { organizationId: fixture.organizationId, employeeId: worker.employeeId };
		expect(
			(await additionalLeaveVisibility(fixture.db, { ...scope, viewerUserId: worker.userId }))
				.seesComponents,
		).toBe(true);
		expect(
			(await additionalLeaveVisibility(fixture.db, { ...scope, viewerUserId: manager.userId }))
				.seesComponents,
		).toBe(false);
	});

	it("gives a manager's allowance table and team view only totals, for every employee", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		const colleague = await fixture.seedEmployee({
			startDate: new Date("2020-01-01T00:00:00.000Z"),
		});
		await fixture.db.insert(employeeVacationAllowance).values({
			employeeId: colleague.employeeId,
			year: 2026,
			customAnnualDays: "26",
		});
		const manager = await seedManager([worker, colleague]);

		harness.userId = manager.userId;
		const table = await getEmployeesWithAllowances(2026);
		if (!table.success) throw new Error(table.error);
		for (const employee of [worker, colleague]) {
			const row = table.data.find((candidate) => candidate.id === employee.employeeId);
			expect(row).toMatchObject({
				vacationBalance: { totalsOnly: true },
				vacationAdjustments: null,
				vacationPolicy: { defaultAnnualDays: null },
			});
			// No allowance record (custom days, stored carryover) beside the totals.
			expect(row?.vacationAllowances).toEqual([]);
			expectTotalsOnly(row?.vacationBalance);
		}

		const team = await getManagerAbsenceEmployees({ year: 2026 });
		if (!team.success) throw new Error(team.error);
		for (const employee of [worker, colleague]) {
			const teamRow = team.data.rows.find((candidate) => candidate.id === employee.employeeId);
			expect(teamRow).toMatchObject({ vacationAllowance: employee === worker ? 35 : 26 });
			expectTotalsOnly(teamRow);
		}

		harness.userId = fixture.ownerUserId;
		const adminTable = await getEmployeesWithAllowances(2026);
		if (!adminTable.success) throw new Error(adminTable.error);
		expect(adminTable.data.find((candidate) => candidate.id === worker.employeeId)).toMatchObject({
			vacationBalance: {
				allowanceDays: 30,
				allowance: { fullAllowance: 30 },
				additionalLeave: { days: 5 },
			},
			vacationAdjustments: { manual: 0, accrual: 0 },
			vacationPolicy: { defaultAnnualDays: "30.00" },
		});
		const adminTeam = await getManagerAbsenceEmployees({ year: 2026 });
		if (!adminTeam.success) throw new Error(adminTeam.error);
		expect(
			adminTeam.data.rows.find((candidate) => candidate.id === worker.employeeId),
		).toMatchObject({ proratedAllowance: { fullAllowance: 30 } });
	});

	it("gives a manager no accrual to date beside the totals on an accrual policy", async () => {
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
		// The statutory floor (#2136) of 20 plus 5 days of additional leave.
		expect(managed.data.balance).toMatchObject({ totalsOnly: true, totalDays: 25 });
		expect(summary.data).toMatchObject({ manual: 0, accrual: null });
		expectTotalsOnly({ managed, summary });

		harness.userId = fixture.ownerUserId;
		const admin = await getEmployeeAdjustmentSummary({ employeeId: worker.employeeId, year: 2026 });
		if (!admin.success) throw new Error(admin.error);
		expect(admin.data).toMatchObject({ manual: 0, accrual: 6 });
	});

	it("leaves the admin proration notice on the policy's prorated allowance", async () => {
		await vacationPolicy("german");
		const joiner = await fixture.seedEmployee({
			startDate: new Date("2026-10-01T00:00:00.000Z"),
			withPeriod: false,
		});
		await recordStatus("2024-05-01", null, joiner.employeeId);

		const rows = await loadProrationNotice(fixture.db, { organizationId: fixture.organizationId });
		// 30 × 3/12 = 7.5, rounded up to 8; the 1.25 § 208 days are not part of the allowance.
		expect(rows?.find((row) => row.employeeId === joiner.employeeId)).toMatchObject({
			fullAllowance: 30,
			proratedAllowance: 8,
		});
	});

	it("projects an October hire's additional leave from October, as a total for anyone else", async () => {
		await vacationPolicy("german", { annualDays: "24", accrualType: "monthly" });
		const joiner = await fixture.seedEmployee({
			startDate: new Date("2026-10-01T00:00:00.000Z"),
			withPeriod: false,
		});
		// Status all year; employed from 1 October: 3/12 × 5 = 1.25 days.
		await recordStatus("2024-05-01", null, joiner.employeeId);

		// Anyone else: no monthly series whose October step would isolate the days, only year-end.
		const totals = await generateAccrualProjectionResult(
			joiner.employeeId,
			2026,
			fixture.organizationId,
		);
		expect(totals).toEqual({
			configuration: { status: "resolved" },
			projections: [],
			yearEnd: { projectedUsed: 0, projectedBalance: 7.3 },
		});

		const full = await generateAccrualProjectionResult(
			joiner.employeeId,
			2026,
			fixture.organizationId,
			{ seesComponents: true },
		);
		expect(full.additionalLeave).toEqual({ days: 1.25, rule: "status_all_year" });
		expect(full.projections[8]).toMatchObject({ accrued: 0, projectedBalance: 0 });
		expect(full.projections[9]).toMatchObject({
			accrued: 2,
			cumulativeAccrued: 2,
			projectedBalance: 3.3,
		});
		expect(full.projections[11]).toMatchObject({ cumulativeAccrued: 6, projectedBalance: 7.3 });
		expect(full.yearEnd).toEqual({ projectedUsed: 0, projectedBalance: 7.3 });
	});

	it("gives anyone else only the year-end projection on an annual policy too", async () => {
		// The allowance counts from January; the status first qualifies in July (6 months: 3 days).
		await vacationPolicy("german");
		await recordStatus("2026-07-01");

		const totals = await generateAccrualProjectionResult(
			worker.employeeId,
			2026,
			fixture.organizationId,
		);
		expect(totals.projections).toEqual([]);
		expect(totals.yearEnd).toEqual({ projectedUsed: 0, projectedBalance: 33 });
		expectTotalsOnly(totals);

		// Every employee alike: one without additional leave gets the same shape.
		const colleague = await fixture.seedEmployee({
			startDate: new Date("2020-01-01T00:00:00.000Z"),
		});
		const colleagueTotals = await generateAccrualProjectionResult(
			colleague.employeeId,
			2026,
			fixture.organizationId,
		);
		expect(colleagueTotals.projections).toEqual([]);
		expect(colleagueTotals.yearEnd).toEqual({ projectedUsed: 0, projectedBalance: 30 });

		// The employee and permission holders get the series, the July step and its line.
		const full = await generateAccrualProjectionResult(
			worker.employeeId,
			2026,
			fixture.organizationId,
			{ seesComponents: true },
		);
		expect(full.additionalLeave).toEqual({ days: 3, rule: "status_part_year" });
		expect(full.projections.map((row) => row.projectedBalance)).toEqual([
			30, 30, 30, 30, 30, 30, 33, 33, 33, 33, 33, 33,
		]);
	});

	it("shows an admin's reconciliation preview the § 208 line of each calculation", async () => {
		await vacationPolicy("german");
		await recordStatus("2024-05-01");
		const [category] = await fixture.db
			.insert(absenceCategory)
			.values({ organizationId: fixture.organizationId, name: "Vacation", type: "vacation" })
			.returning();
		await fixture.pool.query(
			`insert into organization_tracking_settings (organization_id,tracking_start_date,activated_at) values ($1,'2026-05-21',now())`,
			[fixture.organizationId],
		);

		const preview = await previewVacationReconciliation(
			fixture.db,
			fixture.organizationId,
			fixture.ownerUserId,
			{
				kind: "manual",
				absence: {
					employeeId: worker.employeeId,
					categoryId: category.id,
					startDate: "2026-05-18",
					endDate: "2026-05-20",
					startPeriod: "full_day",
					endPeriod: "full_day",
				},
				decisions: [],
				reason: "Three days located in payroll history",
			},
		);
		expect(preview.balances).toEqual([
			expect.objectContaining({
				employeeId: worker.employeeId,
				year: 2026,
				before: expect.objectContaining({
					totalDays: 35,
					additionalLeave: { days: 5, rule: "status_all_year" },
				}),
				after: expect.objectContaining({
					totalDays: 35,
					usedDays: 3,
					additionalLeave: { days: 5, rule: "status_all_year" },
				}),
			}),
		]);
	});
});
