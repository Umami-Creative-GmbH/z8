/**
 * #2115: clock-out inside a mandatory work-ban period (real PostgreSQL). The work is recorded and
 * the clock-out answers with a neutral warning: that the work conflicts with a work restriction,
 * and the operative limit, never the law, a rule, the record kind or its reason.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { runtime } from "@/lib/effect/runtime";
import {
	checkComplianceAfterClockOut,
	checkWorkRestrictionsAfterClockOut,
} from "@/lib/time-tracking/clock-out-effects";
import { afterCommitFollowUps, clockOutFollowUpEffects } from "@/lib/time-tracking/clocking";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { youthSeed } from "../youth/testing/youth-seed";
import { recordMaternityLimitsPeriod, recordMaternityWorkBan } from "./protection-records";
import { recordOwnWillingness } from "./willingness-events";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant willingness events take effect by; null: the real time. */
vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () =>
				clock.now ? original.parseInstant(clock.now) : original.systemClock.nowInstant(),
		}),
	};
});

/** Night work (§ 5) has its own suite; here work lies at any hour. */
vi.mock("./night-work", async (importOriginal) => ({
	...(await importOriginal<typeof import("./night-work")>()),
	nightWorkFindingsOf: () => [],
}));

/** Sunday and holiday work (§ 6) has its own suite; here work lies on any day. */
vi.mock("./sunday-holiday-work", async (importOriginal) => ({
	...(await importOriginal<typeof import("./sunday-holiday-work")>()),
	sundayHolidayWorkOf: () => [],
}));

vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { DatabaseServiceLive } = await import("@/lib/effect/services/database.service");
	const { WorkPolicyServiceLive } = await import("@/lib/effect/services/work-policy.service");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		WorkPolicyServiceLive.pipe(Layer.provideMerge(DatabaseServiceLive)),
	);
});

const REVEALING =
	/muschg|maternity|mutterschutz|pregnan|§|work_ban|mandatory|waivable|v1:[0-9a-f]{16}/i;

