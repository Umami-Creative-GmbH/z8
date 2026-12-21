/**
 * #2140 (spec #2062): the days of additional leave for severe disability (§ 208 SGB IX) that HR
 * states an employee's custom allowance or manual adjustments of a leave year already include,
 * against PostgreSQL. Only HR's stated amount counts: it is subtracted from the derived
 * additional leave, never below 0, and it is the severe disability record's data, under the same
 * permission, audit and personal data export.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type {
	LifecycleDatabaseFixture,
	SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
	/** The app clock, pinned to mid-2026 for every test: the actions read the current year. */
	now: null as import("@/lib/datetime/temporal-core").Instant | null,
}));

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () => harness.now ?? original.systemClock.nowInstant(),
		}),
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

const { getVacationBalance } = await import("@/app/[locale]/(app)/absences/queries");
const { getEmployeeVacationBalance } =
	await import("@/app/[locale]/(app)/settings/vacation/actions");
const { db } = await import("@/db");
const { generateAccrualProjectionResult } = await import("@/lib/reporting/vacation-reports");
const { employeeVacationAllowance, vacationAllowance, vacationPolicyExpiryClassification } =
	await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { absencesCollector } = await import("@/lib/personal-data-export/collectors/absences");
const { loadVacationBalances } = await import("../vacation-balance-store");
const {
	readSevereDisabilityStatus,
	recordSevereDisabilityPeriod,
	setSevereDisabilityAlreadyGrantedDays,
	severeDisabilityAlreadyGrantedDaysInLeaveYear,
} = await import("./severe-disability");
const { SevereDisabilityRefusal } = await import("./types");

