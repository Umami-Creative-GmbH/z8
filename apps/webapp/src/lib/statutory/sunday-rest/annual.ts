/**
 * The annual free-Sunday minimum (§ 11 Abs. 1 ArbZG, #2123), pure: per employee and calendar
 * year, how many Sundays must stay free and whether that is still reachable.
 *
 * Only **covered** Sundays count, on which the employee is an adult employee under the ArbZG
 * (employed, not an External Contractor, not `executive_exempt`, not a minor). Each covered Sunday
 * carries the minimum that applies on it, and the year requires
 * `ceil(Σ minimum(covered Sunday) ÷ Sundays in the year)` free Sundays, rounded once: a full year at
 * the statutory 15 requires 15, half a year 8 (7.5 rounded up), and a minimum that changes mid-year
 * (a § 12 collective arrangement, #2125) never reaches back to Sundays before it took effect.
 *
 * Severity: **critical** once the minimum is unreachable even if every Sunday not known to be
 * worked stays free; **warning** at the organization's warning tiers of the Sundays that may be
 * worked (covered − required); nothing below them. An unknown Sunday (no roster yet) counts as
 * possibly free, so it can make a warning **provisional** but never lowers a severity.
 */
import { comparePlainDates, type PlainDate } from "@/lib/datetime/temporal-core";
import { Temporal } from "temporal-polyfill";
import {
	classifyStatutoryUsage,
	type StatutorySeverity,
	type StatutoryUsageTier,
} from "../finding";
import type { StatutoryPreferences } from "../preferences";
import type { SundayRestDayStatus } from "./days";

/** A covered Sunday: the minimum in force on it and what the employee did. */
export interface CoveredSunday {
	/** Free Sundays per calendar year that apply on this Sunday; null when no baseline exists. */
	readonly minimum: number | null;
	/** The § 12 ArbZG collective arrangement that lowers the minimum on it (#2125), by reference. */
	readonly arrangement?: string | null;
	readonly status: SundayRestDayStatus;
}

export interface AnnualSundayJudgement {
	readonly year: number;
	readonly sundaysInYear: number;
	readonly coveredSundays: number;
	readonly requiredFreeSundays: number;
	/** Covered Sundays that may be worked while the minimum stays reachable. */
	readonly workableSundays: number;
	readonly workedSundays: number;
	readonly unknownSundays: number;
	readonly freeSundays: number;
	readonly worked: readonly PlainDate[];
	readonly unknown: readonly PlainDate[];
	/** The references of the arrangements that lower a covered Sunday's minimum, in order. */
	readonly arrangements: readonly string[];
	readonly tier: StatutoryUsageTier;
	readonly usedPercent: number;
	/** Null below the warning tier: no finding. */
	readonly severity: Extract<StatutorySeverity, "warning" | "critical"> | null;
	/** True while unknown Sundays could still raise the severity. */
	readonly provisional: boolean;
	/** The plain dates `[start, endExclusive)` the judgement knows: up to the first unknown Sunday. */
	readonly evidence: { readonly start: string; readonly endExclusive: string };
}

/** Every Sunday of the calendar year, in order. */
export function sundaysOfYear(year: number): PlainDate[] {
	const first = Temporal.PlainDate.from({ year, month: 1, day: 1 });
	const sundays: PlainDate[] = [];
	for (let day = first.add({ days: (7 - first.dayOfWeek) % 7 }); day.year === year;) {
		sundays.push(day);
		day = day.add({ days: 7 });
	}
	return sundays;
}

export function judgeAnnualFreeSundays(input: {
	readonly year: number;
	/** The covered Sunday on this date, or null when the employee is not covered on it. */
	readonly sundayOn: (sunday: PlainDate) => CoveredSunday | null;
	readonly tiers: Pick<
		StatutoryPreferences,
		"warningThresholdPercent" | "criticalThresholdPercent"
	>;
}): AnnualSundayJudgement | null {
	const sundays = sundaysOfYear(input.year);
	let covered = 0;
	let minimumSum = 0;
	const worked: PlainDate[] = [];
	const unknown: PlainDate[] = [];
	const arrangements = new Set<string>();
	for (const sunday of sundays) {
		const judged = input.sundayOn(sunday);
		if (!judged) continue;
		covered += 1;
		minimumSum += judged.minimum ?? 0;
		if (judged.arrangement) arrangements.add(judged.arrangement);
		if (judged.status === "worked") worked.push(sunday);
		if (judged.status === "unknown") unknown.push(sunday);
	}
	if (covered === 0) return null;

	// Integer ceiling: rounded once, after summing every covered Sunday's share.
	const required = Math.floor((minimumSum + sundays.length - 1) / sundays.length);
	const workable = covered - required;
	const { tier, usedPercent } = classifyStatutoryUsage(
		{ used: worked.length, limit: workable },
		input.tiers,
	);
	const severity = tier === "exceeded" ? "critical" : tier === "ok" ? null : "warning";
	const yearStart = Temporal.PlainDate.from({ year: input.year, month: 1, day: 1 });
	const firstUnknown = unknown.toSorted(comparePlainDates)[0];
	return {
		year: input.year,
		sundaysInYear: sundays.length,
		coveredSundays: covered,
		requiredFreeSundays: required,
		workableSundays: workable,
		workedSundays: worked.length,
		unknownSundays: unknown.length,
		freeSundays: covered - worked.length - unknown.length,
		worked,
		unknown,
		arrangements: [...arrangements],
		tier,
		usedPercent,
		severity,
		provisional: unknown.length > 0 && tier !== "exceeded",
		evidence: {
			start: yearStart.toString(),
			endExclusive: (firstUnknown ?? yearStart.add({ years: 1 })).toString(),
		},
	};
}
