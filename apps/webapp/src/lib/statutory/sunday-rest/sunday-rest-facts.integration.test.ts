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
import { loadHolidayDateKeys } from "../holiday-days";
import { localInstant, youthSeed } from "../youth/testing/youth-seed";
import { loadSundayRestFacts, mergeSundayRestFacts, type SundayRestFacts } from "./facts";
import { sundayRestSeed } from "./testing/sunday-rest-seed";

describe("Sunday rest work reads (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2123-facts");
	const seed = youthSeed(admin);
	const rest = sundayRestSeed(admin);

	const cleanup = async () => {
		// Preset holidays keep their category from being deleted with the organization.
		await admin.query("delete from holiday_preset where organization_id like 't2123-facts-org-%'");
		await fx.cleanup();
	};
	beforeEach(cleanup);
	afterAll(cleanup);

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

	it("reads a preset holiday by its own type, whatever category the import gave it", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		await rest.presetHolidays(org, owner, [
			{ month: 7, day: 20, holidayType: "school", category: "public_holiday" },
			{ month: 9, day: 1, holidayType: "observance", category: "public_holiday" },
			{ month: 10, day: 3, holidayType: "public", category: "public_holiday" },
			{ month: 12, day: 26, holidayType: null, category: "public_holiday" },
			{ month: 12, day: 24, holidayType: "public", category: "company_holiday" },
			// Without a type of its own its category decides.
			{ month: 12, day: 31, holidayType: null, category: "company_holiday" },
		]);

		const facts = await factsOf(org, worker, 2026);
		expect([...(facts.publicHolidaysByEmployee.get(worker.employeeId) ?? [])].sort()).toEqual([
			"2026-10-03",
			"2026-12-24",
			"2026-12-26",
		]);
		// The JArbSchG and on-call monitors read every assigned holiday, as ever.
		const all = await loadHolidayDateKeys(db, {
			organizationId: org.id,
			employeeIds: [worker.employeeId],
			from: "2026-01-01",
			until: "2027-01-01",
		});
		expect([...(all.get(worker.employeeId) ?? [])].sort()).toEqual([
			"2026-07-20",
			"2026-09-01",
			"2026-10-03",
			"2026-12-24",
			"2026-12-26",
			"2026-12-31",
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

	it("reads the same in parts as at once, each record once, for who turns 18 in between too", async () => {
		const org = await fx.organization("a");
		const owner = await fx.user("owner");
		const worker = await fx.employee(org, "worker");
		const young = await fx.employee(org, "young", { birthday: "2008-06-01" });
		const subareaId = await seed.subarea(org, owner);
		for (const date of ["2025-05-01", "2026-05-01"]) await rest.holiday(org, owner, date);
		for (const who of [worker, young]) {
			for (const date of ["2025-03-02", "2025-12-30", "2026-01-02", "2026-03-01"]) {
				await seed.work(org, who, date, "10:00", 240);
			}
			// Over the turn of the year, and one still running from before it.
			await seed.work(org, who, "2025-12-31", "20:00", 480);
			await seed.openWork(org, who, "2025-11-10", "08:00");
			for (const date of ["2025-12-31", "2026-01-01", "2026-02-01"]) {
				await seed.shift(org, who, {
					subareaId,
					creatorUserId: owner.userId,
					date,
					startTime: "09:00",
					endTime: "12:00",
					status: "published",
				});
			}
			await rest.absence(org, who, {
				type: "unpaid",
				startDate: "2025-12-27",
				endDate: "2026-01-05",
			});
		}
		const employeeIds = [worker.employeeId, young.employeeId].sort();
		const read = (from: string, until: string, contractDates: readonly string[]) =>
			loadSundayRestFacts(db, {
				organizationId: org.id,
				timezone: org.timezone,
				employeeIds,
				from,
				until,
				judgedUntil: "2027-01-01",
				contractDates,
				shiftStatuses: ["published"],
			});
		const comparable = (facts: SundayRestFacts) => ({
			employeeIds: facts.employeeIds,
			...Object.fromEntries(
				employeeIds.map((employeeId) => [
					employeeId,
					{
						work: facts.workByEmployee
							.get(employeeId)
							?.map(({ id }) => id)
							.toSorted(),
						shifts: facts.shiftsByEmployee.get(employeeId)?.map(({ id }) => id),
						holidays: [...(facts.publicHolidaysByEmployee.get(employeeId) ?? [])].sort(),
						absences: [...(facts.absenceDaysByEmployee.get(employeeId) ?? [])].sort(),
						contracts: [...(facts.contracts.get(employeeId)?.keys() ?? [])].sort(),
					},
				]),
			),
		});
		const whole = comparable(await read("2025-01-01", "2027-01-01", ["2025-03-02", "2026-03-01"]));
		expect(whole).toMatchObject({
			employeeIds,
			[young.employeeId]: { work: { length: 6 }, shifts: { length: 3 }, absences: { length: 10 } },
		});
		const parts = await mergeSundayRestFacts(employeeIds, [
			await read("2025-01-01", "2026-01-01", ["2025-03-02"]),
			await read("2026-01-01", "2027-01-01", ["2026-03-01"]),
		]);
		expect(comparable(parts)).toEqual(whole);
	});
});
