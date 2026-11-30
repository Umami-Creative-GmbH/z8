import { describe, expect, it } from "vitest";
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { type AnnualSundayJudgement, judgeAnnualFreeSundays, sundaysOfYear } from "./annual";
import type { SundayRestDayStatus } from "./days";

const TIERS = { warningThresholdPercent: 80, criticalThresholdPercent: 95 };

/** The first `count` Sundays of `year` worked, the rest free; every Sunday at `minimum`. */
function judgeWorked(year: number, count: number, minimum = 15) {
	const worked = new Set(
		sundaysOfYear(year)
			.slice(0, count)
			.map((sunday) => sunday.toString()),
	);
	return judgeAnnualFreeSundays({
		year,
		tiers: TIERS,
		sundayOn: (sunday) => ({
			minimum,
			status: worked.has(sunday.toString()) ? "worked" : "free",
		}),
	});
}

describe("sundaysOfYear", () => {
	it("lists 52 Sundays in 2026 and 53 in 2023", () => {
		expect(sundaysOfYear(2026)).toHaveLength(52);
		expect(sundaysOfYear(2026)[0]?.toString()).toBe("2026-01-04");
		expect(sundaysOfYear(2023)).toHaveLength(53);
		expect(sundaysOfYear(2023)[0]?.toString()).toBe("2023-01-01");
	});
});

describe("judgeAnnualFreeSundays", () => {
	it("stays quiet below the organization's warning tier", () => {
		// 52 Sundays, 15 must stay free: 37 may be worked. 29 / 37 = 78 %.
		const judgement = judgeWorked(2026, 29);
		expect(judgement?.severity).toBeNull();
		expect(judgement?.requiredFreeSundays).toBe(15);
		expect(judgement?.workableSundays).toBe(37);
	});

	it("warns at the organization's warning tier", () => {
		// 30 / 37 = 81 %.
		const judgement = judgeWorked(2026, 30);
		expect(judgement).toMatchObject({
			severity: "warning",
			tier: "warning",
			usedPercent: 81,
			workedSundays: 30,
			freeSundays: 22,
		});
	});

	it("keeps the organization's critical tier a warning while the minimum is still reachable", () => {
		// 36 / 37 = 97 %: 16 Sundays can still stay free.
		expect(judgeWorked(2026, 36)).toMatchObject({ tier: "critical", severity: "warning" });
		// 37 worked: exactly 15 free Sundays are left, the minimum is still reachable.
		expect(judgeWorked(2026, 37)).toMatchObject({ severity: "warning", freeSundays: 15 });
	});

	it("is critical once the minimum is unreachable even if every remaining Sunday stays free", () => {
		expect(judgeWorked(2026, 38)).toMatchObject({
			severity: "critical",
			tier: "exceeded",
			freeSundays: 14,
			requiredFreeSundays: 15,
		});
	});

	it("uses the year's own number of Sundays: 53 in 2023", () => {
		const judgement = judgeWorked(2023, 38);
		expect(judgement).toMatchObject({
			sundaysInYear: 53,
			requiredFreeSundays: 15,
			workableSundays: 38,
			severity: "warning",
		});
	});

	it("pro-rates a partial year per covered Sunday and rounds up once", () => {
		// Employed from 2026-07-01: the 26 Sundays 2026-07-05 … 2026-12-27 are covered.
		// 26 × 15 / 52 = 7.5 → 8 free Sundays.
		const judgement = judgeAnnualFreeSundays({
			year: 2026,
			tiers: TIERS,
			sundayOn: (sunday) =>
				comparePlainDates(sunday, parsePlainDate("2026-07-01")) < 0
					? null
					: { minimum: 15, status: "worked" },
		});
		expect(judgement).toMatchObject({
			coveredSundays: 26,
			requiredFreeSundays: 8,
			workableSundays: 18,
			workedSundays: 26,
			severity: "critical",
		});
	});

	it("applies each Sunday's own minimum, never one minimum to the whole year", () => {
		// The sum of each Sunday's minimum ÷ the year's Sundays, rounded up once: 4 Sundays at 15 and
		// 48 at 10 need (60 + 480) / 52 = 10.4 → 11 free Sundays (rounding each part would give 12).
		const sundays = sundaysOfYear(2026);
		const split = (atFifteen: number) =>
			judgeAnnualFreeSundays({
				year: 2026,
				tiers: TIERS,
				sundayOn: (sunday) => ({
					minimum: sundays.findIndex((s) => s.equals(sunday)) < atFifteen ? 15 : 10,
					status: "free",
				}),
			});
		expect(split(4)?.requiredFreeSundays).toBe(11);
		expect(split(26)?.requiredFreeSundays).toBe(13);
		expect(split(51)?.requiredFreeSundays).toBe(15);
	});

	it("lists the § 12 arrangements that lower a covered Sunday's minimum, in order", () => {
		const sundays = sundaysOfYear(2026);
		const judgement = judgeAnnualFreeSundays({
			year: 2026,
			tiers: TIERS,
			sundayOn: (sunday) => {
				const index = sundays.findIndex((s) => s.equals(sunday));
				// 20 Sundays at the baseline, 20 under the first arrangement, 12 under the second.
				if (index < 20) return { minimum: 15, status: "free" };
				return index < 40
					? { minimum: 10, arrangement: "TV 1", status: "free" }
					: { minimum: 8, arrangement: "TV 2", status: "free" };
			},
		});
		// (300 + 200 + 96) / 52 = 11.46.
		expect(judgement).toMatchObject({
			requiredFreeSundays: 12,
			arrangements: ["TV 1", "TV 2"],
		});
		expect(judgeWorked(2026, 30)?.arrangements).toEqual([]);
	});

	it("leaves out a year without covered Sundays", () => {
		expect(judgeAnnualFreeSundays({ year: 2026, tiers: TIERS, sundayOn: () => null })).toBeNull();
	});

	it("is provisional while unknown Sundays could still change it, with the evidence up to the first unknown Sunday", () => {
		const statuses = (unknownFrom: string, worked: number) => {
			const sundays = sundaysOfYear(2026);
			return (sunday: PlainDate): { minimum: number; status: SundayRestDayStatus } => ({
				minimum: 15,
				status:
					comparePlainDates(sunday, parsePlainDate(unknownFrom)) >= 0
						? "unknown"
						: sundays.findIndex((s) => s.equals(sunday)) < worked
							? "worked"
							: "free",
			});
		};
		const warning = judgeAnnualFreeSundays({
			year: 2026,
			tiers: TIERS,
			sundayOn: statuses("2026-11-01", 30),
		}) as AnnualSundayJudgement;
		expect(warning).toMatchObject({
			severity: "warning",
			provisional: true,
			unknownSundays: 9,
			evidence: { start: "2026-01-01", endExclusive: "2026-11-01" },
		});
		// Unknown Sundays count as possibly free: 38 worked is unreachable whatever they hold, so
		// the critical finding is definite.
		const critical = judgeAnnualFreeSundays({
			year: 2026,
			tiers: TIERS,
			sundayOn: statuses("2026-11-01", 38),
		});
		expect(critical).toMatchObject({ severity: "critical", provisional: false });
		// No unknown Sunday: the whole year is evidence.
		expect(judgeWorked(2026, 30)).toMatchObject({
			provisional: false,
			evidence: { start: "2026-01-01", endExclusive: "2027-01-01" },
		});
	});
});
