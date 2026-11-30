/**
 * #2132 review: `db:push` installs `z8_on_call_frame_is_valid` from migration 0365 before
 * `drizzle-kit push` adds the on-call frame CHECK constraints that call it.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import packageJson from "../../package.json";
import {
	installOnCallFrameFunction,
	onCallFrameFunctionStatement,
} from "./install-on-call-frame-function";

describe("installOnCallFrameFunction (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000 });
	const pool = integrationAdminPool();

	async function isValid(frame: unknown) {
		const { rows } = await pool.query<{ valid: boolean }>(
			"SELECT z8_on_call_frame_is_valid($1::jsonb) AS valid",
			[JSON.stringify(frame)],
		);
		return rows[0]!.valid;
	}

	it("takes only the function definition from migration 0365", async () => {
		const statement = await onCallFrameFunctionStatement();
		expect(statement).toMatch(
			/^(?:--[^\n]*\n)*CREATE OR REPLACE FUNCTION "z8_on_call_frame_is_valid"/,
		);
		expect(statement).not.toMatch(/ALTER TABLE|CONSTRAINT/);
		const migration = await readFile(
			new URL("../../drizzle/0365_on_call_frame.sql", import.meta.url),
			"utf8",
		);
		expect(migration).toContain(statement);
	});

	it("restores the migration's function body and is safe to repeat", async () => {
		await pool.query(
			`CREATE OR REPLACE FUNCTION "z8_on_call_frame_is_valid"("frame" jsonb)
			 RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'`,
		);
		try {
			expect(await isValid([{ weekday: 8, startMinute: 0, endMinute: 60 }])).toBe(true);
		} finally {
			await installOnCallFrameFunction(pool);
			await installOnCallFrameFunction(pool);
		}
		expect(await isValid([{ weekday: 8, startMinute: 0, endMinute: 60 }])).toBe(false);
		expect(await isValid([{ weekday: 1, startMinute: 480, endMinute: 1020 }])).toBe(true);
		expect(await isValid([])).toBe(true);
	});

	it("runs before drizzle-kit push, which adds the constraints that call it", () => {
		const steps = packageJson.scripts["db:push"].split("&&").map((step) => step.trim());
		expect(steps.indexOf("pnpm run db:install-on-call-frame")).toBeGreaterThanOrEqual(0);
		expect(steps.indexOf("pnpm run db:install-on-call-frame")).toBeLessThan(
			steps.indexOf("drizzle-kit push"),
		);
	});
});