describe("days of additional leave already granted (#2140)", () => {
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	afterEach(async () => {
		harness.userId = null;
		harness.organizationId = null;
		harness.now = null;
		// `adjusted_by` does not cascade, so the organization cleanup needs the rows gone first.
		await fixture.pool.query(`delete from vacation_adjustment where employee_id = $1`, [
			worker.employeeId,
		]);
	});
	beforeEach(async () => {
		harness.now = parseInstant("2026-07-01T10:00:00Z");
		organizationId = await fixture.createOrganization();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01' where organization_id=$1",
			[organizationId],
		);
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({
			organizationId,
			startDate: new Date("2020-01-01T00:00:00.000Z"),
		});
		await germanPolicy();
		await recordSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: worker.employeeId,
				validFrom: "2024-05-01",
				validUntil: null,
			},
			{ database: db },
		);
		// The basis for a statement in 2026: a custom allowance, here equal to the policy's.
		await customAllowance(2026, "30");
	});

	async function customAllowance(year: number, days: string) {
		await fixture.db
			.insert(employeeVacationAllowance)
			.values({ employeeId: worker.employeeId, year, customAnnualDays: days });
	}

	async function adjustment(year: number, kind: "manual" | "accrual") {
		await fixture.pool.query(
			`insert into vacation_adjustment (employee_id, year, days, reason, kind, accrual_month, adjusted_by)
			 values ($1, $2, 0.5, 'test', $3, $4, $5)`,
			[
				worker.employeeId,
				year,
				kind,
				kind === "accrual" ? 1 : null,
				kind === "manual" ? admin.employeeId : null,
			],
		);
	}

	/** A German-designated 30-day company default policy from 2025. */
	async function germanPolicy() {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId,
				name: `Vacation ${randomUUID()}`,
				startDate: "2025-01-01",
				isCompanyDefault: true,
				defaultAnnualDays: "30",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: admin.userId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId,
			policyId: created.id,
			expiryRules: "german",
			classifiedBy: admin.userId,
		});
	}

	function setDays(
		actor: SeededEmployee,
		leaveYear: number,
		days: number,
		target: SeededEmployee = worker,
	) {
		return setSevereDisabilityAlreadyGrantedDays(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				leaveYear,
				days,
			},
			{ database: db },
		);
	}

	async function balanceOf(year = 2026) {
		const result = await loadVacationBalances(fixture.db, {
			organizationId,
			employeeIds: [worker.employeeId],
			year,
			timezone: "UTC",
		});
		return {
			totalDays: result.balances.get(worker.employeeId)?.totalDays,
			additionalLeave: result.additionalLeave.get(worker.employeeId)?.days,
		};
	}

	describe("in the balance", () => {
		it("reduces the derived additional leave by the days HR states", async () => {
			expect(await balanceOf()).toEqual({ totalDays: 35, additionalLeave: 5 });

			await setDays(admin, 2026, 3);

			expect(await balanceOf()).toEqual({ totalDays: 32, additionalLeave: 2 });
		});

		it("never drops the additional leave below 0, keeping a zero-day component for display", async () => {
			await setDays(admin, 2026, 7.5);

			expect(await balanceOf()).toEqual({ totalDays: 30, additionalLeave: 0 });
			const result = await loadVacationBalances(fixture.db, {
				organizationId,
				employeeIds: [worker.employeeId],
				year: 2026,
				timezone: "UTC",
			});
			expect(result.additionalLeave.get(worker.employeeId)).toMatchObject({
				days: 0,
				alreadyGrantedDays: 7.5,
				rule: "status_all_year",
			});
		});

		it("applies only to the leave year HR stated it for", async () => {
			await customAllowance(2027, "30");
			await setDays(admin, 2027, 5);

			expect(await balanceOf(2026)).toEqual({ totalDays: 35, additionalLeave: 5 });
			expect((await balanceOf(2027)).additionalLeave).toBe(0);
		});

		it("grants the full additional leave without an entry, even beside a custom allowance 5 days higher", async () => {
			await fixture.pool.query(
				`update employee_vacation_allowance set custom_annual_days = 35
				 where employee_id = $1 and year = 2026`,
				[worker.employeeId],
			);

			expect(await balanceOf()).toEqual({ totalDays: 40, additionalLeave: 5 });
		});

		it("gives the server-side reader the stated days of a leave year, 0 without one (#2141 seam)", async () => {
			await setDays(admin, 2026, 2.5);

			const read = (year: number) =>
				severeDisabilityAlreadyGrantedDaysInLeaveYear(
					{
						organizationId,
						employeeId: worker.employeeId,
						year,
					},
					{ database: db },
				);
			expect(await read(2026)).toBe(2.5);
			expect(await read(2025)).toBe(0);
			// Organization-scoped.
			const otherOrganizationId = await fixture.createOrganization();
			expect(
				await severeDisabilityAlreadyGrantedDaysInLeaveYear(
					{
						organizationId: otherOrganizationId,
						employeeId: worker.employeeId,
						year: 2026,
					},
					{ database: db },
				),
			).toBe(0);
		});
	});

	describe("visibility of the stated days in balance responses", () => {
		it("gives the employee the net line and that part is included, never the amount", async () => {
			await setDays(admin, 2026, 3);

			const own = await getVacationBalance(worker.employeeId, 2026);

			expect(own?.additionalLeave).toEqual({
				days: 2,
				rule: "status_all_year",
				partlyAlreadyGranted: true,
			});
			expect(JSON.stringify(own)).not.toContain("alreadyGrantedDays");
		});

		it("keeps the employee's fully offset line at 0 days", async () => {
			await setDays(admin, 2026, 5);

			expect((await getVacationBalance(worker.employeeId, 2026))?.additionalLeave).toEqual({
				days: 0,
				rule: "status_all_year",
				partlyAlreadyGranted: true,
			});
		});

		it("forwards the amount in the accrual projection to a permission holder only", async () => {
			await setDays(admin, 2026, 5);
			const project = (seesAlreadyGrantedAmount: boolean) =>
				generateAccrualProjectionResult(worker.employeeId, 2026, organizationId, {
					seesComponents: true,
					seesAlreadyGrantedAmount,
				});

			expect((await project(true)).additionalLeave).toEqual({
				days: 0,
				rule: "status_all_year",
				alreadyGrantedDays: 5,
			});
			const own = await project(false);
			expect(own.additionalLeave).toEqual({
				days: 0,
				rule: "status_all_year",
				partlyAlreadyGranted: true,
			});
			expect(JSON.stringify(own)).not.toContain("alreadyGrantedDays");
		});

		it("gives a permission holder the amount", async () => {
			await setDays(admin, 2026, 3);
			harness.userId = admin.userId;
			harness.organizationId = organizationId;

			const held = await getEmployeeVacationBalance(worker.employeeId);
			if (!held.success) throw new Error(held.error);

			expect(held.data.balance).toMatchObject({
				additionalLeave: { days: 2, rule: "status_all_year", alreadyGrantedDays: 3 },
			});
		});
	});

	describe("basis", () => {
		it("checks the basis before treating an unchanged amount as saved", async () => {
			await setDays(admin, 2026, 3);
			await fixture.pool.query(`delete from employee_vacation_allowance where employee_id = $1`, [
				worker.employeeId,
			]);

			await expect(setDays(admin, 2026, 3)).rejects.toMatchObject({ code: "no_basis" });
		});

		it("refuses a sub-hundredth amount instead of rounding it to 0 and clearing the statement", async () => {
			await setDays(admin, 2026, 3);

			await expect(setDays(admin, 2026, 0.000000001)).rejects.toMatchObject({
				code: "invalid_days",
			});

			expect((await read(admin))?.alreadyGranted.map((entry) => entry.days)).toEqual([3]);
		});

		it("refuses a positive amount for a year without a status period", async () => {
			await customAllowance(2023, "30");

			await expect(setDays(admin, 2023, 2)).rejects.toMatchObject({ code: "no_basis" });
		});

		it("refuses a positive amount for a year without a custom allowance or manual adjustment", async () => {
			await expect(setDays(admin, 2027, 2)).rejects.toMatchObject({ code: "no_basis" });
			// An accrual share is no basis either: the app wrote it, not HR.
			await adjustment(2027, "accrual");
			await expect(setDays(admin, 2027, 2)).rejects.toMatchObject({ code: "no_basis" });
		});

		it("accepts a manual adjustment of the year as the basis", async () => {
			await adjustment(2027, "manual");

			await setDays(admin, 2027, 2);

			expect((await read(admin))?.alreadyGranted.map((entry) => entry.leaveYear)).toEqual([2027]);
		});

		it("always lets HR clear a stale statement with 0", async () => {
			await setDays(admin, 2026, 3);
			await fixture.pool.query(`delete from employee_vacation_allowance where employee_id = $1`, [
				worker.employeeId,
			]);

			await setDays(admin, 2026, 0);

			expect((await read(admin))?.alreadyGranted).toEqual([]);
		});
	});

	/** A line manager of `worker`: employee role manager, without the permission. */
	async function seedManager(): Promise<SeededEmployee> {
		const manager = await fixture.seedEmployee({ organizationId });
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		await fixture.pool.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[worker.employeeId, manager.employeeId, admin.userId],
		);
		return manager;
	}

	/** Grants `holder` the permission through an active custom role. */
	async function grantPermission(holder: SeededEmployee) {
		const roleId = randomUUID();
		await fixture.pool.query(
			`insert into custom_role (id, organization_id, name, created_by, updated_at)
			 values ($1, $2, $3, $4, now())`,
			[roleId, organizationId, `HR ${roleId}`, admin.userId],
		);
		await fixture.pool.query(
			`insert into custom_role_permission (custom_role_id, action, subject)
			 values ($1, 'manage', 'SevereDisabilityStatus')`,
			[roleId],
		);
		await fixture.pool.query(
			`insert into employee_custom_role (employee_id, custom_role_id, assigned_by)
			 values ($1, $2, $3)`,
			[holder.employeeId, roleId, admin.userId],
		);
	}

	function read(actor: SeededEmployee) {
		return readSevereDisabilityStatus(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: worker.employeeId,
			},
			{ database: db },
		);
	}

	async function grantedAudit() {
		const { rows } = await fixture.pool.query<{
			entity_type: string;
			employee_id: string | null;
			performed_by: string;
			metadata: string | null;
		}>(
			`select entity_type, employee_id, performed_by, metadata from audit_log
			 where organization_id = $1 and action = 'severe_disability_already_granted.set'
			 order by timestamp`,
			[organizationId],
		);
		return rows.map((row) => ({ ...row, metadata: JSON.parse(String(row.metadata)) }));
	}

	describe("access and audit", () => {
		it("lets a holder through a custom role state and read the days, with who changed them", async () => {
			const hr = await fixture.seedEmployee({ organizationId });
			await grantPermission(hr);
			await fixture.pool.query(`update "user" set name = 'Hanna HR' where id = $1`, [hr.userId]);

			await setDays(hr, 2026, 2.5);

			const view = await read(hr);
			expect(view?.alreadyGranted).toEqual([
				{ leaveYear: 2026, days: 2.5, updatedAt: expect.any(String), updatedByName: "Hanna HR" },
			]);
			expect(view?.alreadyGrantedHistory).toEqual([
				expect.objectContaining({
					leaveYear: 2026,
					days: 2.5,
					previousDays: 0,
					performedByName: "Hanna HR",
				}),
			]);
		});

		it("audits each change with the leave year and days only, as the record's entry", async () => {
			await setDays(admin, 2026, 3);
			await setDays(admin, 2026, 3);
			await setDays(admin, 2026, 0);

			expect(await grantedAudit()).toEqual([
				{
					entity_type: "severe_disability_period",
					employee_id: worker.employeeId,
					performed_by: admin.userId,
					metadata: { leaveYear: 2026, days: 3, previousDays: 0, sequence: expect.any(Number) },
				},
				{
					entity_type: "severe_disability_period",
					employee_id: worker.employeeId,
					performed_by: admin.userId,
					metadata: { leaveYear: 2026, days: 0, previousDays: 3, sequence: expect.any(Number) },
				},
			]);
			expect((await read(admin))?.alreadyGranted).toEqual([]);
		});

		it("refuses a manager's write, records nothing and hides the days from them", async () => {
			const manager = await seedManager();
			await setDays(admin, 2026, 1);

			await expect(setDays(manager, 2026, 5)).rejects.toMatchObject({ code: "not_allowed" });
			expect(await read(manager)).toBeNull();
			expect(await grantedAudit()).toHaveLength(1);
			expect(await balanceOf()).toEqual({ totalDays: 34, additionalLeave: 4 });
		});

		it("refuses the employee themselves", async () => {
			await expect(setDays(worker, 2026, 5)).rejects.toMatchObject({ code: "not_allowed" });
			expect(await read(worker)).toBeNull();
		});

		it.each([-1, 1000, 1.234, Number.NaN])("refuses %s days", async (days) => {
			await expect(setDays(admin, 2026, days)).rejects.toBeInstanceOf(SevereDisabilityRefusal);
			await expect(setDays(admin, 2026, days)).rejects.toMatchObject({ code: "invalid_days" });
		});

		it("never writes another organization's employee", async () => {
			const otherOrganizationId = await fixture.createOrganization();
			const stranger = await fixture.seedEmployee({ organizationId: otherOrganizationId });

			await expect(setDays(admin, 2026, 2, stranger)).rejects.toMatchObject({
				code: "not_found",
			});
		});
	});

	describe("personal data export", () => {
		it("includes the stated days with the status record in both export kinds", async () => {
			await setDays(admin, 2026, 2.5);
			await fixture.pool.query(`update "user" set name = 'Hanna HR' where id = $1`, [admin.userId]);

			for (const kind of ["employee", "admin"] as const) {
				const collected = await absencesCollector.collect(db, {
					organizationId,
					employeeId: worker.employeeId,
					userId: worker.userId,
					kind,
				});
				const part = collected.parts.find(
					(candidate) => candidate.key === "severe_disability_already_granted",
				);
				if (part?.kind !== "table") throw new Error("no already granted table part");
				expect(
					part.rows.map(({ created_at: _c, updated_at: _u, ...row }) => row),
					kind,
				).toEqual([
					{
						leave_year: 2026,
						days: "2.50",
						created_by: "Hanna HR",
						updated_by: "Hanna HR",
					},
				]);
				expect(
					collected.parts.some((candidate) => candidate.key === "severe_disability_periods"),
				).toBe(true);
			}
		});
	});
});
