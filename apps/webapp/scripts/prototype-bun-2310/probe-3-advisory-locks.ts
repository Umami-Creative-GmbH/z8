/**
 * Probe 3 (V6, V7, + PgBouncer session advisory-lock hazard check):
 * - V6: `sql.reserve()` -> `pg_advisory_lock` -> simulate unlock failure -> `reserved.close()`.
 *       Verify: (a) lock is immediately released on PostgreSQL, (b) parent `sql` pool remains open,
 *       (c) repeated evictions exceeding `max` do NOT leak pool slots.
 *       Also tests dedicated `new SQL({ max: 1 })` pattern (`migrate-with-lock.js`).
 * - V7: Pass `ReservedSQL` directly into `drizzle({ client: reserved })` (`seat-delivery.ts` pattern)
 *       and verify `pg_backend_pid()` matches the reserved connection holding the lock.
 * - Bonus Fog verification: Attempt session `pg_advisory_lock` through PgBouncer `POOL_MODE: transaction`.
 */

import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";

const DIRECT_URL = process.env.PROTO_PG_DIRECT_URL!;
const PGBOUNCER_URL = process.env.PROTO_PGBOUNCER_URL!;

type CheckResult = { id: string; pass: boolean; details: Record<string, unknown> };
const results: CheckResult[] = [];

function record(id: string, pass: boolean, details: Record<string, unknown>) {
	results.push({ id, pass, details });
	const tag = pass ? "PASS" : "FAIL";
	console.log(`[${tag}] ${id}: ${JSON.stringify(details)}`);
}

async function runV6() {
	const pool = new SQL({
		url: DIRECT_URL,
		max: 2,
		connectionTimeout: 3,
		connection: { timezone: "UTC" },
	});
	const observer = new SQL({
		url: DIRECT_URL,
		max: 1,
		connection: { timezone: "UTC" },
	});

	try {
		const lockKey = "billing-seat-sync:proto-2310-org-1";

		// 6a. Reserve -> acquire session advisory lock -> verify observer cannot acquire
		const reserved = await pool.reserve();
		const [{ pid: reservedPid }] = await reserved.unsafe("SELECT pg_backend_pid() AS pid");
		await reserved.unsafe("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);

		const [{ acquired: whileHeld }] = await observer.unsafe(
			"SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
			[lockKey],
		);

		// Simulate unlock failure: do NOT unlock; call reserved.close() instead of reserved.release()
		const hasClose = typeof (reserved as unknown as { close?: unknown }).close === "function";
		let closeError: string | null = null;
		if (hasClose) {
			try {
				await (reserved as unknown as { close: () => Promise<void> }).close();
			} catch (error) {
				closeError = String(error);
			}
		}

		// Wait briefly for TCP teardown to reach PostgreSQL backend
		await Bun.sleep(150);

		// Verify lock is now free!
		const [{ acquired: afterClose }] = await observer.unsafe(
			"SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
			[lockKey],
		);
		if (afterClose) {
			await observer.unsafe("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]);
		}

		// Verify parent pool is STILL OPEN and functional
		let parentPoolAlive = false;
		let parentQueryError: string | null = null;
		try {
			const rows = await pool.unsafe("SELECT pg_backend_pid() AS pid, 1 AS ok");
			parentPoolAlive = rows[0]?.ok === 1;
		} catch (error) {
			parentQueryError = String(error);
		}

		record(
			"V6a:reserved-close-evicts-lock-and-keeps-parent-alive",
			hasClose && closeError === null && whileHeld === false && afterClose === true && parentPoolAlive,
			{
				reservedPid,
				hasClose,
				closeError,
				observerAcquiredWhileHeld: whileHeld,
				observerAcquiredAfterClose: afterClose,
				parentPoolAlive,
				parentQueryError,
			},
		);

		// 6b. Repeated eviction slot-leak test: max=2, do 6 reserve() + close() cycles, then run 8 concurrent queries
		let cyclesCompleted = 0;
		let cycleError: string | null = null;
		const cycleTimeout = new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error("Pool slot leak deadlock (>5s)")), 5000),
		);
		try {
			await Promise.race([
				(async () => {
					for (let i = 0; i < 6; i++) {
						const r = await pool.reserve();
						await r.unsafe("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
							`${lockKey}:cycle:${i}`,
						]);
						await (r as unknown as { close: () => Promise<void> }).close();
						cyclesCompleted++;
					}
					const concurrent = await Promise.all(
						Array.from({ length: 8 }, (_, idx) => pool.unsafe("SELECT $1::int AS n", [idx])),
					);
					if (concurrent.length !== 8) throw new Error("Unexpected concurrent count");
				})(),
				cycleTimeout,
			]);
		} catch (error) {
			cycleError = String(error);
		}

		record("V6b:repeated-reserved-close-no-pool-slot-leak", cyclesCompleted === 6 && cycleError === null, {
			poolMax: 2,
			evictionCyclesAttempted: 6,
			cyclesCompleted,
			cycleError,
		});
	} finally {
		await observer.close();
		await pool.close();
	}

	// 6c. Dedicated `new SQL({ max: 1 })` fallback (`migrate-with-lock.js` pattern)
	{
		const lockClient = new SQL({ url: DIRECT_URL, max: 1, connection: { timezone: "UTC" } });
		const checkClient = new SQL({ url: DIRECT_URL, max: 1, connection: { timezone: "UTC" } });
		const lockId = 74382643;
		try {
			await lockClient.unsafe("SELECT pg_advisory_lock($1)", [lockId]);
			const [{ acquired: blocked }] = await checkClient.unsafe(
				"SELECT pg_try_advisory_lock($1) AS acquired",
				[lockId],
			);
			await lockClient.close();
			await Bun.sleep(100);
			const [{ acquired: freed }] = await checkClient.unsafe(
				"SELECT pg_try_advisory_lock($1) AS acquired",
				[lockId],
			);
			if (freed) {
				await checkClient.unsafe("SELECT pg_advisory_unlock($1)", [lockId]);
			}
			record("V6c:dedicated-max1-lock-client-close", blocked === false && freed === true, {
				lockId,
				blockedWhileHeld: blocked === false,
				freedAfterClose: freed === true,
			});
		} finally {
			await checkClient.close();
		}
	}
}

