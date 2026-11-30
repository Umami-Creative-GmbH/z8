import { readFile } from "node:fs/promises";
import type { Pool } from "pg";

/**
 * Idempotent migrations with statements schema push cannot create, in migration order: the German
 * baselines, guard triggers and overlap exclusions (0333), agricultural short-term work (0345), the
 * guard that keeps willingness events append-only (0367), and the maternity working-time and
 * night-work baselines (0368, 0369).
 */
const MIGRATIONS = [
	"0333_statutory_foundation.sql",
	"0345_agricultural_short_term.sql",
	"0367_maternity_willingness_event.sql",
	"0368_maternity_working_time_baselines.sql",
	"0369_maternity_night_work.sql",
];

/**
 * Schema push creates the statutory tables but not what lives only in SQL: the German baseline
 * seed, the guard triggers, `btree_gist` and the overlap exclusion constraints. The migrations are
 * idempotent, so they are re-applied as their source of truth.
 */
export async function installStatutoryFoundation(pool: Pick<Pool, "connect">): Promise<void> {
	const migrations = await Promise.all(
		MIGRATIONS.map((name) => readFile(new URL(`../../drizzle/${name}`, import.meta.url), "utf8")),
	);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SET LOCAL search_path TO public");
		await client.query("SET LOCAL lock_timeout = '10s'");
		for (const migration of migrations) await client.query(migration);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}
