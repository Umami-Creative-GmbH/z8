/**
 * #2137: the shared balance store reads a custom allowance floored at the statutory floor (the
 * youth minimum, or the policy's statutory minimum) without rewriting it, and marks a missing
 * birthday as "not assessed" only for HR: the settings/vacation pages and an admin's Team
 * Absences. The employee's own balance and a manager's rows never carry it. Against PostgreSQL
 * under a German-designated policy behind the rollout gate; only the session is replaced.
 *
 * Local contract: bun run --filter webapp test:integration
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDatabaseFixture } from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000 });

const PINNED_NOW = "2026-07-01T10:00:00Z";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
	/** Makes the next balance read fail, as a floor lookup after the write might. */
	failNextBalanceRead: false,
	/**
	 * The app clock, pinned to mid-2026 (after the 2026 rollout): already at collection, where
	 * `year` is read, and again before each test; `afterEach` restores the real clock.
	 */
	now: "2026-07-01T10:00:00Z" as string | null,
}));

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () =>
				harness.now ? original.parseInstant(harness.now) : original.systemClock.nowInstant(),
		}),
	};
});

vi.mock("@/lib/absences/vacation-balance-store", async (original) => {
	const actual = await original<typeof import("@/lib/absences/vacation-balance-store")>();
	return {
		...actual,
		loadVacationBalances: (...args: Parameters<typeof actual.loadVacationBalances>) => {
			if (!harness.failNextBalanceRead) return actual.loadVacationBalances(...args);
			harness.failNextBalanceRead = false;
			return Promise.reject(new Error("balance read failed"));
		},
	};
});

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
const { getEmployeesWithAllowances, getEmployeeVacationBalance } =
	await import("@/app/[locale]/(app)/settings/vacation/actions");
const { saveEmployeeAllowanceAction } =
	await import("@/app/[locale]/(app)/settings/vacation/employee-allowance-actions");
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
		harness.now = PINNED_NOW;
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01', calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
		harness.userId = fixture.ownerUserId;
		harness.organizationId = fixture.organizationId;
	});
	afterEach(async () => {
		// Restore the clock first: a failing cleanup must not leave it pinned.
		harness.now = null;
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

	describe("saving a custom allowance", () => {
		/** A 15-year-old on 1 January of the current year, under a German policy: floor 25. */
		async function minorWithManager() {
			const employee = await employeeUnder(
				await germanPolicy(`${year}-01-01`),
				new Date(`${year - 15}-06-01T00:00:00.000Z`),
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
			return { employeeId: employee.employeeId, managerUserId: manager.userId };
		}
		const save = (employeeId: string, annualDays: string) =>
			saveEmployeeAllowanceAction({ employeeId, year, customAllowance: { annualDays } });

		it("tells a line manager only that the saved allowance is below the floor, never the floor", async () => {
			const { employeeId, managerUserId } = await minorWithManager();
			harness.userId = managerUserId;

			const result = await save(employeeId, "18");
			if (!result.success) throw new Error(result.error);
			// Exactly the one bit: no floor, basis, raised allowance or stored row.
			expect(result.data).toEqual({ belowStatutoryMinimum: true });

			const above = await save(employeeId, "26");
			expect(above.success && above.data).toEqual({ belowStatutoryMinimum: false });
		});

		it("tells an admin the same, and the save is stored", async () => {
			const { employeeId } = await minorWithManager();

			const result = await save(employeeId, "18");
			if (!result.success) throw new Error(result.error);
			expect(result.data).toEqual({ belowStatutoryMinimum: true });
			expect(await storedCustomDays(employeeId)).toBe(18);
		});

		it("audits every save with the written amounts, never the floor", async () => {
			const { employeeId, managerUserId } = await minorWithManager();
			harness.userId = managerUserId;

			await save(employeeId, "18");
			await save(employeeId, "19");

			const entries = (
				await fixture.pool.query(
					"select performed_by, organization_id, employee_id, changes, metadata from audit_log where action=$1 and entity_id=$2 order by timestamp",
					["vacation.allowance_updated", employeeId],
				)
			).rows;
			expect(entries).toHaveLength(2);
			expect(entries[0]).toMatchObject({
				performed_by: managerUserId,
				organization_id: fixture.organizationId,
				employee_id: employeeId,
			});
			const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
			expect(parse(entries[0].changes)).toMatchObject({ customAnnualDays: "18" });
			expect(parse(entries[1].changes)).toMatchObject({ customAnnualDays: "19" });
			expect(parse(entries[0].metadata)).toMatchObject({ year });
			const recorded = JSON.stringify(entries.map((entry) => [entry.changes, entry.metadata]));
			expect(recorded).not.toMatch(/floor|basis|youth|belowStatutoryMinimum|birthday|"25"|:25\b/i);
		});

		it("reports a saved allowance as successful when the floor lookup after the write fails", async () => {
			const { employeeId } = await minorWithManager();
			harness.failNextBalanceRead = true;

			const result = await save(employeeId, "18");
			if (!result.success) throw new Error(result.error);
			// Unknown, which the client treats as no warning; the write itself stands.
			expect(result.data).toEqual({ belowStatutoryMinimum: null });
			expect(harness.failNextBalanceRead).toBe(false);
			expect(await storedCustomDays(employeeId)).toBe(18);
		});

		it("rolls the save back and reports failure, without a floor signal, when its audit entry fails", async () => {
			const { employeeId, managerUserId } = await minorWithManager();
			harness.userId = managerUserId;
			const first = await save(employeeId, "18");
			expect(first.success).toBe(true);

			// The audit insert of this organization's allowance saves fails.
			const trigger = `z8_fail_allowance_audit_${crypto.randomUUID().replaceAll("-", "")}`;
			await fixture.pool.query(`
				create function ${trigger}() returns trigger language plpgsql as $$
				begin raise exception 'audit insert failed'; end $$;
				create trigger ${trigger} before insert on audit_log for each row
				when (new.action = 'vacation.allowance_updated' and new.organization_id = '${fixture.organizationId}')
				execute function ${trigger}();
			`);
			try {
				const result = await save(employeeId, "15");
				expect(result.success).toBe(false);
				expect("data" in result).toBe(false);
			} finally {
				await fixture.pool.query(
					`drop trigger ${trigger} on audit_log; drop function ${trigger}();`,
				);
			}
			// The allowance is unchanged, and the one audit entry is the first save's.
			expect(await storedCustomDays(employeeId)).toBe(18);
			const entries = await fixture.pool.query(
				"select count(*)::int as count from audit_log where action=$1 and entity_id=$2",
				["vacation.allowance_updated", employeeId],
			);
			expect(entries.rows[0].count).toBe(1);
		});

		async function storedCustomDays(employeeId: string) {
			const stored = await fixture.pool.query(
				"select custom_annual_days from employee_vacation_allowance where employee_id=$1 and year=$2",
				[employeeId, year],
			);
			return Number(stored.rows[0].custom_annual_days);
		}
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
			// A line manager reads totals only (#2139).
			expect(managerDetail.data.balance?.totalDays).toBe(20);
			expect(noted(managerDetail.data.balance)).toBe(false);
			const managerList = await getEmployeesWithAllowances(year);
			if (!managerList.success) throw new Error(managerList.error);
			const managerListRow = managerList.data.find((entry) => entry.id === employee.employeeId);
			expect(managerListRow).toBeDefined();
			expect(noted(managerListRow?.vacationBalance)).toBe(false);
		});
	});
});