async function runV7() {
	const pool = new SQL({
		url: DIRECT_URL,
		max: 4,
		connection: { timezone: "UTC" },
	});
	try {
		const reserved = await pool.reserve();
		try {
			const [{ pid: reservedPid }] = await reserved.unsafe("SELECT pg_backend_pid() AS pid");
			await reserved.unsafe("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
				"billing-seat-sync:proto-v7",
			]);

			// Pass ReservedSQL directly to drizzle({ client: reserved }) as in seat-delivery.ts!
			const pinnedDb = drizzle({ client: reserved as unknown as SQL });
			const pidRows = (await pinnedDb.execute(
				sql`SELECT pg_backend_pid() AS pid, (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted) AS lock_count`,
			)) as unknown as Array<{ pid: number; lock_count: string | number }>;

			const drizzlePid = pidRows[0]?.pid;
			const lockCount = Number(pidRows[0]?.lock_count ?? 0);

			// Also test a Drizzle transaction on the pinned reserved connection
			let txPid: number | null = null;
			let txError: string | null = null;
			try {
				txPid = await pinnedDb.transaction(async (tx) => {
					const r = (await tx.execute(sql`SELECT pg_backend_pid() AS pid`)) as unknown as Array<{
						pid: number;
					}>;
					return r[0]?.pid ?? null;
				});
			} catch (error) {
				txError = String(error);
			}

			await reserved.unsafe("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
				"billing-seat-sync:proto-v7",
			]);

			record(
				"V7:drizzle-over-ReservedSQL-pinned-pid",
				drizzlePid === reservedPid && lockCount >= 1 && txPid === reservedPid,
				{
					reservedPid,
					drizzlePid,
					lockCountOnDrizzlePid: lockCount,
					txPid,
					txError,
				},
			);
		} finally {
			reserved.release();
		}
	} finally {
		await pool.close();
	}
}

async function runPgBouncerAdvisoryLockHazardCheck() {
	// Demonstrates pre-existing PgBouncer POOL_MODE: transaction hazard with session pg_advisory_lock
	const pgb = new SQL({
		url: PGBOUNCER_URL,
		max: 4,
		prepare: false,
		connection: { timezone: "UTC" },
	});
	const other = new SQL({
		url: PGBOUNCER_URL,
		max: 4,
		prepare: false,
		connection: { timezone: "UTC" },
	});
	try {
		const lockKey = "billing-seat-sync:pgbouncer-tx-mode-hazard";
		const r = await pgb.reserve();
		try {
			await r.unsafe("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
			const [{ pid: lockPid }] = await r.unsafe("SELECT pg_backend_pid() AS pid");
			// Interleave activity on another client to force PgBouncer server connection reassignment
			await Promise.all(
				Array.from({ length: 10 }, () => other.unsafe("SELECT pg_sleep(0.05), pg_backend_pid()")),
			);
			const [{ pid: afterPid }] = await r.unsafe("SELECT pg_backend_pid() AS pid");
			const [{ unlocked }] = await r.unsafe(
				"SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
				[lockKey],
			);
			record("FOG-CHECK:pgbouncer-tx-mode-session-advisory-lock", true, {
				lockPid,
				afterPid,
				serverBackendSwitched: lockPid !== afterPid,
				unlockReturnedTrue: unlocked,
				note:
					unlocked === false || lockPid !== afterPid
						? "CONFIRMED HAZARD: PgBouncer transaction pooling reassigned server backend between lock and unlock!"
						: "Same backend happened to be reused, but PgBouncer transaction mode gives no pinning guarantee.",
			});
		} finally {
			r.release();
		}
	} finally {
		await other.close();
		await pgb.close();
	}
}

await runV6();
await runV7();
await runPgBouncerAdvisoryLockHazardCheck();

console.log(`PROBE3_SUMMARY_JSON:${JSON.stringify(results)}`);
