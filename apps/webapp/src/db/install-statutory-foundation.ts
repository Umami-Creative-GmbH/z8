import { readFile } from "node:fs/promises";
import type { Pool } from "pg";

/**
 * Idempotent migrations with statements schema push cannot create, in migration order: the German
 * baselines, guard triggers and overlap exclusions (0333), agricultural short-term work (0345), the
 * ArbZG working-time average's baselines (0366, 0367), the severe disability periods' overlap
 * exclusion (#2138, 0369) and leave review's final-decision guard (#2141, 0371), the adult ArbZG Sunday
 * rest baselines (#2123, #2126: 0372, 0374; 0373's columns and check are Drizzle's), the guard that keeps
 * willingness events append-only (0376), the maternity working-time and night-work baselines
 * (0377, 0378), and the acknowledgement guard that lets the maternity retention erase (0380, after the
 * 0333 it replaces).
 */
const MIGRATIONS = [
	"0333_statutory_foundation.sql",
	"0345_agricultural_short_term.sql",
	"0366_arbzg_working_time_average.sql",
	"0367_arbzg_night_worker.sql",
	"0369_employee_severe_disability_period.sql",
	"0371_severe_disability_retroactive_review.sql",
	"0372_arbzg_free_sunday_baselines.sql",
	"0374_arbzg_daily_rest_baseline.sql",
	"0376_maternity_willingness_event.sql",
	"0377_maternity_working_time_baselines.sql",
	"0378_maternity_night_work.sql",
	"0380_maternity_retention.sql",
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
