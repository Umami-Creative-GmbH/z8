import { readFile } from "node:fs/promises";
import type { Pool } from "pg";

/** The migration that defines `z8_on_call_frame_is_valid`, the function's one source of truth. */
const MIGRATION = "0365_on_call_frame.sql";

const FUNCTION_STATEMENT =
	/^(?:\s*--[^\n]*\n)*\s*CREATE OR REPLACE FUNCTION "z8_on_call_frame_is_valid"\(/;

/** The idempotent `CREATE OR REPLACE FUNCTION` statement of migration 0365, nothing else. */
export async function onCallFrameFunctionStatement(): Promise<string> {
	const sql = await readFile(new URL(`../../drizzle/${MIGRATION}`, import.meta.url), "utf8");
	const statements = sql
		.split("--> statement-breakpoint")
		.filter((statement) => FUNCTION_STATEMENT.test(statement));
	if (statements.length !== 1) {
		throw new Error(`Expected one z8_on_call_frame_is_valid definition in ${MIGRATION}`);
	}
	return statements[0]!.trim();
}

/**
 * The on-call frame CHECK constraints (#2132) call `z8_on_call_frame_is_valid`, which exists only
 * in SQL. Schema push cannot create it and fails to add the constraints without it, so `db:push`
 * installs it from migration 0365 before `drizzle-kit push`. Safe to repeat.
 */
export async function installOnCallFrameFunction(pool: Pick<Pool, "connect">): Promise<void> {
	const statement = await onCallFrameFunctionStatement();
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query("SET LOCAL search_path TO public");
		await client.query("SET LOCAL lock_timeout = '10s'");
		await client.query(statement);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}
