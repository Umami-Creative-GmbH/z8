/**
 * #2412: the daily vacation job carries last year over once per organization and catches up in
 * January, on both paths of `calculateAnnualCarryover`. Every organization of the disposable
 * database takes part in a run, so assertions only look at the seeded one.
 */
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	employeeVacationAllowance,
	vacationAllowance,
	vacationCarryoverRun,
	vacationCarryoverTransfer,
} from "@/db/schema";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import {
	holdEmployeeLock,
	type HeldEmployeeLock,
} from "@/lib/employee-lifecycle/testing/employee-lock.test.fixture";
import { runAnnualCarryover } from "./carryover-automation";

vi.mock("temporal-polyfill", async (original) =>
	(await import("@/test/integration-harness")).temporalPolyfill(original),
);

describe("scheduled annual carryover (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let lock: HeldEmployeeLock | undefined;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.db.insert(vacationAllowance).values({
			organizationId: fixture.organizationId,
			name: "Default",
			startDate: "2026-01-01",
			isCompanyDefault: true,
			defaultAnnualDays: "24",
			statutoryMinimumDays: "20",
			accrualType: "annual",
			allowCarryover: true,
			createdBy: fixture.ownerUserId,
		});
	});
	afterEach(async () => {
		vi.useRealTimers();
		await lock?.abandon();
		lock = undefined;
		await fixture?.close();
	});

	async function usePolicyCalculations(enabled: boolean) {
		await fixture.pool.query(
			`update vacation_policy_rollout
			 set baseline_date = DATE '2026-01-01', calculations_enabled = $2 where organization_id = $1`,
			[fixture.organizationId, enabled],
		);
	}

	/** The scheduled run at an instant; the seeded organization's result, if it was due. */
	async function runAt(instant: string) {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(instant) });
		const run = await runAnnualCarryover();
		return run.results.find((result) => result.organizationId === fixture.organizationId);
	}

	const allowance2028 = () =>
		and(
			eq(employeeVacationAllowance.employeeId, fixture.employeeId),
			eq(employeeVacationAllowance.year, 2028),
		);

	async function carryoverInto2028() {
		const rows = await fixture.db.query.employeeVacationAllowance.findMany({
			where: allowance2028(),
		});
		return rows.map((row) => Number(row.customCarryoverDays));
	}

	async function recordedYears() {
		const rows = await fixture.db.query.vacationCarryoverRun.findMany({
			where: eq(vacationCarryoverRun.organizationId, fixture.organizationId),
		});
		return rows.filter((row) => row.completedAt !== null).map((row) => row.fromYear);
	}

	it("keeps a carryover HR changes after January 1 through the next daily runs", async () => {
		await usePolicyCalculations(false);

		expect(await runAt("2028-01-01T00:00:00Z")).toMatchObject({
			carryover: { fromYear: 2027, employeesProcessed: 2 },
		});
		expect(await carryoverInto2028()).toEqual([24]);
		expect(await recordedYears()).toEqual([2027]);

		await fixture.db
			.update(employeeVacationAllowance)
			.set({ customCarryoverDays: "3" })
			.where(allowance2028());
		expect(await runAt("2028-01-02T00:00:00Z")).toBeUndefined();
		expect(await runAt("2028-01-03T00:00:00Z")).toBeUndefined();

		expect(await carryoverInto2028()).toEqual([3]);
	});

	it("commits no transfer for an employee added after the year's carryover", async () => {
		await usePolicyCalculations(true);

		// January 1 was missed: January 2 catches up.
		expect(await runAt("2028-01-02T00:00:00Z")).toMatchObject({
			carryover: { fromYear: 2027, employeesProcessed: 2 },
		});
		const added = await fixture.seedEmployee();
		expect(await runAt("2028-01-03T00:00:00Z")).toBeUndefined();

		const transfers = await fixture.db.query.vacationCarryoverTransfer.findMany({
			where: eq(vacationCarryoverTransfer.organizationId, fixture.organizationId),
		});
		expect(transfers.map((row) => row.employeeId).toSorted()).toEqual(
			[fixture.ownerEmployeeId, fixture.employeeId].toSorted(),
		);
		expect(transfers.map((row) => row.employeeId)).not.toContain(added.employeeId);
	});

	it.each([true, false])(
		"applies the carryover once in two overlapping runs (policy calculations: %s)",
		async (enabled) => {
			await usePolicyCalculations(enabled);

			const runs = await Promise.all([
				runAt("2028-01-01T00:00:00Z"),
				runAt("2028-01-01T00:00:00Z"),
			]);

			expect(runs.map((run) => run?.error)).toEqual([undefined, undefined]);
			expect(await carryoverInto2028()).toEqual([24]);
			expect(await recordedYears()).toEqual([2027]);
		},
	);

	it("retries on the next day after the whole organization failed", async () => {
		await usePolicyCalculations(false);
		// Without a policy in 2027 the path without policy calculations fails as a whole.
		await fixture.db
			.update(vacationAllowance)
			.set({ startDate: "2028-01-01" })
			.where(eq(vacationAllowance.organizationId, fixture.organizationId));
		expect(await runAt("2028-01-01T00:00:00Z")).toMatchObject({
			error: "No vacation policy found for year 2027",
		});
		expect(await recordedYears()).toEqual([]);

		await fixture.db
			.update(vacationAllowance)
			.set({ startDate: "2026-01-01" })
			.where(eq(vacationAllowance.organizationId, fixture.organizationId));
		expect(await runAt("2028-01-02T00:00:00Z")).toMatchObject({
			carryover: { employeesProcessed: 2 },
		});
		expect(await recordedYears()).toEqual([2027]);
	});

	it("takes over from a crashed run once its claim lapsed", async () => {
		await usePolicyCalculations(false);
		const claimedAgo = (interval: string) =>
			fixture.pool.query(
				`insert into vacation_carryover_run (organization_id, from_year, started_at)
				 values ($1, 2027, now() - $2::interval)
				 on conflict (organization_id, from_year) do update set started_at = excluded.started_at`,
				[fixture.organizationId, interval],
			);

		await claimedAgo("59 minutes");
		expect(await runAt("2028-01-01T00:00:00Z")).toBeUndefined();
		await claimedAgo("61 minutes");
		expect(await runAt("2028-01-01T00:00:00Z")).toMatchObject({
			carryover: { employeesProcessed: 2 },
		});
		expect(await recordedYears()).toEqual([2027]);
	});

	it.each([true, false])(
		"stops a stuck run once another run took over its claim (policy calculations: %s)",
		async (enabled) => {
			await usePolicyCalculations(enabled);
			lock = await holdEmployeeLock(fixture.pool, fixture.employeeId);
			const stuck = runAt("2028-01-01T00:00:00Z");
			await lock.waitForWaiters(1, [stuck]);
			await fixture.pool.query(
				`update vacation_carryover_run set started_at = now() - interval '61 minutes'
				 where organization_id = $1`,
				[fixture.organizationId],
			);
			const successor = runAt("2028-01-02T00:00:00Z");
			await lock.waitForWaiters(2, [stuck, successor]);
			await lock.release();

			expect(await stuck).toMatchObject({ error: "Another run took over the annual carryover" });
			expect(await successor).toMatchObject({ carryover: { errors: [] } });
			expect(await carryoverInto2028()).toEqual([24]);
			expect(await recordedYears()).toEqual([2027]);
		},
	);

	it("leaves the carryover to a run that is still working, so a later HR change stays", async () => {
		await usePolicyCalculations(false);
		// The first run is stopped at the employee's amount; the second starts meanwhile.
		lock = await holdEmployeeLock(fixture.pool, fixture.employeeId);
		const first = runAt("2028-01-01T00:00:00Z");
		await lock.waitForWaiters(1, [first]);
		const second = runAt("2028-01-01T00:00:00Z");
		await Promise.race([second, lock.waitForWaiters(2, [first])]);
		await lock.release();

		expect(await first).toMatchObject({ carryover: { employeesProcessed: 2 } });
		// It never calculated, so it holds no amount it could write over HR's change.
		expect(await second).toBeUndefined();
		expect(await carryoverInto2028()).toEqual([24]);
		expect(await recordedYears()).toEqual([2027]);
	});
});
