/**
 * The additional leave for severe disability (§ 208 SGB IX, #2139, spec #2062): one working week
 * a leave year for the dates on which a recognised severe disability, the employment and a
 * vacation policy designated for German leave rules all hold. Terms are defined in
 * `../CONTEXT.md`.
 *
 * Pure and client-safe; the balance store derives it at read time from the records.
 */

import { Temporal } from "temporal-polyfill";
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	type EmploymentStint,
	employmentMonthEnd,
	employmentsInYear,
	FIRST_WORKING_WEEK_YEAR,
	REFERENCE_WORKING_DAYS_PER_WEEK,
	resolveVacationAllowance,
	roundHalfDayUp,
	yearShare,
} from "../prorated-allowance";
import type { SevereDisabilityPeriodDates } from "./dates";

/** One working week, stated for the five-day reference week. */
export const ADDITIONAL_LEAVE_REFERENCE_DAYS = REFERENCE_WORKING_DAYS_PER_WEEK;

const MONTHS_PER_YEAR = 12;

/** Calendar dates, `YYYY-MM-DD`, first and last day inclusive. */
export interface DateSpan {
	startDate: string;
	endDate: string;
}

/** A period of the year with the same working days per week. */
export interface WorkingWeekSpan extends DateSpan {
	workingDaysPerWeek: number;
}

/** How the additional leave of a year came about. */
export type AdditionalLeaveRule =
	/** The status held all year: prorated once like the basic allowance for part-year employment. */
	| "status_all_year"
	/** The status held for part of the year (§ 208 Abs. 2): 1/12 per full month of status. */
	| "status_part_year";

export interface AdditionalLeave {
	/**
	 * The days of additional leave the year grants: as derived, less any days HR states were already
	 * granted (#2140), never below 0.
	 */
	days: number;
	rule: AdditionalLeaveRule;
	/**
	 * The days HR stated the year's custom allowance or adjustments already include; absent for 0.
	 * Shown only to holders of the severe disability permission (`additionalLeaveView`).
	 */
	alreadyGrantedDays?: number;
	/** For a viewer without the permission: some days were already granted, amount withheld. */
	partlyAlreadyGranted?: true;
}

/**
 * The derived additional leave less the days HR states were already granted (#2140), never below
 * 0, in hundredths. The one net-entitlement step for open years (the balance) and committed years
 * (#2141's review). Only HR's stated amount counts; without one the leave is unchanged.
 */
export function withoutAlreadyGranted<T extends AdditionalLeave>(
	leave: T,
	alreadyGrantedDays: number,
): T {
	if (!(alreadyGrantedDays > 0)) return leave;
	return {
		...leave,
		days: Math.max(0, Math.round((leave.days - alreadyGrantedDays) * 100) / 100),
		alreadyGrantedDays,
	};
}

/** The additional leave of a year with the dates it was earned on. */
export interface DerivedAdditionalLeave extends AdditionalLeave {
	/**
	 * The dates that earned it, oldest first: with the status all year, the German-designated
	 * employed dates; otherwise the full months counted. Empty when no full month was counted.
	 */
	qualifyingDates: DateSpan[];
}

/**
 * The additional leave as the balance store keeps it: with the German-designated vacation policy
 * it was earned under (the one in effect on its last qualifying date), which keeps its German
 * protection after a policy change (ADR 0006). Never shown; viewers get `AdditionalLeave`.
 */
export interface AdditionalLeaveEntitlement extends DerivedAdditionalLeave {
	earningPolicyId: string | null;
}

/**
 * The additional leave of a leave year, or null when none applies: before 2026, or without a
 * date on which the status, the employment and a German-designated policy period all hold.
 *
 * - Status on every day of the year, and every employed date German-designated: one working week
 *   (5 days × working days per week ÷ 5, weighted like the reference allowance), prorated once for
 *   part-year employment exactly like the prorated allowance, including the full amount after the
 *   waiting period.
 * - Otherwise (§ 208 Abs. 2): each full month in which status, employment and designation hold,
 *   counted from the later of their starts like an employment month, gives 1/12 of the working
 *   week over that month's dates. The months are summed before rounding once: a fraction of ½ day
 *   or more becomes a whole day, a smaller one is kept to two decimals. It is not reduced again for
 *   part-year employment.
 */