describe("maternity work-ban periods at clock-out (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115co");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(async () => {
		try {
			await fx.cleanup();
		} finally {
			await runtime.dispose();
		}
	});

	async function clockOut(who: FixtureEmployee, date: string, time: string, minutes: number) {
		const work = await seed.work(org, who, date, time, minutes);
		return { work, warnings: await restrictionsOf(who, work, [work.id]) };
	}

	const restrictionsOf = (
		who: FixtureEmployee,
		work: Awaited<ReturnType<typeof seed.work>>,
		workPeriodIds: readonly string[],
	) =>
		checkWorkRestrictionsAfterClockOut({
			organizationId: org.id,
			employeeId: who.employeeId,
			workPeriodIds,
			work,
		});

	it("leaves the work-policy check without work restrictions", async () => {
		const employee = await fx.employee(org, "policy");
		await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-03-03",
			endsOn: "2027-04-20",
		});
		const work = await seed.work(org, employee, "2027-03-04", "09:00", 150);
		expect(
			await checkComplianceAfterClockOut(
				{
					organizationId: org.id,
					employeeId: employee.employeeId,
					workPeriodId: work.id,
					work,
					timezone: org.timezone,
				},
				{ throwOnError: true },
			),
		).toEqual([]);
	});

	it("records the work and warns neutrally when it falls in a work-ban period", async () => {
		const employee = await fx.employee(org, "protected");
		await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-03-03",
			endsOn: "2027-04-20",
		});

		const { work, warnings } = await clockOut(employee, "2027-03-04", "09:00", 150);
		expect(warnings).toContainEqual({
			type: "work_restriction",
			restriction: "no_work",
			message:
				"This work conflicts with a work restriction: no work may be planned in this period.",
			actualValue: 150,
			limitValue: 0,
			severity: "violation",
		});
		expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
		const { rows } = await admin.query("select id from work_period where id = $1", [work.id]);
		expect(rows).toHaveLength(1);

		// A night shift into the period: the warning gives the whole work, not the overlap with it.
		const night = await clockOut(employee, "2027-03-02", "22:00", 480);
		expect(night.warnings).toContainEqual(
			expect.objectContaining({ type: "work_restriction", actualValue: 480, limitValue: 0 }),
		);

		// Work before the period: no warning.
		const before = await clockOut(employee, "2027-03-02", "09:00", 60);
		expect(before.warnings.filter((warning) => warning.type === "work_restriction")).toEqual([]);
	});

	it("warns nobody without a record", async () => {
		const employee = await fx.employee(org, "unprotected");
		const { warnings } = await clockOut(employee, "2027-03-04", "09:00", 150);
		expect(warnings.filter((warning) => warning.type === "work_restriction")).toEqual([]);
	});

	it("warns in a waivable period as in a mandatory one, unless she was willing (#2116)", async () => {
		const employee = await fx.employee(org, "declaring");
		const record = await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "waivable",
			startsOn: "2027-03-03",
			endsOn: "2027-04-20",
		});
		const write = (at: string, eventKind: "declaration" | "revocation") => {
			clock.now = at;
			return recordOwnWillingness(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: employee.userId,
				recordId: record.id,
				eventKind,
			});
		};
		const restrictions = async (date: string) => {
			const { work, warnings } = await clockOut(employee, date, "09:00", 120);
			const { rows } = await admin.query("select id from work_period where id = $1", [work.id]);
			expect(rows).toHaveLength(1);
			expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
			expect(JSON.stringify(warnings)).not.toMatch(/willing|revo/i);
			return warnings.filter((warning) => warning.type === "work_restriction");
		};
		const warned = [
			{
				type: "work_restriction",
				restriction: "no_work",
				message:
					"This work conflicts with a work restriction: no work may be planned in this period.",
				actualValue: 120,
				limitValue: 0,
				severity: "violation",
			},
		];
		expect(await restrictions("2027-03-04")).toEqual(warned);
		await write("2027-03-05T07:00:00Z", "declaration");
		expect(await restrictions("2027-03-05")).toEqual([]);
		// Revoked at 10:00, in the middle of 09:00–11:00: the whole work is given, not the part after.
		await write("2027-03-06T09:00:00Z", "revocation");
		expect(await restrictions("2027-03-06")).toEqual(warned);
		expect(await restrictions("2027-03-05")).toEqual([]);
		expect(await restrictions("2027-03-07")).toEqual(warned);
	});

	describe("a limits period (#2117)", () => {
		const limited = async (label: string, options: { birthday?: string } = {}) => {
			const employee = await fx.employee(org, label, options);
			await recordMaternityLimitsPeriod(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				startsOn: "2027-02-01",
				endsOn: "2027-04-20",
			});
			return employee;
		};
		const day = (offset: number) => `2027-03-${String(offset).padStart(2, "0")}`;
		/** Clocks out and returns the restriction warnings; the work is recorded whatever they say. */
		const warned = async (who: FixtureEmployee, date: string, time: string, minutes: number) => {
			const { work, warnings } = await clockOut(who, date, time, minutes);
			const { rows } = await admin.query("select id from work_period where id = $1", [work.id]);
			expect(rows).toHaveLength(1);
			expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
			return warnings
				.filter((warning) => warning.type === "work_restriction")
				.map((warning) => [warning.restriction, warning.limitValue, warning.message]);
		};
		const DAILY = [
			"max_daily_hours",
			510,
			"This work conflicts with a work restriction: at most 8.5 hours on a day.",
		];
		const REST = [
			"min_rest",
			660,
			"This work conflicts with a work restriction: at least 11 hours of uninterrupted rest.",
		];
		const FORTNIGHT = [
			"max_14_day_hours",
			5400,
			"This work conflicts with a work restriction: at most 90 hours in 14 consecutive days.",
		];

		it("warns one minute past 8.5 hours on a day, by the recorded minutes", async () => {
			const employee = await limited("daily");
			expect(await warned(employee, day(1), "08:00", 510)).toEqual([]);
			expect(await warned(employee, day(2), "08:00", 511)).toEqual([DAILY]);
			// In two pieces: the second one breaks it.
			expect(await warned(employee, day(3), "08:00", 240)).toEqual([]);
			expect(await warned(employee, day(3), "13:00", 271)).toEqual([DAILY]);
		});

		it("gives each local day of a night shift its own minutes", async () => {
			const employee = await limited("night");
			// 18:00 to 04:00: six hours and four.
			expect(await warned(employee, day(1), "18:00", 600)).toEqual([]);
			// 15:29 to 24:00 is 8 hours 31 minutes.
			expect(await warned(employee, day(4), "15:29", 600)).toEqual([DAILY]);
			// The skipped hour of 28 March is not worked.
			expect(await warned(employee, day(28), "00:00", 510)).toEqual([]);
		});

		it("warns one minute past 90 hours in the 14 days up to the work, whatever is planned", async () => {
			const employee = await limited("fortnight");
			const seedDays = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12];
			for (const date of seedDays) await seed.work(org, employee, day(date), "08:00", 510);
			const subareaId = await seed.subarea(org, owner);
			await seed.shift(org, employee, {
				subareaId,
				creatorUserId: owner.userId,
				date: day(15),
				startTime: "08:00",
				endTime: "16:00",
				status: "published",
			});
			expect(await warned(employee, day(14), "08:00", 300)).toEqual([]);
			expect(await warned(employee, day(14), "14:00", 1)).toEqual([FORTNIGHT]);
			// 1 March left the window: 8.5 hours fit again, less the minute.
			expect(await warned(employee, day(15), "08:00", 509)).toEqual([]);
		});

		it("warns about less than 11 hours since the last work, also after the period's last day", async () => {
			const employee = await limited("rest");
			await seed.work(org, employee, day(1), "14:00", 360);
			expect(await warned(employee, day(2), "06:59", 60)).toEqual([REST]);
			await seed.work(org, employee, day(3), "14:00", 360);
			expect(await warned(employee, day(4), "07:00", 60)).toEqual([]);
			await seed.work(org, employee, "2027-04-20", "14:00", 360);
			expect(await warned(employee, "2027-04-21", "06:59", 60)).toEqual([REST]);
		});

		it("does not take a break for a rest", async () => {
			const employee = await limited("break");
			await seed.work(org, employee, day(1), "08:00", 240);
			expect(await warned(employee, day(1), "12:30", 240)).toEqual([]);
		});

		describe("after a quick break, whose closure tells nobody", () => {
			it("warns about the rest the first part of the day cut short", async () => {
				const employee = await limited("break-rest");
				await seed.work(org, employee, day(1), "14:00", 360);
				await seed.work(org, employee, day(2), "06:00", 120);
				await seed.work(org, employee, day(2), "08:15", 60);
				expect(await warned(employee, day(2), "09:30", 60)).toEqual([REST]);
				// The next working day is told nothing of it.
				expect(await warned(employee, day(3), "08:00", 60)).toEqual([]);
			});

			it("warns about a day's hours worked before midnight, closed after it", async () => {
				const employee = await limited("break-night");
				const subareaId = await seed.subarea(org, owner);
				const nightShift = (date: string) =>
					seed.shift(org, employee, {
						subareaId,
						creatorUserId: owner.userId,
						date,
						startTime: "15:00",
						endTime: "02:00",
						status: "published",
					});
				await nightShift(day(1));
				// 14:30 to 00:30: nine and a half hours of the first day.
				await seed.work(org, employee, day(1), "14:30", 600);
				expect(await warned(employee, day(2), "01:00", 60)).toEqual([DAILY]);
				// The first part ends at midnight: none of it is on the day clocked out on.
				await nightShift(day(8));
				await seed.work(org, employee, day(8), "14:30", 570);
				expect(await warned(employee, day(9), "00:30", 60)).toEqual([DAILY]);
			});

			it("warns about a work ban the first part of the day lies in", async () => {
				const employee = await fx.employee(org, "break-ban");
				await recordMaternityWorkBan(db, {
					organizationId: org.id,
					employeeId: employee.employeeId,
					actorUserId: owner.userId,
					banKind: "mandatory",
					startsOn: "2027-02-01",
					endsOn: day(1),
				});
				await seed.work(org, employee, day(1), "21:00", 180);
				const restrictions = await warned(employee, day(2), "00:00", 60);
				expect(restrictions.map(([restriction]) => restriction)).toEqual(["no_work"]);
			});
		});

		it("judges every period break enforcement made of the closed work", async () => {
			const employee = await limited("divided");
			const work = await seed.work(org, employee, day(1), "08:00", 240);
			const rest = await seed.work(org, employee, day(1), "12:30", 271);
			const closed = { ...work, end: rest.end };
			const [warning] = await restrictionsOf(employee, closed, [work.id, rest.id]);
			// What was worked: not the break between.
			expect(warning).toMatchObject({ restriction: "max_daily_hours", actualValue: 511 });
		});

		it("warns by what is left of the work once the automatic break is enforced", async () => {
			await seed.regulatedPolicy(org, {
				createdBy: owner.userId,
				maxDailyMinutes: 600,
				breakRule: { after: 360, minutes: 30 },
			});
			const employee = await limited("auto-break");
			const clockedOut = async (date: string, minutes: number) => {
				const work = await seed.work(org, employee, date, "08:00", minutes);
				const advice = await afterCommitFollowUps(clockOutFollowUpEffects).afterClockOut({
					organizationId: org.id,
					employeeId: employee.employeeId,
					actorUserId: employee.userId,
					workPeriodId: work.id,
					start: work.start,
					end: work.end,
					durationMinutes: work.durationMinutes,
					projectId: null,
					surchargeSnapshot: null,
					balanceRefreshCommitted: true,
					timezone: org.timezone,
				});
				expect(advice.breakAdjustment).toMatchObject({ breakMinutes: 30 });
				return (advice.complianceWarnings ?? [])
					.filter((warning) => warning.type === "work_restriction")
					.map((warning) => [warning.restriction, warning.limitValue, warning.message]);
			};
			// 08:00 to 17:00 with its half hour of break is exactly 8.5 hours.
			expect(await clockedOut(day(1), 540)).toEqual([]);
			expect(await clockedOut(day(2), 541)).toEqual([DAILY]);
		});

		it("holds a minor to 8 hours and 80, and gives each broken limit its own warning", async () => {
			const employee = await limited("minor", { birthday: "2010-06-01" });
			expect(await warned(employee, day(1), "08:00", 480)).toEqual([]);
			const over = await warned(employee, day(2), "08:00", 481);
			expect(over.map(([restriction, limit]) => [restriction, limit])).toEqual([
				["max_daily_hours", 480],
			]);
			for (const date of [3, 4, 5, 6, 8, 9, 10]) {
				await seed.work(org, employee, day(date), "08:00", 480);
			}
			// 72 hours and a minute so far; the next full day ends at 80 hours and a minute.
			const fortnight = await warned(employee, day(11), "08:00", 480);
			expect(fortnight.map(([restriction, limit]) => [restriction, limit])).toEqual([
				["max_14_day_hours", 4800],
			]);
		});

		it("names the monthly average from one recorded minute more, without the hours (#2118)", async () => {
			const employee = await limited("month");
			await admin.query(
				`insert into employee_employment_history
				 (employee_id, organization_id, valid_from, valid_from_date, contract_type,
				  weekly_contract_minutes, employment_profile, review_state, created_by, updated_at)
				 values ($1, $2, '2026-01-01', '2026-01-01', 'fixed', 1200, 'regular', 'confirmed', $3, now())`,
				[employee.employeeId, org.id, owner.userId],
			);
			// March has 31 days: 20 hours a week are 88 hours 34 minutes and some seconds in it.
			for (const date of [1, 2, 3, 8, 9, 10, 15, 16, 22, 23]) {
				await seed.work(org, employee, day(date), "08:00", 480);
			}
			expect(await warned(employee, day(25), "08:00", 514)).toEqual(
				// 8 hours 34 minutes are past the day's limit alone.
				[DAILY],
			);
			const warnings = await restrictionsOf(
				employee,
				...(await seed
					.work(org, employee, day(30), "08:00", 1)
					.then((work) => [work, [work.id]] as const)),
			);
			expect(warnings).toEqual([
				{
					type: "work_restriction",
					restriction: "monthly_average",
					message:
						"This work conflicts with a work restriction: no more than the contractual weekly hours on monthly average.",
					actualValue: 1,
					limitValue: 0,
					severity: "warning",
				},
			]);
			expect(JSON.stringify(warnings)).not.toMatch(REVEALING);
			// The next month starts anew.
			expect(await warned(employee, "2027-04-01", "08:00", 60)).toEqual([]);
		});

		it("warns nobody outside the period or after the record is voided", async () => {
			const employee = await limited("outside");
			expect(await warned(employee, "2027-04-22", "08:00", 600)).toEqual([]);
			await admin.query(
				"update employee_maternity_protection set voided_at = now(), voided_by = $2 where employee_id = $1",
				[employee.employeeId, owner.userId],
			);
			expect(await warned(employee, day(2), "08:00", 600)).toEqual([]);
		});
	});
});
