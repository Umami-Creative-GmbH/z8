/**
 * #2412: migration 0389 records the carryover of organizations that already have one for the current
 * organization-local year. Runs the migration file again on the migrated schema, inside a transaction
 * that is rolled back, so other suites' rows stay as they are.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { integrationAdminPool } from "@/test/integration-database";

const migration = readFileSync(
	join(process.cwd(), "drizzle/0389_vacation_carryover_run.sql"),
	"utf8",
);

/** Seeds the organization with `seed`, migrates, and returns its recorded years. */
async function recordedYears(
	seed: (client: PoolClient, fixture: LifecycleDatabaseFixture, year: number) => Promise<unknown>,
	timezone = "UTC",
) {
	const fixture = await createLifecycleDatabaseFixture();
	const client = await integrationAdminPool().connect();
	try {
		await client.query("begin");
		await client.query("update organization set timezone = $2 where id = $1", [
			fixture.organizationId,
			timezone,
		]);
		const { rows } = await client.query<{ year: number }>(
			"select extract(year from vacation_organization_date($1))::integer as year",
			[fixture.organizationId],
		);
		const year = rows[0].year;
		await seed(client, fixture, year);
		// Twice: the migration is idempotent.
		for (const statement of `${migration}--> statement-breakpoint${migration}`.split(
			"--> statement-breakpoint",
		))
			await client.query(statement);
		const recorded = await client.query<{ from_year: number }>(
			"select from_year from vacation_carryover_run where organization_id = $1 and completed_at is not null",
			[fixture.organizationId],
		);
		return { year, recorded: recorded.rows.map((row) => row.from_year) };
	} finally {
		await client.query("rollback");
		client.release();
		await fixture.close();
	}
}

const storeCarryover = (
	client: PoolClient,
	employeeId: string,
	year: number,
	days: number | null,
) =>
	client.query(
		`insert into employee_vacation_allowance
		 (employee_id, year, custom_annual_days, custom_carryover_days, updated_at)
		 values ($1, $2, 30, $3, now())`,
		[employeeId, year, days],
	);

const commitTransfer = (
	client: PoolClient,
	fixture: LifecycleDatabaseFixture,
	sourceYear: number,
) =>
	client.query(
		`insert into vacation_carryover_transfer
		 (organization_id, employee_id, source_year, outcome, days, original_days, timezone, performed_by)
		 values ($1, $2, $3, 'generated', 0, 0, 'UTC', 'system-automation')`,
		[fixture.organizationId, fixture.employeeId, sourceYear],
	);

describe("0389 vacation carryover run migration", () => {
	vi.setConfig({ testTimeout: 60_000 });

	it("records last year for a transfer from last year, even of zero days", async () => {
		const { year, recorded } = await recordedYears((client, fixture, current) =>
			commitTransfer(client, fixture, current - 1),
		);
		expect(recorded).toEqual([year - 1]);
	});

	it("records last year for a carryover stored for the current year, also when it was used up", async () => {
		const { year, recorded } = await recordedYears((client, fixture, current) =>
			storeCarryover(client, fixture.employeeId, current, 0),
		);
		expect(recorded).toEqual([year - 1]);
	});

	it("records nothing without a carryover into the current year", async () => {
		const { recorded } = await recordedYears(async (client, fixture, current) => {
			await storeCarryover(client, fixture.employeeId, current, null);
			// Entered ahead of January 1, or from an earlier year.
			await storeCarryover(client, fixture.ownerEmployeeId, current + 1, 5);
			await storeCarryover(client, fixture.ownerEmployeeId, current - 1, 5);
			await commitTransfer(client, fixture, current - 2);
		});
		expect(recorded).toEqual([]);
	});

	it("does not fail on a time zone PostgreSQL does not know", async () => {
		const { year, recorded } = await recordedYears(
			(client, fixture, current) => storeCarryover(client, fixture.employeeId, current, 5),
			"Not/AZone",
		);
		expect(recorded).toEqual([year - 1]);
	});
});
