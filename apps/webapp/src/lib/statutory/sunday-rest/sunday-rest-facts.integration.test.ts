/**
 * #2123: the recorded work the ArbZG § 11 Sunday rest monitor reads: every period overlapping the
 * judged days, whatever representation the shared employee-time reader supports. #2124: the public
 * holidays and approved absences that decide which days can be replacement days.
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
import { sundayRestSeed } from "./testing/sunday-rest-seed";

describe("Sunday rest work reads (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2123-facts");
	const seed = youthSeed(admin);
	const rest = sundayRestSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function workOf(org: FixtureOrganization, who: FixtureEmployee, year: number) {
		return (await factsOf(org, who, year)).workByEmployee.get(who.employeeId) ?? [];
	}

	function factsOf(org: FixtureOrganization, who: FixtureEmployee, year: number) {
		return loadSundayRestFacts(db, {
			organizationId: org.id,
			timezone: org.timezone,
			employeeIds: [who.employeeId],
			from: `${year}-01-01`,
			until: `${year + 1}-01-01`,
			contractDates: [],
			shiftStatuses: ["published"],
		});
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

	it("reads the employee's public holidays, never company holidays", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		await rest.holiday(org, owner, "2026-05-01");
		await rest.holiday(org, owner, "2026-06-03", "company_holiday");
		// Imported country or region holidays: statutory ones count, school holidays do not.
		await rest.presetHolidays(org, owner, [
			{ month: 10, day: 3, holidayType: "public" },
			{ month: 12, day: 26, holidayType: null },
			{ month: 7, day: 20, holidayType: "school" },
		]);

		const facts = await factsOf(org, worker, 2026);
		expect([...(facts.publicHolidaysByEmployee.get(worker.employeeId) ?? [])].sort()).toEqual([
			"2026-05-01",
			"2026-10-03",
			"2026-12-26",
		]);
	});

	it("reads every approved absence day, half days included, but no pending one", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-03-09",
			endDate: "2026-03-10",
		});
		await rest.absence(org, worker, {
			type: "sick",
			startDate: "2026-03-12",
			endDate: "2026-03-12",
		});
		await rest.absence(org, worker, {
			type: "unpaid",
			startDate: "2026-03-13",
			endDate: "2026-03-13",
			startPeriod: "am",
		});
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2026-03-16",
			endDate: "2026-03-16",
			status: "pending",
		});
		// Reaching into the year from the one before.
		await rest.absence(org, worker, {
			type: "vacation",
			startDate: "2025-12-30",
			endDate: "2026-01-02",
		});

		const facts = await factsOf(org, worker, 2026);
		expect([...(facts.absenceDaysByEmployee.get(worker.employeeId) ?? [])].sort()).toEqual([
			"2026-01-01",
			"2026-01-02",
			"2026-03-09",
			"2026-03-10",
			"2026-03-12",
			"2026-03-13",
		]);
	});
});
