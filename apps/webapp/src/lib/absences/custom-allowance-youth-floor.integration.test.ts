/**
 * #2137: the shared balance store reads a custom allowance floored at the statutory floor (the
 * youth minimum, or the policy's statutory minimum) without rewriting it, and marks a missing
 * birthday as "not assessed" only for HR: the settings/vacation pages and an admin's Team
 * Absences. The employee's own balance and a manager's rows never carry it. Against PostgreSQL
 * under a German-designated policy behind the rollout gate; only the session is replaced.
 *
 * Local contract: pnpm --filter webapp test:integration
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000 });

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

const {
	employeeManagers,
	employeeVacationAllowance,
	vacationAllowance,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { calendarYearAt, systemClock } = await import("@/lib/datetime/temporal-core");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { explainVacationAllowance } = await import("./prorated-allowance-explanation");
const { createTestTolgee } = await import("@/test/render-with-translations");
const { getVacationBalance } = await import("@/app/[locale]/(app)/absences/queries");
const { getEmployeesWithAllowances, getEmployeeVacationBalance, getStatutoryFloorPreview } =
	await import("@/app/[locale]/(app)/settings/vacation/actions");
const { getManagerAbsenceEmployees } = await import("@/app/[locale]/(app)/team/absences/actions");

describe("custom allowance statutory floor (#2137)", () => {
	let fixture: LifecycleDatabaseFixture;
	let t: (key: string, fallback: string, params?: Record<string, string | number>) => string;
	const year = calendarYearAt(systemClock.nowInstant(), "UTC");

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
		harness.userId = fixture.ownerUserId;
		harness.organizationId = fixture.organizationId;
	});
	afterEach(async () => {
		await fixture?.close();
	});

	async function germanPolicy(startDate: string) {
		const policyId = await ownTermsPolicy(startDate);
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId,
			expiryRules: "german",
			classifiedBy: fixture.ownerUserId,
		});
		return policyId;
	}

	/** A policy without the German designation. */
	async function ownTermsPolicy(startDate: string, options: { companyDefault?: boolean } = {}) {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${crypto.randomUUID()}`,
				startDate,
				isCompanyDefault: options.companyDefault ?? false,
				defaultAnnualDays: "20",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		return created.id;
	}

	async function employeeUnder(
		policyId: string,
		birthday: Date | null,
		effectiveStartDate: string,
	) {
		const seeded = await fixture.seedEmployee();
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			birthday,
			seeded.employeeId,
		]);
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId,
			assignmentType: "employee",
			employeeId: seeded.employeeId,
			effectiveStartDate,
			createdBy: fixture.ownerUserId,
		});
		return seeded;
	}

	async function balanceOf(employeeId: string, balanceYear: number, hrNotes?: boolean) {
		const { balances } = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: balanceYear,
			timezone: "UTC",
			hrNotes,
		});
		return balances.get(employeeId);
	}

	it("reads a minor's custom allowance at the youth minimum and leaves the stored value", async () => {
		// 15 on 1 January 2027: 30 Werktage on a five-day week = 25 days.
		const { employeeId } = await employeeUnder(
			await germanPolicy("2027-01-01"),
			new Date("2011-06-01T00:00:00.000Z"),
			"2027-01-01",
		);
		await fixture.db
			.insert(employeeVacationAllowance)
			.values({ employeeId, year: 2027, customAnnualDays: "18" });

		const balance = await balanceOf(employeeId, 2027);
		expect(balance).toMatchObject({
			allowanceDays: 25,
			allowance: {
				days: 25,
				customAllowanceDays: 18,
				statutoryFloor: { days: 25, basis: "youth_minimum" },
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

	it("reads an adult's custom allowance at the policy's statutory minimum", async () => {
		const { employeeId } = await employeeUnder(
			await germanPolicy("2027-01-01"),
			new Date("1990-06-01T00:00:00.000Z"),
			"2027-01-01",
		);
		await fixture.db
			.insert(employeeVacationAllowance)
			.values({ employeeId, year: 2027, customAnnualDays: "15" });

		expect(await balanceOf(employeeId, 2027)).toMatchObject({
			allowanceDays: 20,
			allowance: { customAllowanceDays: 15, statutoryFloor: { basis: "policy_minimum" } },
		});
	});

	describe("the save warning's preview of a policy change from today", () => {
		const adult = new Date("1990-06-01T00:00:00.000Z");
		const assignments = async (employeeId: string) =>
			(
				await fixture.pool.query(
					"select policy_id, effective_end_date from vacation_policy_assignment where employee_id=$1 order by effective_start_date",
					[employeeId],
				)
			).rows;

		it("keeps the floor of the German months before the switch, and writes nothing", async () => {
			const { employeeId } = await employeeUnder(
				await germanPolicy(`${year}-01-01`),
				adult,
				`${year}-01-01`,
			);
			const before = await assignments(employeeId);

			const preview = await getStatutoryFloorPreview({
				employeeId,
				year,
				policyId: await ownTermsPolicy(`${year}-01-01`),
			});
			if (!preview.success) throw new Error(preview.error);
			// The German months up to today still owe their share of the 20-day minimum.
			expect(preview.data?.floor).toMatchObject({ basis: "policy_minimum" });
			expect(preview.data?.floor?.days).toBeGreaterThan(0);
			expect(preview.data?.floor?.days).toBeLessThan(20);
			expect(await assignments(employeeId)).toEqual(before);
		});

		it("previews clearing the assignment with the default that then applies", async () => {
			// The company default follows its own terms; an organization assignment is German.
			await ownTermsPolicy(`${year}-01-01`, { companyDefault: true });
			await fixture.db.insert(vacationPolicyAssignment).values({
				organizationId: fixture.organizationId,
				policyId: await germanPolicy(`${year}-01-01`),
				assignmentType: "organization",
				effectiveStartDate: `${year}-01-01`,
				createdBy: fixture.ownerUserId,
			});
			const { employeeId } = await employeeUnder(
				await ownTermsPolicy(`${year}-01-01`),
				adult,
				`${year}-01-01`,
			);

			const preview = await getStatutoryFloorPreview({ employeeId, year, policyId: null });
			if (!preview.success) throw new Error(preview.error);
			// From today the German organization assignment applies, not the company default.
			expect(preview.data?.floor?.basis).toBe("policy_minimum");
			expect(preview.data?.floor?.days).toBeGreaterThan(0);
		});
	});

	describe("a missing birthday", () => {
		it("gives the policy allowance; only an HR read carries the 'not assessed' note", async () => {
			const { employeeId } = await employeeUnder(
				await germanPolicy("2027-01-01"),
				null,
				"2027-01-01",
			);

			const hr = await balanceOf(employeeId, 2027, true);
			expect(hr?.allowanceDays).toBe(20);
			expect(hr?.allowance?.statutoryMinimum).toEqual({
				policyDays: 20,
				youth: null,
				days: 20,
				youthNotAssessed: true,
			});
			const other = await balanceOf(employeeId, 2027);
			expect(other?.allowanceDays).toBe(20);
			expect(other?.allowance?.statutoryMinimum).toEqual({ policyDays: 20, youth: null, days: 20 });
		});

		it("serializes the note to HR, never to the employee or a manager", async () => {
			const employee = await employeeUnder(
				await germanPolicy(`${year}-01-01`),
				null,
				`${year}-01-01`,
			);
			const manager = await fixture.seedEmployee();
			await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
				manager.employeeId,
			]);
			await fixture.db.insert(employeeManagers).values({
				employeeId: employee.employeeId,
				managerId: manager.employeeId,
				isPrimary: true,
				assignedBy: fixture.ownerUserId,
			});
			const noted = (value: unknown) => JSON.stringify(value ?? null).includes("youthNotAssessed");

			// HR: the settings/vacation pages and an admin's Team Absences.
			const detail = await getEmployeeVacationBalance(employee.employeeId);
			if (!detail.success) throw new Error(detail.error);
			expect(noted(detail.data.balance)).toBe(true);
			const list = await getEmployeesWithAllowances(year);
			if (!list.success) throw new Error(list.error);
			expect(noted(list.data.find((row) => row.id === employee.employeeId)?.vacationBalance)).toBe(
				true,
			);
			const adminTeam = await getManagerAbsenceEmployees({ year });
			if (!adminTeam.success) throw new Error(adminTeam.error);
			expect(noted(adminTeam.data.rows.find((row) => row.id === employee.employeeId))).toBe(true);

			// The employee's own balance.
			const own = await getVacationBalance(employee.employeeId, year, "UTC");
			expect(own?.allowanceDays).toBe(20);
			expect(noted(own)).toBe(false);

			// A line manager: Team Absences and the settings/vacation pages of a direct report.
			harness.userId = manager.userId;
			const managerTeam = await getManagerAbsenceEmployees({ year });
			if (!managerTeam.success) throw new Error(managerTeam.error);
			const row = managerTeam.data.rows.find((candidate) => candidate.id === employee.employeeId);
			expect(row).toBeDefined();
			expect(noted(row)).toBe(false);
			const managerDetail = await getEmployeeVacationBalance(employee.employeeId);
			if (!managerDetail.success) throw new Error(managerDetail.error);
			expect(managerDetail.data.balance?.allowanceDays).toBe(20);
			expect(noted(managerDetail.data.balance)).toBe(false);
			const managerList = await getEmployeesWithAllowances(year);
			if (!managerList.success) throw new Error(managerList.error);
			const managerListRow = managerList.data.find((entry) => entry.id === employee.employeeId);
			expect(managerListRow).toBeDefined();
			expect(noted(managerListRow?.vacationBalance)).toBe(false);
		});
	});
});
