/**
 * The § 3 ArbZG working-time average (#2128, spec #2060): eight hours per Werktag on average over
 * a rolling window of whole weeks ending on an ISO week's Sunday. Pure: the monitor loads the day
 * facts, this judges one window.
 */
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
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
	/**
	 * Recorded work of this day cannot be allocated to days by the payroll credit rule (stored
	 * minutes that disagree with the interval); `workedMinutes` leaves it out.
	 */
	readonly unresolvable: boolean;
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
	 * A counted day holds recorded work the payroll credit rule cannot allocate to days: the window
	 * is not judged until the records are corrected.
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
 * (executive-exempt, a minor), or an approved full-day absence. A full-day absence stays neutral
 * with completed work on it (spec #2060, Decision 2), unlike in the on-call reference period
 * (`on-call/reference-period.ts`): a few logged minutes must not add a whole Werktag's allowance. A
 * half day off is no full-day absence: its Werktag and its work count.
 */
function isNeutral(day: ArbzgWorkingTimeDay): boolean {
	return !day.employed || !day.arbzgApplies || day.approvedAbsence === "full_day";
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

/**
 * An employee stint on the window's first day, and no gap before a later employee day: a rehired
 * employee's history starts over, so a gap is insufficient history instead of an average over the
 * few days around it. The days after a departure are no gap; they are neutral.
 */
function employmentCoversWindow(
	days: ArbzgWorkingTimeInput["days"],
	start: PlainDate,
	end: PlainDate,
): boolean {
	if (!days.get(start.toString())?.employed) return false;
	let departed = false;
	for (let day = start; day.until(end).sign >= 0; day = day.add({ days: 1 })) {
		if (!days.get(day.toString())?.employed) departed = true;
		else if (departed) return false;
	}
	return true;
}

export function judgeArbzgWorkingTimeWindow(input: ArbzgWorkingTimeInput): ArbzgWorkingTimeResult {
	const window = arbzgWorkingTimeWindowOf(input);
	const start = parsePlainDate(window.windowStart);
	const end = parsePlainDate(window.windowEnd);

	if (!employmentCoversWindow(input.days, start, end)) {
		return { ...window, status: "insufficient_history" };
	}

	let workedMinutes = 0;
	let eligibleDays = 0;
	const daysAboveAverage: ArbzgWorkingTimeDayAbove[] = [];
	for (let day = start; day.until(end).sign >= 0; day = day.add({ days: 1 })) {
		const facts = input.days.get(day.toString());
		if (!facts || isNeutral(facts)) continue;
		if (facts.unresolvable) return { ...window, status: "unresolvable_records" };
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
