/**
 * #2123: the adult ArbZG § 11 annual free-Sunday minimum through the Scheduling / Staffing seam:
 * recorded work plus planned (draft and published) shifts and proposals, nothing counted twice,
 * eligibility through the effective contract, advisory only.
 */
import { Temporal } from "temporal-polyfill";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import {
	statutoryBlockingScheduleContributors,
	statutoryScheduleContributors,
} from "../scheduling/contributors";
import {
	addedStatutoryScheduleFindings,
	evaluateStatutoryScheduleWindow,
} from "../scheduling/evaluate";
import { localInstant, youthSeed } from "../youth/testing/youth-seed";
import { sundaysOfYear } from "./annual";
import { sundayRestScheduleContributor } from "./contributor";

// Wednesday 2026-11-18, 11:00 in Berlin. The judged schedule is the two weeks from Monday
// 2026-11-16: Sundays 2026-11-22 and 2026-11-29 are in it, 2026-12-06 … 2026-12-27 are not.
const NOW = localInstant("2026-11-18", "11:00", "Europe/Berlin");
const WINDOW = { start: "2026-11-16", endExclusive: "2026-11-30" };
const contributors = [sundayRestScheduleContributor];

describe("ArbZG § 11 free Sundays in Scheduling (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2123-schedule");
	const seed = youthSeed(admin);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	/** Four hours of recorded work on each of the first `count` Sundays of 2026. */
	async function workSundays(org: FixtureOrganization, who: FixtureEmployee, count: number) {
		for (const sunday of sundaysOfYear(2026).slice(0, count)) {
			await seed.work(org, who, sunday.toString(), "10:00", 240);
		}
	}

	async function evaluate(org: FixtureOrganization, employeeIds: string[]) {
		const result = await evaluateStatutoryScheduleWindow(
			db,
			{ organizationId: org.id, timezone: org.timezone, window: WINDOW, employeeIds, now: NOW },
			contributors,
		);
		return result.findings;
	}

	it("is registered for Scheduling and Staffing but never blocks publication", () => {
		expect(statutoryScheduleContributors).toContain(sundayRestScheduleContributor);
		expect(statutoryBlockingScheduleContributors).not.toContain(sundayRestScheduleContributor);
	});

	it("warns at the warning tier and turns critical once a planned Sunday makes 15 free Sundays unreachable", async () => {
		const org = await fx.organization("a");
		const planner = await fx.user("planner");
		const worker = await fx.employee(org, "worker");
		const subareaId = await seed.subarea(org, planner);
		await workSundays(org, worker, 37);
		// A published shift on a recorded Sunday counts that Sunday once.
		await seed.shift(org, worker, {
			subareaId,
			creatorUserId: planner.userId,
			date: sundaysOfYear(2026)[0]?.toString() ?? "",
			startTime: "10:00",
			endTime: "14:00",
			status: "published",
		});

		const [warning, ...others] = await evaluate(org, [worker.employeeId]);
		expect(others).toEqual([]);
		expect(warning).toMatchObject({
			type: "statutory",
			domain: "sunday_holiday_rest",
			statutoryKind: "arbzg_free_sundays_annual",
			subjectKey: "2026",
			severity: "warning",
			legalReference: "§ 11 Abs. 1 ArbZG",
			summary: { used: { unit: "days", value: 37 }, limit: { unit: "days", value: 37 } },
			blocksPublication: false,
			acknowledgementStatus: "none",
			// Sundays after the judged schedule have no roster yet.
			provisional: true,
			evidence: { start: "2026-01-01", endExclusive: "2026-12-06" },
		});

		// A draft on a Sunday inside the schedule: 38 worked, only 14 can stay free.
		await seed.shift(org, worker, {
			subareaId,
			creatorUserId: planner.userId,
			date: "2026-11-22",
			startTime: "08:00",
			endTime: "12:00",
		});
		const [critical] = await evaluate(org, [worker.employeeId]);
		expect(critical).toMatchObject({
			severity: "critical",
			summary: { tier: "exceeded", used: { value: 38 } },
			provisional: false,
			blocksPublication: false,
		});
	});

	it("adds the finding a Staffing proposal on a Sunday causes", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		await workSundays(org, worker, 37);

		const added = await addedStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: [worker.employeeId],
				now: NOW,
				replacesShiftId: null,
				proposedShift: { date: "2026-11-29", startTime: "22:00", endTime: "06:00" },
			},
			contributors,
		);
		expect(added.get(worker.employeeId)).toEqual([
			expect.objectContaining({ statutoryKind: "arbzg_free_sundays_annual", severity: "critical" }),
		]);

		// A Saturday day shift touches no Sunday: nothing added.
		const saturday = await addedStatutoryScheduleFindings(
			db,
			{
				organizationId: org.id,
				timezone: org.timezone,
				window: WINDOW,
				employeeIds: [worker.employeeId],
				now: NOW,
				replacesShiftId: null,
				proposedShift: { date: "2026-11-21", startTime: "08:00", endTime: "16:00" },
			},
			contributors,
		);
		expect(saturday.get(worker.employeeId)).toBeUndefined();
	});

	it("pro-rates a mid-year start and judges only Sundays of the employment", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// Employed from 2026-07-01: 26 Sundays, 8 must stay free, 18 may be worked.
		await fx.stint(worker, "employee", "2026-06-30T22:00:00Z");
		const julyToNovember = sundaysOfYear(2026).filter(
			(s) =>
				Temporal.PlainDate.compare(s, "2026-07-01") >= 0 &&
				Temporal.PlainDate.compare(s, "2026-11-01") <= 0,
		);
		for (const sunday of julyToNovember) {
			await seed.work(org, worker, sunday.toString(), "10:00", 240);
		}
		const [finding] = await evaluate(org, [worker.employeeId]);
		// The 18 Sundays 2026-07-05 … 2026-11-01 worked: 18 of 18, exactly 8 can still stay free.
		expect(finding).toMatchObject({
			severity: "warning",
			summary: { used: { value: 18 }, limit: { value: 18 } },
		});
	});

	it("leaves out executive-exempt employees, minors and External Contractor Sundays", async () => {
		const org = await fx.organization("a");
		const hr = await fx.user("hr");
		const exempt = await fx.employee(org, "exempt");
		await seed.terms(exempt, {
			from: "2020-01-01",
			createdBy: hr.userId,
			arbzgScope: "executive_exempt",
		});
		const minor = await fx.employee(org, "minor", { birthday: "2010-03-01" });
		const contractor = await fx.employee(org, "contractor");
		await fx.stint(contractor, "contractor", "2025-12-31T23:00:00Z");
		// Turns 18 on 2026-09-01: only the 17 Sundays from 2026-09-06 are covered.
		const turning = await fx.employee(org, "turning", { birthday: "2008-09-01" });
		for (const who of [exempt, minor, contractor]) await workSundays(org, who, 40);
		await workSundays(org, turning, 45);

		const findings = await evaluate(org, [
			exempt.employeeId,
			minor.employeeId,
			contractor.employeeId,
			turning.employeeId,
		]);
		expect(findings.map((f) => f.employeeId)).toEqual([turning.employeeId]);
		// 17 covered Sundays: ceil(17 × 15 / 52) = 5 required, 12 workable; 2026-09-06 … 2026-11-08
		// (10 Sundays) worked as an adult: 83 %.
		expect(findings[0]).toMatchObject({
			severity: "warning",
			summary: { used: { value: 10 }, limit: { value: 12 } },
		});
	});

	it("counts overnight Saturday work on the event-local Sunday", async () => {
		const org = await fx.organization("a");
		const worker = await fx.employee(org, "worker");
		// 38 Saturday night shifts 22:00–02:00: each touches its Sunday.
		for (const sunday of sundaysOfYear(2026).slice(0, 38)) {
			const saturday = sunday.subtract({ days: 1 }).toString();
			await seed.work(org, worker, saturday, "22:00", 240);
		}
		const [finding] = await evaluate(org, [worker.employeeId]);
		expect(finding).toMatchObject({ severity: "critical", summary: { used: { value: 38 } } });
	});
});