export function additionalLeaveForYear(input: {
	year: number;
	statusPeriods: readonly SevereDisabilityPeriodDates[];
	employments: readonly EmploymentStint[];
	/** The dates under a vacation policy period designated for German leave rules. */
	germanDates: readonly DateSpan[];
	/** The employee's working days per week over the year; five days where absent. */
	workingWeeks?: readonly WorkingWeekSpan[];
}): DerivedAdditionalLeave | null {
	if (input.year < FIRST_WORKING_WEEK_YEAR) return null;
	const yearStart = Temporal.PlainDate.from({ year: input.year, month: 1, day: 1 });
	const yearEnd = Temporal.PlainDate.from({ year: input.year, month: 12, day: 31 });
	const year: Range = [yearStart, yearEnd];

	const status = clipAll(input.statusPeriods.map(statusRange), year);
	const employed = clipAll(
		employmentsInYear(input.employments, input.year).map((employment) => [
			employment.startDate ?? yearStart,
			employment.lastWorkingDay ?? yearEnd,
		]),
		year,
	);
	const german = clipAll(input.germanDates.map(spanRange), year);
	const eligible = intersectAll(intersectAll(status, employed), german);
	if (eligible.length === 0) return null;

	const weeks = input.workingWeeks ?? [];
	const statusAllYear = covers(status, year) && covers(german, employed);
	if (statusAllYear) {
		const allowance = resolveVacationAllowance({
			policy: {
				defaultAnnualDays: String(ADDITIONAL_LEAVE_REFERENCE_DAYS),
				statutoryMinimumDays: String(ADDITIONAL_LEAVE_REFERENCE_DAYS),
				accrualType: "annual",
				// Always prorated, whatever the employee's policy says: statutory proration for
				// part-year employment (§ 5 BUrlG) applies to § 208 leave regardless of the policy's
				// own proration switch. Deliberate, not an oversight.
				prorateInStartAndExitYear: true,
				allowanceRates: ratesOver(weeks, year).map((week) => ({
					...week,
					referenceAnnualDays: ADDITIONAL_LEAVE_REFERENCE_DAYS,
					referenceStatutoryMinimumDays: ADDITIONAL_LEAVE_REFERENCE_DAYS,
				})),
			},
			employments: input.employments,
			year: input.year,
		});
		return {
			days: allowance.days,
			rule: "status_all_year",
			qualifyingDates: eligible.map(toSpan),
		};
	}

	let days = 0;
	const qualifying: Range[] = [];
	for (const [from, through] of eligible) {
		let counted: PlainDate | null = null;
		for (let months = 1; ; months++) {
			const monthEnd = employmentMonthEnd(from, months);
			if (comparePlainDates(monthEnd, through) > 0) break;
			const monthStart =
				months === 1 ? from : employmentMonthEnd(from, months - 1).add({ days: 1 });
			days += workingWeekOver(weeks, [monthStart, monthEnd]) / MONTHS_PER_YEAR;
			counted = monthEnd;
		}
		if (counted) qualifying.push([from, counted]);
	}
	return {
		days: roundHalfDayUp(days),
		rule: "status_part_year",
		qualifyingDates: qualifying.map(toSpan),
	};
}

function toSpan([from, through]: Range): DateSpan {
	return { startDate: from.toString(), endDate: through.toString() };
}

type Range = readonly [from: PlainDate, through: PlainDate];

function statusRange(period: SevereDisabilityPeriodDates): Range {
	return [period.validFrom, period.validUntil ?? Temporal.PlainDate.from("9999-12-31")];
}

function spanRange(span: DateSpan): Range {
	return [parsePlainDate(span.startDate), parsePlainDate(span.endDate)];
}

function intersect(left: Range, right: Range): Range | null {
	const from = comparePlainDates(left[0], right[0]) >= 0 ? left[0] : right[0];
	const through = comparePlainDates(left[1], right[1]) <= 0 ? left[1] : right[1];
	return comparePlainDates(from, through) <= 0 ? [from, through] : null;
}

/** The ranges clipped to `to`, oldest first, with adjoining or overlapping ranges joined. */
function clipAll(ranges: readonly Range[], to: Range): Range[] {
	const clipped = ranges
		.map((range) => intersect(range, to))
		.filter((range) => range !== null)
		.toSorted((left, right) => comparePlainDates(left[0], right[0]));
	const merged: Array<[PlainDate, PlainDate]> = [];
	for (const [from, through] of clipped) {
		const last = merged.at(-1);
		if (last && comparePlainDates(from, last[1].add({ days: 1 })) <= 0) {
			if (comparePlainDates(through, last[1]) > 0) last[1] = through;
		} else {
			merged.push([from, through]);
		}
	}
	return merged;
}

function intersectAll(left: readonly Range[], right: readonly Range[]): Range[] {
	return clipAll(
		left.flatMap((a) => right.map((b) => intersect(a, b)).filter((range) => range !== null)),
		[Temporal.PlainDate.from("0001-01-01"), Temporal.PlainDate.from("9999-12-31")],
	);
}

/** Whether `ranges` include every date of `target`. */
function covers(ranges: readonly Range[], target: Range | readonly Range[]): boolean {
	const targets = isRange(target) ? [target] : target;
	return targets.every((wanted) =>
		ranges.some(
			(range) =>
				comparePlainDates(range[0], wanted[0]) <= 0 && comparePlainDates(range[1], wanted[1]) >= 0,
		),
	);
}

function isRange(value: Range | readonly Range[]): value is Range {
	return value.length === 2 && value[0] instanceof Temporal.PlainDate;
}

/** The working weeks clipped to `range`; the five-day week where none is known. */
function ratesOver(weeks: readonly WorkingWeekSpan[], range: Range): WorkingWeekSpan[] {
	const clipped = weeks.flatMap((week) => {
		const span = intersect(spanRange(week), range);
		return span
			? [
					{
						startDate: span[0].toString(),
						endDate: span[1].toString(),
						workingDaysPerWeek: week.workingDaysPerWeek,
					},
				]
			: [];
	});
	return clipped.length
		? clipped
		: [
				{
					startDate: range[0].toString(),
					endDate: range[1].toString(),
					workingDaysPerWeek: REFERENCE_WORKING_DAYS_PER_WEEK,
				},
			];
}

/**
 * One working week over the dates of `range`: 5 days × working days per week ÷ 5, each date
 * weighted by `yearShare` and normalized over the dates with a known week (Absences ADR 0003).
 */
function workingWeekOver(weeks: readonly WorkingWeekSpan[], range: Range): number {
	let weight = 0;
	let days = 0;
	for (const week of ratesOver(weeks, range)) {
		const share = yearShare(
			parsePlainDate(week.startDate),
			parsePlainDate(week.endDate).add({ days: 1 }),
		);
		weight += share;
		days +=
			((ADDITIONAL_LEAVE_REFERENCE_DAYS * week.workingDaysPerWeek) /
				REFERENCE_WORKING_DAYS_PER_WEEK) *
			share;
	}
	return weight === 0 ? 0 : days / weight;
}
