import { readFile } from "node:fs/promises";
import type { Pool } from "pg";

/**
 * Schema push creates the statutory tables but not what lives only in SQL: the German baseline
 * seed, the baseline and acknowledgement guard triggers, `btree_gist` and the overlap exclusion
 * constraints. Migration 0333 is idempotent, so it is re-applied as their source of truth.
 */
export async function installStatutoryFoundation(pool: Pick<Pool, "connect">): Promise<void> {
	const migration = await readFile(
		new URL("../../drizzle/0333_statutory_foundation.sql", import.meta.url),
		"utf8",
	);
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SET LOCAL search_path TO public");
		await client.query("SET LOCAL lock_timeout = '10s'");
		await client.query(migration);
		for (const later of [
			"0345_agricultural_short_term.sql",
			"0366_arbzg_working_time_average.sql",
			"0367_arbzg_night_worker.sql",
			// The severe disability periods' overlap exclusion (#2138); push creates the table without it.
			"0369_employee_severe_disability_period.sql",
			// The severe disability leave review's final-decision guard (#2141); push creates no trigger.
			"0371_severe_disability_retroactive_review.sql",
			// The adult ArbZG Sunday rest baselines (#2123, #2126); 0373's columns and check are Drizzle's.
			"0372_arbzg_free_sunday_baselines.sql",
			"0374_arbzg_daily_rest_baseline.sql",
		]) {
			await client.query(
				await readFile(new URL(`../../drizzle/${later}`, import.meta.url), "utf8"),
			);
		}
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}
