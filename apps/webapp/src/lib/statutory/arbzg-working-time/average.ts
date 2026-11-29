/**
 * The § 3 ArbZG working-time average (#2128, spec #2060): eight hours per Werktag on average over
 * a rolling window of whole weeks ending on an ISO week's Sunday. Pure: the monitor loads the day
 * facts, this judges one window.
 */
import type { PlainDate } from "@/lib/datetime/temporal-core";
import { isoWeekKey } from "../working-student/weeks";

/**
 * The rule that chose the window length: `standard` (§ 3, 24 weeks) or `night_worker` (§ 6 Abs. 2,
 * 4 weeks, #2129). A § 7 deviation (#2130) changes the lengths of both rules, not the rule.
 */
export type ArbzgWorkingTimeRule = "standard" | "night_worker";

export type ArbzgAbsence = "none" | "partial_day" | "full_day";

/** One employee-local day of the window. */
export interface ArbzgWorkingTimeDay {
	readonly date: string;
	/** Inside an active employee stint (not a contractor stint, not before or after employment). */
	readonly employed: boolean;
	/** The ArbZG applies to the employee that day: standard scope, an adult. */
	readonly arbzgApplies: boolean;
	/** An assigned public holiday. */
	readonly publicHoliday: boolean;
	/**
	 * Approved absence that releases work (vacation, sickness, unpaid or parental leave…): none,
	 * a morning or afternoon half (`partial_day`), or the whole day.
	 */
	readonly approvedAbsence: ArbzgAbsence;
	/** Completed work, breaks excluded, allocated to this day by the payroll rule. */
	readonly workedMinutes: number;
}

export interface ArbzgWorkingTimeDayAbove {
	readonly date: string;
	readonly workedMinutes: number;
	/** Minutes above the daily average. */
	readonly excessMinutes: number;
}

interface ArbzgWorkingTimeWindow {
	/** ISO week the window ends with, e.g. `2026-W48`. */
	readonly subjectKey: string;
	readonly rule: ArbzgWorkingTimeRule;
	readonly windowWeeks: number;
	/** First day of the window (a Monday). */
	readonly windowStart: string;
	/** Last day of the window (the judged week's Sunday), inclusive. */
	readonly windowEnd: string;
}

export type ArbzgWorkingTimeResult =
	| (ArbzgWorkingTimeWindow & { readonly status: "insufficient_history" })
	/**
	 * Recorded work the payroll credit rule cannot allocate to days (stored minutes that disagree
	 * with the interval): the window is not judged until the records are corrected.
	 */
	| (ArbzgWorkingTimeWindow & { readonly status: "unresolvable_records" })
	| (ArbzgWorkingTimeWindow & {
			readonly status: "judged";
			readonly workedMinutes: number;
			readonly eligibleDays: number;
			/** `averageDailyMinutes × eligibleDays`, unrounded. */
			readonly limitMinutes: number;
			readonly averageDailyMinutes: number;
			/** True only when `workedMinutes` is greater than `limitMinutes`. */
			readonly exceeded: boolean;
			/** Every counted day above the daily average, in date order. */
			readonly daysAboveAverage: readonly ArbzgWorkingTimeDayAbove[];
	  });

export interface ArbzgWorkingTimeInput {
	/** Monday of the judged ISO week. */
	readonly weekStart: PlainDate;
	readonly windowWeeks: number;
	/** The statutory baseline: 480 minutes per Werktag. */
	readonly averageDailyMinutes: number;
	readonly rule: ArbzgWorkingTimeRule;
	/** Facts for the window's days by date; a missing day counts as outside employment. */
	readonly days: ReadonlyMap<string, ArbzgWorkingTimeDay>;
}

/**
 * A neutral day counts in neither total: outside an active employee stint, outside the ArbZG
 * (executive-exempt, a minor), or an approved full-day absence on which no work was done. Only lost
 * work is left out, as in the on-call reference period (`on-call/reference-period.ts`): an absence
 * day with completed work counts like any other day. A half day off is no full-day absence: its
 * Werktag counts even without work.
 */
function isNeutral(day: ArbzgWorkingTimeDay): boolean {
	return (
		!day.employed ||
		!day.arbzgApplies ||
		(day.approvedAbsence === "full_day" && day.workedMinutes === 0)
	);
}

/** The window of whole weeks ending on the judged week's Sunday. */
export function arbzgWorkingTimeWindowOf(
	input: Pick<ArbzgWorkingTimeInput, "weekStart" | "windowWeeks" | "rule">,
): ArbzgWorkingTimeWindow {
	return {
		subjectKey: isoWeekKey(input.weekStart),
		rule: input.rule,
		windowWeeks: input.windowWeeks,
		windowStart: input.weekStart.subtract({ weeks: input.windowWeeks - 1 }).toString(),
		windowEnd: input.weekStart.add({ days: 6 }).toString(),
	};
}

export function judgeArbzgWorkingTimeWindow(input: ArbzgWorkingTimeInput): ArbzgWorkingTimeResult {
	const start = input.weekStart.subtract({ weeks: input.windowWeeks - 1 });
	const end = input.weekStart.add({ days: 6 });
	const window = arbzgWorkingTimeWindowOf(input);

	// A week is judged only once the employment covers the whole window: an employee stint on its
	// first day. Later gaps between stints are neutral days.
	if (!input.days.get(window.windowStart)?.employed) {
		return { ...window, status: "insufficient_history" };
	}

	let workedMinutes = 0;
	let eligibleDays = 0;
	const daysAboveAverage: ArbzgWorkingTimeDayAbove[] = [];
	for (let day = start; day.until(end).sign >= 0; day = day.add({ days: 1 })) {
		const facts = input.days.get(day.toString());
		if (!facts || isNeutral(facts)) continue;
		workedMinutes += facts.workedMinutes;
		// A Werktag is Monday to Saturday, a normally free Saturday included, but no assigned public
		// holiday. Work on Sundays and holidays still counts above.
		if (day.dayOfWeek <= 6 && !facts.publicHoliday) eligibleDays += 1;
		if (facts.workedMinutes > input.averageDailyMinutes) {
			daysAboveAverage.push({
				date: facts.date,
				workedMinutes: facts.workedMinutes,
				excessMinutes: facts.workedMinutes - input.averageDailyMinutes,
			});
		}
	}
	const limitMinutes = input.averageDailyMinutes * eligibleDays;
	return {
		...window,
		status: "judged",
		workedMinutes,
		eligibleDays,
		limitMinutes,
		averageDailyMinutes: input.averageDailyMinutes,
		exceeded: workedMinutes > limitMinutes,
		daysAboveAverage,
	};
}
