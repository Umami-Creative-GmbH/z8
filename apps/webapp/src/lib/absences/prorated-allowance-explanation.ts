/**
 * Plain-language explanations of a vacation allowance (#1104 rule 12, #1111): why it is
 * prorated, and how much vacation is overdrawn. Terms are defined in `./CONTEXT.md`.
 *
 * Pure and client-safe: pass `t` from `useTranslate()` or `getTranslate()`. The keys live in the
 * `common` namespace, so every route that shows a balance can render them.
 */

import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import type {
	AccrualFloorPeriod,
	ProratedAllowance,
	ProratedEmployment,
	WorkingWeekConversion,
	YouthMinimum,
} from "./prorated-allowance";

type Translate = (
	key: string,
	defaultValue: string,
	params?: Record<string, string | number>,
) => string;

/**
 * "8 of 30 days, prorated: started 1 Oct 2026, 3 full employment months". Null when the full
 * allowance applies, since then there is nothing to explain.
 */
export function explainVacationAllowance(input: {
	allowance: ProratedAllowance;
	/** The vacation year of the allowance. */
	year: number;
	locale: string;
	t: Translate;
}): string | null {
	const { allowance, t } = input;
	const { reason } = allowance;
	const conversion = allowance.workingWeek
		? explainWorkingWeek(allowance.workingWeek, input.locale, t)
		: null;
	const youth = allowance.statutoryMinimum?.youth;
	// The statutory minimum raised an accrual policy's monthly accrual (#2136): the youth minimum
	// where it is the larger, otherwise the policy's statutory minimum, both over the German
	// designations the floor credits by the read date.
	const effective = allowance.statutoryMinimum;
	if (allowance.accrualFloorDays !== undefined && allowance.accrualFloorRaisedFrom !== undefined) {
		const floorBasis = allowance.accrualFloorBasis;
		const floorYouth = floorBasis ? floorBasis.youth : youth;
		const youthBinds = floorBasis
			? floorBasis.youth !== null
			: youth != null && effective != null && effective.days > effective.policyDays;
		// A year only partly German-designated names those dates; the youth minimum dates its own.
		const germanPeriods = floorBasis?.germanPeriods;
		const policyMinimum = germanPeriods
			? t(
					"common.vacationAllowance.policyStatutoryMinimumDated",
					"the policy's statutory minimum (§ 3 BUrlG) on the German-designated dates {periods}: {days} days",
					{
						periods: germanPeriods
							.map((period) =>
								t("common.vacationAllowance.datePeriod", "{start} to {end}", {
									start: formatPlainDate(
										parsePlainDate(period.startDate),
										input.locale,
										"dateMedium",
									),
									end: formatPlainDate(parsePlainDate(period.endDate), input.locale, "dateMedium"),
								}),
							)
							.join(", "),
						days: floorBasis.germanDays,
					},
				)
			: t(
					"common.vacationAllowance.policyStatutoryMinimum",
					"the policy's statutory minimum (§ 3 BUrlG): {days} days",
					{ days: floorBasis?.germanDays ?? effective?.policyDays ?? allowance.accrualFloorDays },
				);
		return explainAccrualFloor({
			floor: allowance.accrualFloorDays,
			accrued: allowance.accrualFloorRaisedFrom,
			prorated: floorBasis?.prorated ?? false,
			basis: floorBasis?.bindingPeriods
				? explainBindingPeriods(floorBasis.bindingPeriods, floorBasis.germanDays, input.locale, t)
				: floorYouth && youthBinds
					? explainYouthMinimum(floorYouth, input.locale, t)
					: policyMinimum,
			t,
		});
	}
	// Only when it raised the allowance; never the birth date (#2135).
	const youthMinimum = youth?.raisedAllowance ? explainYouthMinimum(youth, input.locale, t) : null;
	if (reason.kind === "none") {
		// The youth minimum replaces the policy allowance, so its conversion is the one that matters.
		const details = youthMinimum ?? conversion;
		return details
			? t("common.vacationAllowance.convertedSummary", "{allowance} days: {conversion}", {
					allowance: allowance.days,
					conversion: details,
				})
			: null;
	}
	if (reason.kind === "not_employed") {
		return t(
			"common.vacationAllowance.notEmployed",
			"{allowance} of {fullAllowance} days: not employed in {year}",
			{ allowance: allowance.days, fullAllowance: allowance.fullAllowance, year: input.year },
		);
	}

	const parts = reason.employments.map((employment) =>
		explainEmployment(employment, input.locale, t),
	);
	if (reason.cappedAtFullAllowance) {
		parts.push(t("common.vacationAllowance.cappedAtFullAllowance", "capped at the full allowance"));
	}
	if (youthMinimum) parts.push(youthMinimum);
	else if (conversion) parts.push(conversion);
	return t(
		"common.vacationAllowance.proratedSummary",
		"{allowance} of {fullAllowance} days, prorated: {details}",
		{
			allowance: allowance.days,
			fullAllowance: allowance.fullAllowance,
			details: parts.join("; "),
		},
	);
}

/**
 * "30 reference days converted to 4 working days per week" (Absences ADR 0003), with the dates
 * of each working week when it changes during the year.
 */
function explainWorkingWeek(
	workingWeek: WorkingWeekConversion,
	locale: string,
	t: Translate,
): string {
	return t(
		"common.vacationAllowance.workingWeekConversion",
		"{reference} reference days converted to {weeks}",
		{
			reference: workingWeek.referenceAllowance,
			weeks: explainWeeks(workingWeek.periods, locale, t),
		},
	);
}

/**
 * "youth minimum (§ 19 Abs. 2 JArbSchG): 25 Werktage on 5 working days per week = 20.84 days"
 * (#2135). Werktage count a six-day week; the result is the converted youth minimum.
 */
