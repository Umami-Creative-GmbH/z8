/**
 * #2199: the legacy allowance writer, reached by the carryover job when policy calculations are
 * disabled, serialises on the organization-scoped employee row, re-reads the canonical row under
 * that lock and writes only the fields it was given.
 */
import type { PoolClient } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { upsertEmployeeVacationAllowance } from "./vacation.queries";

describe("upsertEmployeeVacationAllowance (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let blocker: PoolClient | undefined;
	afterEach(async () => {
		if (blocker) {
			await blocker.query("rollback").catch(() => undefined);
			blocker.release();
			blocker = undefined;
		}
		await fixture?.close();
	});

	async function allowanceRows(employeeId: string) {
		const { rows } = await fixture.pool.query<{
			customAnnualDays: string | null;
			customCarryoverDays: string | null;
		}>(
			`select custom_annual_days::float8::text as "customAnnualDays",
			        custom_carryover_days::float8::text as "customCarryoverDays"
			 from employee_vacation_allowance where employee_id = $1 and year = 2027`,
			[employeeId],
		);
		return rows;
	}

	/** Holds the employee row lock, as every allowance writer takes it, until `release`. */
	async function holdEmployeeLock(employeeId: string) {
		blocker = await fixture.pool.connect();
		const held = blocker;
		await held.query("begin");
		await held.query("select id from employee where id = $1 for update", [employeeId]);
		return {
			client: held,
			/**
			 * Resolves once `count` sessions of this database wait on a lock (a later waiter queues
			 * behind the first, not behind the holder). Throws when a writer finishes first or the
			 * waiters never appear: the writers did not serialise on the held lock.
			 */
			async waitForWaiters(count: number, writers: Promise<unknown>[]) {
				let settled = false;
				void Promise.allSettled(writers).then(() => {
					settled = true;
				});
				for (let attempt = 0; attempt < 200 && !settled; attempt++) {
					const waiting = await fixture.pool.query<{ count: number }>(
						`select count(*)::int as count from pg_stat_activity
						 where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
					);
					if (waiting.rows[0].count >= count) return;
					await new Promise((resolve) => setTimeout(resolve, 25));
				}
				throw new Error(`expected ${count} writer(s) to wait on the held employee lock`);
			},
			async release() {
				await held.query("commit");
			},
		};
	}

	it("leaves one row holding both amounts when carryover races a first annual-days write", async () => {
		fixture = await createLifecycleDatabaseFixture();
		const lock = await holdEmployeeLock(fixture.employeeId);

		const writers = [
			upsertEmployeeVacationAllowance({
				organizationId: fixture.organizationId,
				employeeId: fixture.employeeId,
				year: 2027,
				customCarryoverDays: 4,
			}),
			upsertEmployeeVacationAllowance({
				organizationId: fixture.organizationId,
				employeeId: fixture.employeeId,
				year: 2027,
				customAnnualDays: 28,
			}),
		];
		await lock.waitForWaiters(2, writers);
		await lock.release();
		await Promise.all(writers);

		expect(await allowanceRows(fixture.employeeId)).toEqual([
			{ customAnnualDays: "28", customCarryoverDays: "4" },
		]);
	});

	it("keeps a newer custom annual amount when it updates the carryover days", async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			`insert into employee_vacation_allowance
			 (employee_id, year, custom_annual_days, created_at, updated_at)
			 values ($1, 2027, 25, now(), now())`,
			[fixture.employeeId],
		);
		// An editor holds the employee lock; carryover starts, then the editor raises the annual
		// amount and commits. Only the employee lock holds carryover back until then.
		const lock = await holdEmployeeLock(fixture.employeeId);
		const carryover = upsertEmployeeVacationAllowance({
			organizationId: fixture.organizationId,
			employeeId: fixture.employeeId,
			year: 2027,
			customCarryoverDays: 5,
		});
		await lock.waitForWaiters(1, [carryover]);
		await lock.client.query(
			"update employee_vacation_allowance set custom_annual_days = 30, updated_at = now() where employee_id = $1",
			[fixture.employeeId],
		);
		await lock.release();
		await carryover;

		expect(await allowanceRows(fixture.employeeId)).toEqual([
			{ customAnnualDays: "30", customCarryoverDays: "5" },
		]);
	});

	it("refuses an employee outside the organization and writes nothing", async () => {
		fixture = await createLifecycleDatabaseFixture();
		const otherOrganizationId = await fixture.createOrganization();

		await expect(
			upsertEmployeeVacationAllowance({
				organizationId: otherOrganizationId,
				employeeId: fixture.employeeId,
				year: 2027,
				customCarryoverDays: 4,
			}),
		).rejects.toThrow("Employee not found");

		expect(await allowanceRows(fixture.employeeId)).toEqual([]);
	});

	it("writes to the canonical row when legacy duplicates exist", async () => {
		fixture = await createLifecycleDatabaseFixture();
		// Inserted oldest first: a reader without an order would take the stale row. The two newest
		// tie on updated_at, so the greater id decides.
		const legacy = [
			["00000000-0000-4000-8000-00000000000f", "2027-02-01T00:00:00Z"],
			["00000000-0000-4000-8000-000000000001", "2027-03-01T00:00:00Z"],
			["00000000-0000-4000-8000-000000000002", "2027-03-01T00:00:00Z"],
		] as const;
		for (const [id, updatedAt] of legacy)
			await fixture.pool.query(
				`insert into employee_vacation_allowance
				 (id, employee_id, year, custom_annual_days, created_at, updated_at)
				 values ($1, $2, 2027, 25, $3, $3)`,
				[id, fixture.employeeId, updatedAt],
			);

		await upsertEmployeeVacationAllowance({
			organizationId: fixture.organizationId,
			employeeId: fixture.employeeId,
			year: 2027,
			customCarryoverDays: 4,
		});

		const { rows } = await fixture.pool.query<{
			id: string;
			customCarryoverDays: string | null;
			updatedAt: Date;
		}>(
			`select id, custom_carryover_days::float8::text as "customCarryoverDays",
			        updated_at as "updatedAt"
			 from employee_vacation_allowance where employee_id = $1 order by id`,
			[fixture.employeeId],
		);
		expect(rows).toEqual([
			{
				id: "00000000-0000-4000-8000-000000000001",
				customCarryoverDays: null,
				updatedAt: new Date("2027-03-01T00:00:00Z"),
			},
			{
				id: "00000000-0000-4000-8000-000000000002",
				customCarryoverDays: "4",
				updatedAt: expect.any(Date),
			},
			{
				id: "00000000-0000-4000-8000-00000000000f",
				customCarryoverDays: null,
				updatedAt: new Date("2027-02-01T00:00:00Z"),
			},
		]);
	});

	it("writes nothing when given no amount", async () => {
		fixture = await createLifecycleDatabaseFixture();
		const nothing = {
			organizationId: fixture.organizationId,
			employeeId: fixture.employeeId,
			year: 2027,
			customAnnualDays: null,
		};

		expect(await upsertEmployeeVacationAllowance(nothing)).toBeNull();
		expect(await allowanceRows(fixture.employeeId)).toEqual([]);

		await fixture.pool.query(
			`insert into employee_vacation_allowance
			 (employee_id, year, custom_annual_days, created_at, updated_at)
			 values ($1, 2027, 25, '2027-02-01T00:00:00Z', '2027-02-01T00:00:00Z')`,
			[fixture.employeeId],
		);
		expect(await upsertEmployeeVacationAllowance(nothing)).toMatchObject({
			customAnnualDays: "25",
			updatedAt: new Date("2027-02-01T00:00:00Z"),
		});
		const { rows } = await fixture.pool.query<{ updatedAt: Date }>(
			`select updated_at as "updatedAt" from employee_vacation_allowance where employee_id = $1`,
			[fixture.employeeId],
		);
		expect(rows).toEqual([{ updatedAt: new Date("2027-02-01T00:00:00Z") }]);
	});
});
