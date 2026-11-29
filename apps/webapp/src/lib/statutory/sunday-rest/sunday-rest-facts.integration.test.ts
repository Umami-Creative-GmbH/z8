/**
 * #2123: the recorded work the ArbZG § 11 Sunday rest monitor reads: every period overlapping the
 * judged days, whatever representation the shared employee-time reader supports.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { localInstant, youthSeed } from "../youth/testing/youth-seed";
import { loadSundayRestFacts } from "./facts";

describe("Sunday rest work reads (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2123-facts");
	const seed = youthSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function workOf(org: FixtureOrganization, who: FixtureEmployee, year: number) {
		const facts = await loadSundayRestFacts(db, {
			organizationId: org.id,
			timezone: org.timezone,
			employeeIds: [who.employeeId],
			from: `${year}-01-01`,
			until: `${year + 1}-01-01`,
			contractDates: [],
			shiftStatuses: ["published"],
		});
		return facts.workByEmployee.get(who.employeeId) ?? [];
	}

	it("reads a completed period stored with its duration only, ending after that duration", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Saturday 23:30 for 90 minutes: into Sunday 2026-02-01.
		const stored = await seed.work(org, worker, "2026-01-31", "23:30", 90);
		await admin.query("update work_period set end_time = null where id = $1", [stored.id]);

		const work = await workOf(org, worker, 2026);
		expect(work.map((record) => [record.start.toString(), record.end?.toString() ?? null])).toEqual(
			[
				[
					localInstant("2026-01-31", "23:30", org.timezone).toString(),
					localInstant("2026-02-01", "01:00", org.timezone).toString(),
				],
			],
		);
	});

	it("reads a clock-in still running from before the judged year", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Clocked in 2025-12-29 and never out: still running on Sunday 2026-01-04.
		await seed.openWork(org, worker, "2025-12-29", "08:00");

		const work = await workOf(org, worker, 2026);
		expect(work.map((record) => [record.start.toString(), record.end])).toEqual([
			[localInstant("2025-12-29", "08:00", org.timezone).toString(), null],
		]);
	});
});
