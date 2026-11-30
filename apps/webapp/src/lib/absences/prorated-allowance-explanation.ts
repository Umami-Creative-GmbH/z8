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
	ProratedAllowance,
	ProratedEmployment,
	StatutoryFloor,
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
	// Only when it raised the allowance; never the birth date (#2135).
	const youthMinimum = youth?.raisedAllowance ? explainYouthMinimum(youth, input.locale, t) : null;
	if (reason.kind === "none") {
		// The youth minimum replaces the policy allowance, so its conversion is the one that matters.
		const raisedCustom =
			allowance.customAllowanceDays !== undefined && allowance.statutoryFloor
				? explainRaisedCustomAllowance(
						allowance.customAllowanceDays,
						allowance.statutoryFloor,
						youth ? { text: explainYouthMinimum(youth, input.locale, t), days: youth.days } : null,
						t,
					)
				: null;
		const details = raisedCustom ?? youthMinimum ?? conversion;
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
 * "custom allowance of 5 days raised to the youth minimum (§ 19 Abs. 2 JArbSchG): … = 25 days,
 * prorated 25 × 3/12 = 6.25 days" (#2137): the binding minimum's legal basis and annual amount,
 * then the proration of a part year.
 */
function explainRaisedCustomAllowance(
	custom: number,
	floor: StatutoryFloor,
	/** The youth minimum's conversion and its weighted days. */
	youthMinimum: { text: string; days: number } | null,
	t: Translate,
): string {
	const minimum =
		floor.basis === "youth_minimum" && youthMinimum
			? // A capped rehire keeps a whole minimum above the weighted youth minimum: say so.
				!floor.proration && floor.days !== youthMinimum.days
				? t(
						"common.vacationAllowance.minimumRetained",
						"{minimum}, the year keeps the full minimum of {days} days",
						{ minimum: youthMinimum.text, days: floor.days },
					)
				: youthMinimum.text
			: t(
					"common.vacationAllowance.policyStatutoryMinimum",
					"statutory minimum (§ 3 BUrlG, vacation policy) = {days} days",
					// The whole minimum the year keeps, which a capped rehire can raise above the
					// weighted annual minimum; the annual minimum is what a proration starts from.
					{ days: floor.proration ? floor.annualDays : floor.days },
				);
	const raised = t(
		"common.vacationAllowance.customAllowanceRaised",
		"custom allowance of {custom} days raised to the {minimum}",
		{ custom, minimum },
	);
	if (!floor.proration) return raised;
	const { employmentMonths, exactDays } = floor.proration;
	// "= 7.5, rounded up to 8 days (§ 5 Abs. 2 BUrlG)" when the half-day rule rounded the share.
	const result =
		exactDays === undefined
			? t("common.vacationAllowance.minimumProratedResult", "{days} days", { days: floor.days })
			: t(
					"common.vacationAllowance.minimumProratedHalfDay",
					"{exact}, rounded up to {days} days (§ 5 Abs. 2 BUrlG)",
					{ exact: exactDays, days: floor.days },
				);
	const proration =
		floor.proration.employments === 1
			? t(
					"common.vacationAllowance.minimumProrated",
					"prorated {annual} × {months}/12 = {result}",
					{ annual: floor.annualDays, months: employmentMonths, result },
				)
			: t(
					"common.vacationAllowance.minimumProratedEmployments",
					"prorated over {employments} employments = {result}",
					{ employments: floor.proration.employments, result },
				);
	return `${raised}, ${proration}`;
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

/**
 * For HR only (#2137): the youth minimum could not be assessed because no birthday is recorded.
 * Null when it was assessed or does not apply. Never shown to the employee.
 */
export function explainYouthMinimumAssessment(input: {
	allowance: ProratedAllowance;
	t: Translate;
}): string | null {
	if (!input.allowance.statutoryMinimum?.youthNotAssessed) return null;
	return input.t(
		"common.vacationAllowance.youthMinimumNotAssessed",
		"Youth minimum (§ 19 Abs. 2 JArbSchG) not assessed: no birthday is recorded. Add it if the employee may be under 18.",
	);
}

/**
 * The warning beside a custom allowance below the year's statutory floor (#2137), citing the
 * minimum that binds: saving still succeeds, and the balance reads the allowance as the floor (on
 * an accrual policy the accrual floor, #2136). Null when it is not below.
 */
export function explainCustomAllowanceBelowStatutoryFloor(input: {
	/** The entered custom allowance; empty when none is set. */
	customAnnualDays: string;
	floor: StatutoryFloor | undefined;
	/** A monthly or biweekly policy, whose balance follows the accrual. */
	accrualPolicy?: boolean;
	t: Translate;
}): string | null {
	const { floor, t } = input;
	const custom = Number.parseFloat(input.customAnnualDays);
	if (!floor || !Number.isFinite(custom) || custom >= floor.days) return null;
	const minimum =
		floor.basis === "youth_minimum"
			? t("common.vacationAllowance.youthMinimumName", "the youth minimum (§ 19 Abs. 2 JArbSchG)")
			: t("common.vacationAllowance.statutoryMinimumName", "the statutory minimum (§ 3 BUrlG)");
	return input.accrualPolicy
		? t(
				"common.vacationAllowance.customBelowMinimumAccrual",
				"Below {minimum} of {floor} days. You can save it, but the employee is still entitled to {floor} days.",
				{ minimum, floor: floor.days },
			)
		: t(
				"common.vacationAllowance.customBelowMinimum",
				"Below {minimum} of {floor} days. You can save it, but the balance uses {floor} days.",
				{ minimum, floor: floor.days },
			);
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
