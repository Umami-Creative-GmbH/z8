import type { Pool, PoolClient } from "pg";

export type HeldEmployeeLock = {
	/** The connection holding the lock, to write as the holder. */
	client: PoolClient;
	/**
	 * Resolves once `count` sessions of this database wait on a lock (a later waiter queues
	 * behind the first, not behind the holder). Throws when a writer finishes first or the
	 * waiters never appear: the writers did not serialise on the held lock.
	 */
	waitForWaiters(count: number, writers: Promise<unknown>[]): Promise<void>;
	/** Commits and returns the connection. */
	release(): Promise<void>;
	/** For `afterEach`: rolls back when the test never released the lock. */
	abandon(): Promise<void>;
};

/** Holds the employee row lock, as every allowance writer takes it, on its own connection. */
export async function holdEmployeeLock(pool: Pool, employeeId: string): Promise<HeldEmployeeLock> {
	const client = await pool.connect();
	let open = true;
	async function end(statement: "commit" | "rollback") {
		if (!open) return;
		open = false;
		try {
			await client.query(statement);
		} finally {
			client.release();
		}
	}
	await client.query("begin");
	await client.query("select id from employee where id = $1 for update", [employeeId]);
	return {
		client,
		async waitForWaiters(count, writers) {
			let settled = false;
			void Promise.allSettled(writers).then(() => {
				settled = true;
			});
			for (let attempt = 0; attempt < 200 && !settled; attempt++) {
				const waiting = await pool.query<{ count: number }>(
					`select count(*)::int as count from pg_stat_activity
					 where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
				);
				if (waiting.rows[0].count >= count) return;
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			throw new Error(`expected ${count} writer(s) to wait on the held employee lock`);
		},
		release: () => end("commit"),
		abandon: () => end("rollback").catch(() => undefined),
	};
}
