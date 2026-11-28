import { readFile } from "node:fs/promises";
import type { Pool } from "pg";

/** The spec #2057 migrations whose guard triggers exist only in SQL. */
const MIGRATIONS = [
	"0346_vacation_leave_earning_year.sql",
	"0347_vacation_external_leave_notice.sql",
	"0348_vacation_leave_loss_review.sql",
	"0350_vacation_z8_leave_notice.sql",
	"0351_vacation_continuous_incapacity_review.sql",
	"0352_vacation_leave_notice_expiry.sql",
	"0353_vacation_leave_notice_correction.sql",
];

/** A guard statement: a trigger function, or dropping and creating its trigger. Each is idempotent. */
const GUARD_STATEMENT =
	/^(?:\s*--[^\n]*\n)*\s*(CREATE OR REPLACE FUNCTION|DROP TRIGGER IF EXISTS|CREATE TRIGGER)\b/;

/** The guard statements of the vacation leave migrations, in migration order. */
export async function vacationLeaveGuardStatements(): Promise<string[]> {
	const statements: string[] = [];
	for (const name of MIGRATIONS) {
		const sql = await readFile(new URL(`../../drizzle/${name}`, import.meta.url), "utf8");
		for (const statement of sql.split("--> statement-breakpoint"))
			if (GUARD_STATEMENT.test(statement)) statements.push(statement.trim());
	}
	return statements;
}

/**
 * Schema push creates the vacation leave tables (spec #2057) with their checks, but not the
 * triggers that keep final records final: designations, notices, assessments, reviews, expiries,
 * corrections and reversals. Their idempotent statements are re-applied from the migrations,
 * their source of truth.
 */
export async function installVacationLeaveGuards(pool: Pick<Pool, "connect">): Promise<void> {
	const statements = await vacationLeaveGuardStatements();
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SET LOCAL search_path TO public");
		await client.query("SET LOCAL lock_timeout = '10s'");
		for (const statement of statements) await client.query(statement);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}
