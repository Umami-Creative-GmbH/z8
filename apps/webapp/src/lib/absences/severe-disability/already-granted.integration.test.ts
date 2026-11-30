/**
 * #2140 (spec #2062): the days of additional leave for severe disability (§ 208 SGB IX) that HR
 * states an employee's custom allowance or manual adjustments of a leave year already include,
 * against PostgreSQL. Only HR's stated amount counts: it is subtracted from the derived
 * additional leave, never below 0, and it is the severe disability record's data, under the same
 * permission, audit and personal data export.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/absences/severe-disability
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	LifecycleDatabaseFixture,
	SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const { db } = await import("@/db");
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
	beforeEach(async () => {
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
		await recordSevereDisabilityPeriod({
			organizationId,
			actorUserId: admin.userId,
			employeeId: worker.employeeId,
			validFrom: "2024-05-01",
			validUntil: null,
		});
	});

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
		return setSevereDisabilityAlreadyGrantedDays({
			organizationId,
			actorUserId: actor.userId,
			employeeId: target.employeeId,
			leaveYear,
			days,
		});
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

		it("never drops the additional leave below 0", async () => {
			await setDays(admin, 2026, 7.5);

			expect(await balanceOf()).toEqual({ totalDays: 30, additionalLeave: undefined });
		});

		it("applies only to the leave year HR stated it for", async () => {
			await setDays(admin, 2027, 5);

			expect(await balanceOf(2026)).toEqual({ totalDays: 35, additionalLeave: 5 });
			expect((await balanceOf(2027)).additionalLeave).toBeUndefined();
		});

		it("grants the full additional leave without an entry, even beside a custom allowance 5 days higher", async () => {
			await fixture.db.insert(employeeVacationAllowance).values({
				employeeId: worker.employeeId,
				year: 2026,
				customAnnualDays: "35",
			});

			expect(await balanceOf()).toEqual({ totalDays: 40, additionalLeave: 5 });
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
		return readSevereDisabilityStatus({
			organizationId,
			actorUserId: actor.userId,
			employeeId: worker.employeeId,
		});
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
					metadata: { leaveYear: 2026, days: 3, previousDays: 0 },
				},
				{
					entity_type: "severe_disability_period",
					employee_id: worker.employeeId,
					performed_by: admin.userId,
					metadata: { leaveYear: 2026, days: 0, previousDays: 3 },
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
