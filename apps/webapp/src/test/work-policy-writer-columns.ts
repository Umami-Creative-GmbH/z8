import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";

/**
 * Adds the columns the current work policy writer needs (0373, #2125) to a database a suite parked
 * at an earlier migration, so it can run today's writer against that stage. The statements are
 * idempotent: applying the rest of the chain later is unaffected.
 */
export async function addWorkPolicyWriterColumns(pool: Pool): Promise<void> {
	const migration = await readFile(
		join(process.cwd(), "drizzle", "0373_collective_arrangements.sql"),
		"utf8",
	);
	for (const statement of migration.split("--> statement-breakpoint")) {
		await pool.query(statement);
	}
}