function explainYouthMinimum(youth: YouthMinimum, locale: string, t: Translate): string {
	return t(
		"common.vacationAllowance.youthMinimum",
		"youth minimum (§ 19 Abs. 2 JArbSchG): {werktage} Werktage on {weeks} = {days} days",
		{
			werktage: youth.werktage,
			// Dated whenever only part of the employed year is German-designated.
			weeks: explainWeeks(youth.periods, locale, t, !youth.coversEmployedDates),
			days: youth.days,
		},
	);
}

/**
 * "25 days instead of the 11.67 days accrued: youth minimum (§ 19 Abs. 2 JArbSchG): …" (#2136):
 * the statutory floor of an accrual policy, or its share for the full employment months so far.
 */
function explainAccrualFloor(input: {
	floor: number;
	accrued: number;
	/** Employment proration reduced it: only the full employment months have arisen. */
	prorated: boolean;
	/** The binding minimum's own explanation: the youth minimum's, or the policy's. */
	basis: string;
	t: Translate;
}): string {
	const params = { days: input.floor, accrued: input.accrued, minimum: input.basis };
	return input.prorated
		? input.t(
				"common.vacationAllowance.accrualFloorShare",
				"{days} days instead of the {accrued} days accrued: the share for the full employment months of {minimum}",
				params,
			)
		: input.t(
				"common.vacationAllowance.accrualFloor",
				"{days} days instead of the {accrued} days accrued: {minimum}",
				params,
			);
}

/**
 * "youth minimum (§ 19 Abs. 2 JArbSchG) from 1 Jan 2026 to 30 Jun 2026: …; the policy's statutory
 * minimum (§ 3 BUrlG) from 1 Jul 2026 to 31 Dec 2026: 30 days a year; weighted over the year =
 * 27.5 days" (#2136): each period's binding minimum when it changes during the year.
 */
function explainBindingPeriods(
	periods: readonly AccrualFloorPeriod[],
	weightedDays: number,
	locale: string,
	t: Translate,
): string {
	const parts = periods.map((period) => {
		const dates = {
			start: formatPlainDate(parsePlainDate(period.startDate), locale, "dateMedium"),
			end: formatPlainDate(parsePlainDate(period.endDate), locale, "dateMedium"),
		};
		return period.binding === "youth"
			? t(
					"common.vacationAllowance.youthMinimumPeriod",
					"youth minimum (§ 19 Abs. 2 JArbSchG) from {start} to {end}: {werktage} Werktage on {week} = {days} days a year",
					{
						...dates,
						werktage: period.werktage ?? 0,
						week: workingDaysPerWeek(period.workingDaysPerWeek, t),
						days: period.days,
					},
				)
			: t(
					"common.vacationAllowance.policyMinimumPeriod",
					"the policy's statutory minimum (§ 3 BUrlG) from {start} to {end}: {days} days a year",
					{ ...dates, days: period.days },
				);
	});
	return t(
		"common.vacationAllowance.weightedMinimum",
		"{periods}; weighted over the year = {days} days",
		{ periods: parts.join("; "), days: weightedDays },
	);
}

/**
 * "4 working days per week", with the dates of each working week when it changes, or always with
 * `dated`.
 */
function explainWeeks(
	periods: WorkingWeekConversion["periods"],
	locale: string,
	t: Translate,
	dated = false,
): string {
	const [only, ...more] = periods;
	return only && more.length === 0 && !dated
		? workingDaysPerWeek(only.workingDaysPerWeek, t)
		: periods
				.map((period) =>
					t("common.vacationAllowance.workingWeekPeriod", "{week} from {start} to {end}", {
						week: workingDaysPerWeek(period.workingDaysPerWeek, t),
						start: formatPlainDate(parsePlainDate(period.startDate), locale, "dateMedium"),
						end: formatPlainDate(parsePlainDate(period.endDate), locale, "dateMedium"),
					}),
				)
				.join(", ");
}

function workingDaysPerWeek(days: number, t: Translate): string {
	return t(
		"common.vacationAllowance.workingDaysPerWeek",
		"{days, plural, one {# working day per week} other {# working days per week}}",
		{ days },
	);
}

function explainEmployment(employment: ProratedEmployment, locale: string, t: Translate): string {
	const parts: string[] = [];
	if (employment.startDate) {
		parts.push(
			t("common.vacationAllowance.started", "started {date}", {
				date: formatPlainDate(parsePlainDate(employment.startDate), locale, "dateMedium"),
			}),
		);
	}
	if (employment.lastWorkingDay) {
		parts.push(
			t("common.vacationAllowance.lastWorkingDay", "last working day {date}", {
				date: formatPlainDate(parsePlainDate(employment.lastWorkingDay), locale, "dateMedium"),
			}),
		);
	}
	parts.push(
		t(
			"common.vacationAllowance.employmentMonths",
			"{months, plural, one {# full employment month} other {# full employment months}}",
			{ months: employment.employmentMonths },
		),
	);
	if (employment.floorApplied) {
		parts.push(t("common.vacationAllowance.statutoryMinimumApplies", "statutory minimum applies"));
	}
	return parts.join(", ");
}

/** "2 days overdrawn": approved vacation beyond the balance. Null when nothing is overdrawn. */
export function explainOverdrawnVacation(input: {
	overdrawnDays: number;
	t: Translate;
}): string | null {
	if (input.overdrawnDays <= 0) return null;
	return input.t(
		"common.vacationAllowance.overdrawn",
		"{days, plural, one {# day overdrawn} other {# days overdrawn}}",
		{ days: input.overdrawnDays },
	);
}
