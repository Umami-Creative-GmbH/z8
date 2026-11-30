/**
 * The prorated allowance (#1104, #1110): the vacation allowance of a year the employee joins or
 * leaves. Terms are defined in `./CONTEXT.md`.
 *
 * Pure and client-safe. The result is plain data (numbers and ISO date strings), so it can cross
 * the server/client boundary as part of a vacation balance.
 */

import { Temporal } from "temporal-polyfill";
import type { VacationAccrualType } from "@/db/schema/vacation";
import {
	comparePlainDates,
	instantFromDate,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { ageOn } from "@/lib/statutory/youth/age";
import { isAccrualPolicy } from "./vacation-policy-settings";

/** One employment of an employee: from its first day to its last working day. */
export interface EmploymentStint {
	/** The first day of the employment; null when the start is not known. */
	startDate: PlainDate | null;
	/** The last working day of the employment; null while no departure is recorded. */
	lastWorkingDay: PlainDate | null;
}

/** The fields of a vacation policy (`vacation_allowance`) proration reads. */
export interface ProrationPolicy {
	/** The reference allowance for a five-day working week. */
	defaultAnnualDays: string;
	accrualType: VacationAccrualType;
	prorateInStartAndExitYear: boolean;
	/** The statutory minimum for a five-day working week. */
	statutoryMinimumDays: string;
	/**
	 * The combined policy/working-week periods of the year (Absences ADR 0003). Without them, the
	 * policy's reference amounts apply to the whole year on a five-day week.
	 */
	allowanceRates?: readonly AllowanceRate[];
	/**
	 * Set behind the vacation policy calculation rollout gate (#2135): the allowance of every
	 * employed year from 2026 reports its effective statutory minimum, with `youth: null` for an
	 * adult or without a German-designated date.
	 */
	statutoryMinimumAssessed?: boolean;
}

/** The first year whose allowances convert to the working week (Absences ADR 0003). */
export const FIRST_WORKING_WEEK_YEAR = 2026;

/** The working week policy amounts are stated for. */
export const REFERENCE_WORKING_DAYS_PER_WEEK = 5;

/**
 * One period of a year with the same vacation policy amounts and working days per week. The
 * vacation allowance converts the reference amounts by working days per week ÷ 5.
 */
export interface AllowanceRate {
	/** First day, `YYYY-MM-DD`. */
	startDate: string;
	/** Last day (inclusive), `YYYY-MM-DD`. */
	endDate: string;
	referenceAnnualDays: number;
	referenceStatutoryMinimumDays: number;
	/** At least 1: a schedule without working days is a configuration error, not a rate. */
	workingDaysPerWeek: number;
	/**
	 * The period's vacation policy is designated for German leave rules (#2057, #2080), which
	 * covers German statutory entitlement such as the youth minimum (#2135). Absent or false while
	 * the policy is unclassified or follows its own terms, and outside the rollout gate.
	 */
	germanStatutoryEntitlement?: boolean;
}

/**
 * The youth minimum of a leave year (§ 19 Abs. 2 JArbSchG, #2135): Werktage of a six-day week,
 * converted by working days per week ÷ 6 over the German-designated employed dates.
 */
export interface YouthMinimum {
	/** 30, 27 or 25 Werktage, by the age on 1 January of the year. */
	werktage: number;
	/**
	 * The converted youth minimum over the German-designated dates, as a share of the employed
	 * year, rounded once upwards to two decimals.
	 */
	days: number;
	/** The German-designated working weeks the Werktage were converted over, oldest first. */
	periods: WorkingWeekConversion["periods"];
	/**
	 * Every employed date of the year is German-designated. Otherwise `days` is only the German
	 * share, and the other dates keep the policy's amount.
	 */
	coversEmployedDates: boolean;
	/** The youth minimum raised the allowance above what the policy alone gives. */
	raisedAllowance: boolean;
}

/**
 * The effective statutory minimum of an employee and year (#2135): the larger of the policy's
 * statutory minimum and the youth minimum, taken per German-designated period and weighted over
 * the employed dates. It floors the full-year and the prorated allowance; follow-up rules (the
 * accrual floor #2136, the custom allowance floor #2137, additional leave #2139) build on it.
 */
export interface EffectiveStatutoryMinimum {
	/** The policy's statutory minimum, converted to the working week. */
	policyDays: number;
	/** Null when the employee is not a minor on 1 January, or no date is German-designated. */
	youth: YouthMinimum | null;
	/**
	 * Per period the larger of the policy's and the youth minimum, weighted; rounded once, upwards
	 * when the youth minimum raises it. Equals `policyDays` without a youth minimum.
	 */
	days: number;
}

/** Werktage of the youth minimum by age on 1 January (§ 19 Abs. 2 JArbSchG), youngest first. */
const YOUTH_MINIMUM_WERKTAGE: ReadonlyArray<{ underAge: number; werktage: number }> = [
	{ underAge: 16, werktage: 30 },
	{ underAge: 17, werktage: 27 },
	{ underAge: 18, werktage: 25 },
];

/** The working days of the week the youth minimum is stated for (Werktage). */
const YOUTH_MINIMUM_WORKING_DAYS_PER_WEEK = 6;

/**
 * The Werktage of the youth minimum of a leave year, by the age on 1 January of the year: a
 * birthday later in the year does not change it. Null for an adult or without a birthday.
 */
export function youthMinimumWerktage(birthday: PlainDate | null, year: number): number | null {
	const age = ageOn(birthday, Temporal.PlainDate.from({ year, month: 1, day: 1 }));
	if (age === null) return null;
	return YOUTH_MINIMUM_WERKTAGE.find((tier) => age < tier.underAge)?.werktage ?? null;
}

/** How the full allowance was converted from the reference allowance (Absences ADR 0003). */
export interface WorkingWeekConversion {
	/** The policy's reference allowance over the employed dates of the year. */
	referenceAllowance: number;
	/** The working days per week over the employed dates of the year, oldest first. */
	periods: Array<{ startDate: string; endDate: string; workingDaysPerWeek: number }>;
}

/** Why the full allowance applies. */
export type FullAllowanceCause =
	/** Employed for the whole year. */
	| "full_year"
	/** The employee has a custom allowance for the year, which is final. */
	| "custom_allowance"
	/** The policy's "Prorate in start and exit year" switch is off. */
	| "proration_off"
	/** The policy accrues monthly or biweekly, which already covers part years. */
	| "accrual_policy"
	/** Years before 2026 are never prorated (#1104 rule 11). */
	| "before_rollout"
	/** The employee has no known start date (#1104 rule 10). */
	| "no_known_start";

/** One employment's share of a prorated allowance. */
export interface ProratedEmployment {
	/** Started in the year, left in the year, or both. */
	kind: "start" | "exit" | "start_and_exit";
	/** The first day, `YYYY-MM-DD`, when the employment started in the year; otherwise null. */
	startDate: string | null;
	/** The last working day, `YYYY-MM-DD`, when the employment ends in the year; otherwise null. */
	lastWorkingDay: string | null;
	/** Full employment months in the year. */
	employmentMonths: number;
	/** The days this employment earns, after rounding and the floor. */
	days: number;
	/** The statutory minimum raised the days of this employment. */
	floorApplied: boolean;
	/**
	 * The employment completes the waiting period in the year and does not end by 30 June, so its
	 * full effective statutory minimum is due, whether or not it raised the days (#2135).
	 */
	floorEligible: boolean;
	/**
	 * The statutory part of `days`: the employment's effective statutory minimum, capped at the
	 * days, once it is floor-eligible; otherwise that minimum's share of its full allowance (#2135).
	 * Unrounded, so the year can sum and cap the employments' shares and round once.
	 */
	statutoryDays: number;
}

export type ProrationReason =
	| { kind: "none"; cause: FullAllowanceCause }
	| {
			kind: "prorated";
			/** The employments in the year, oldest first. */
			employments: ProratedEmployment[];
			/** The employments together earned more than the full allowance (rehire). */
			cappedAtFullAllowance: boolean;
	  }
	/** Not employed on any day of the year. */
	| { kind: "not_employed" };

export interface ProratedAllowance {
	/**
	 * The policy's allowance for a full year, converted to the employee's working week over the
	 * dates they are employed in the year; or the custom allowance.
	 */
	fullAllowance: number;
	/** The days of the vacation allowance of the year: the prorated allowance, or the full one. */
	days: number;
	reason: ProrationReason;
	/** Present when the working week is not five days on some employed date of the year. */
	workingWeek?: WorkingWeekConversion;
	/**
	 * The effective statutory minimum of the employee and year (#2135), for an employed year from
	 * 2026 behind the rollout gate (`statutoryMinimumAssessed`), and whenever a youth minimum
	 * applies. Also next to a custom allowance, which it does not floor yet (#2137 does), and on
	 * an accrual policy, where `accrualFloorDays` applies it. Absent, the policy's statutory
	 * minimum applies.
	 */
	statutoryMinimum?: EffectiveStatutoryMinimum;
	/**
	 * On an accrual policy with a German-designated date from 2026 (#2136): the year's statutory
	 * entitlement as of the evaluation date, the effective statutory minimum (the policy's, or a
	 * larger youth minimum) prorated like an allowance (`floorEligible` stints owe it in full once
	 * their waiting period is complete). The balance counts the posted accrual adjustments as at
	 * least this much, derived on read; nothing is written for it.
	 */
	accrualFloorDays?: number;
	/** What reduces `accrualFloorDays` below the year's full minimum, for the explanation. */
	accrualFloorBasis?: AccrualFloorBasis;
	/**
	 * Set by the balance when `accrualFloorDays` raised it (#2136): the posted accrual adjustments
	 * the floor replaced, for the allowance explanation.
	 */
	accrualFloorRaisedFrom?: number;
}

/** Why an accrual policy's floor (#2136) is what it is, for the allowance explanation. */
export interface AccrualFloorBasis {
	/** Employment proration reduced it: an employment owed only its full employment months. */
	prorated: boolean;
	/**
	 * The German-designated employed dates begun by the read date when they are not all of the
	 * employed dates; null when they are.
	 */
	germanPeriods: Array<{ startDate: string; endDate: string }> | null;
	/** The effective statutory minimum over those dates, before proration. */
	germanDays: number;
	/** The youth minimum over those dates when it is the binding minimum; otherwise null. */
	youth: YouthMinimum | null;
	/**
	 * Each German-designated period's binding minimum, oldest first, when the youth minimum binds
	 * in some periods and the policy's in others; null when one kind binds throughout.
	 */
	bindingPeriods: AccrualFloorPeriod[] | null;
}

/** One period of an accrual floor (#2136) with the minimum that binds in it. */
export interface AccrualFloorPeriod {
	startDate: string;
	endDate: string;
	binding: "youth" | "policy";
	/** The binding minimum for a full year on this period's working week. */
	days: number;
	/** The youth minimum's Werktage when it binds; otherwise null. */
	werktage: number | null;
	workingDaysPerWeek: number;
}

/** An `employee_employment_period` row. */
export interface EmploymentPeriodRecord {
	id: string;
	startedAt: Date | null;
	endedAt: Date | null;
	startProvenance: "recorded" | "legacy" | "unknown";
}

/** An `employee_departure` row. */
export interface DepartureRecord {
	employmentPeriodId: string;
	status: string;
	lastWorkingDay: string | null;
	cutoffAt: Date;
	timezone: string;
	createdAt: Date;
}

/**
 * The employments of an employee from their stored records.
 *
 * - The first (legacy) employment starts on `employee.startDate`, which tracks admin edits; the
 *   legacy period's copy does not. A recorded rehire starts on its `startedAt` in `timezone`.
 *   An unknown-start period, or a legacy one without `employee.startDate`, has no known start.
 * - An employee without any period yet has one employment from `employee.startDate` to
 *   `employee.endDate`, open while no end date is set.
 * - The last working day comes from the newest pending or effective departure of the period, even
 *   when that day is in the future. An "offboard now" departure has none, so it is the day of the
 *   cutoff's last instant in the departure's zone. A canceled or blocked departure ends nothing.
 * - A closed legacy period without a departure ended on its snapshot of `employee.endDate`.
 *
 * Employee dates are stored as UTC midnight of the calendar date, so they convert in UTC.
 */
export function employmentStintsFromRecords(input: {
	employeeStartDate: Date | null;
	/** `employee.endDate`: the last working day while the employee has no employment period. */
	employeeEndDate?: Date | null;
	periods: readonly EmploymentPeriodRecord[];
	departures: readonly DepartureRecord[];
	/** The organization's timezone. */
	timezone: string;
}): EmploymentStint[] {
	const employeeStart = input.employeeStartDate ? utcCalendarDate(input.employeeStartDate) : null;
	if (input.periods.length === 0) {
		const employeeEnd = input.employeeEndDate ? utcCalendarDate(input.employeeEndDate) : null;
		return [{ startDate: employeeStart, lastWorkingDay: employeeEnd }];
	}

	return input.periods.map((period) => {
		const startDate =
			period.startProvenance === "recorded" && period.startedAt
				? plainDateAt(instantFromDate(period.startedAt), input.timezone)
				: period.startProvenance === "legacy"
					? employeeStart
					: null;
		return { startDate, lastWorkingDay: lastWorkingDayOf(period, input) };
	});
}

function lastWorkingDayOf(
	period: EmploymentPeriodRecord,
	input: { departures: readonly DepartureRecord[]; timezone: string },
): PlainDate | null {
	const departure = input.departures
		.filter(
			(candidate) =>
				candidate.employmentPeriodId === period.id &&
				(candidate.status === "pending" || candidate.status === "effective"),
		)
		.toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0];
	if (departure) {
		return departure.lastWorkingDay
			? parsePlainDate(departure.lastWorkingDay)
			: lastDayBefore(departure.cutoffAt, departure.timezone);
	}
	if (!period.endedAt) return null;
	return period.startProvenance === "recorded"
		? lastDayBefore(period.endedAt, input.timezone)
		: utcCalendarDate(period.endedAt);
}

/** The calendar day of the last instant before an exclusive end. */
function lastDayBefore(exclusiveEnd: Date, timezone: string): PlainDate {
	return plainDateAt(instantFromDate(exclusiveEnd).subtract({ milliseconds: 1 }), timezone);
}

function utcCalendarDate(date: Date): PlainDate {
	return plainDateAt(instantFromDate(date), "UTC");
}

/** The employments with at least one day in the year; an unknown start or end is open. */
export function employmentsInYear<Employment extends EmploymentStint>(
	employments: readonly Employment[],
	year: number,
): Employment[] {
	const yearStart = Temporal.PlainDate.from({ year, month: 1, day: 1 });
	const yearEnd = Temporal.PlainDate.from({ year, month: 12, day: 31 });
	return employments.filter(
		(employment) =>
			(employment.lastWorkingDay === null ||
				comparePlainDates(employment.lastWorkingDay, yearStart) >= 0) &&
			(employment.startDate === null || comparePlainDates(employment.startDate, yearEnd) <= 0),
	);
}

/**
 * Whether someone is outside vacation for a year (#1996): they were never an employee, or they
 * were an External Contractor at some point and have no employee day in the year. Such a year
 * has no allowance, no carry-over in or out and no balance, whatever the policy. Someone who was
 * only ever an employee keeps the policy's rules for every year, also one without employment.
 */
export function outsideVacationInYear(
	person: { employments: readonly EmploymentStint[]; wasContractor: boolean },
	year: number,
): boolean {
	if (person.employments.length === 0) return true;
	return person.wasContractor && employmentsInYear(person.employments, year).length === 0;
}

/** The first year that is prorated (#1104 rule 11). */
export const FIRST_PRORATED_YEAR = 2026;

const MONTHS_PER_YEAR = 12;
/** A fraction of at least this much becomes a whole day (§ 5 Abs. 2 BUrlG). */
const HALF_DAY = 0.5;
const WAITING_PERIOD_MONTHS = 6;

/**
 * The vacation allowance of an employee for a year.
 *
 * A custom allowance is final. Otherwise the policy's allowance is prorated in a year the
 * employee joins or leaves: 1/12 per full employment month, a fraction of ½ day or more rounded up
 * (BUrlG §5(2)), and never below the statutory minimum once the waiting period is complete and
 * the employee does not leave by 30 June. Each employment is prorated on its own; together they
 * never exceed the full allowance.
 *
 * The statutory minimum is the effective statutory minimum (#2135): the larger of the policy's
 * and the youth minimum (§ 19 Abs. 2 JArbSchG) over German-designated rates. It also floors the
 * full-year allowance. A custom allowance (#2137) is not floored yet; an accrual policy reports
 * the floor of its accrual as `accrualFloorDays` (#2136).
 */
export function resolveVacationAllowance(input: {
	policy: ProrationPolicy;
	/** `employee_vacation_allowance.customAnnualDays` for the year; null or empty when unset. */
	customAnnualDays?: string | null;
	/** Every employment of the employee, in any order. */
	employments: readonly EmploymentStint[];
	/** Whether they were an External Contractor at some point (`outsideVacationInYear`). */
	wasContractor?: boolean;
	/** The employee's birthday for the youth minimum (#2135); null or absent when not recorded. */
	birthday?: PlainDate | null;
	year: number;
	/**
	 * The organization-local date an accrual policy's statutory floor is entitled on (#2136): the
	 * balance's evaluation date, so the request date for request validation. The year's end when
	 * absent, as for carryover.
	 */
	asOf?: PlainDate;
}): ProratedAllowance {
	const yearStart = Temporal.PlainDate.from({ year: input.year, month: 1, day: 1 });
	const yearEnd = Temporal.PlainDate.from({ year: input.year, month: 12, day: 31 });
	// Before any policy rule: a year outside vacation earns nothing, even when the policy does
	// not prorate or a custom allowance is set (#1996).
	if (input.wasContractor && employmentsInYear(input.employments, input.year).length === 0) {
		const yearRate = averageRate(allowanceRatesOf(input.policy, yearStart, yearEnd), [
			[yearStart, yearEnd],
		]);
		return { fullAllowance: yearRate.annual, days: 0, reason: { kind: "not_employed" } };
	}

	// The youth minimum applies from the working-week rollout on (#2135).
	const youthWerktage =
		input.year >= FIRST_WORKING_WEEK_YEAR
			? youthMinimumWerktage(input.birthday ?? null, input.year)
			: null;

	if (input.customAnnualDays != null && input.customAnnualDays !== "") {
		const custom = full(Number.parseFloat(input.customAnnualDays), "custom_allowance");
		if (input.year < FIRST_WORKING_WEEK_YEAR) return custom;
		const { statutoryMinimum } = policyAllowance(input, youthWerktage);
		return statutoryMinimum ? { ...custom, statutoryMinimum } : custom;
	}

	if (input.year < FIRST_PRORATED_YEAR) {
		return full(Number.parseFloat(input.policy.defaultAnnualDays), "before_rollout");
	}

	const allowance = policyAllowance(input, youthWerktage);
	const youth = allowance.statutoryMinimum?.youth;
	if (!youth || !allowance.statutoryMinimum) return allowance;
	// The youth minimum raised the allowance when the policy alone gives less.
	const policyOnly = policyAllowance(input, null);
	const raisedAllowance =
		allowance.days > policyOnly.days || allowance.fullAllowance > policyOnly.fullAllowance;
	return {
		...allowance,
		statutoryMinimum: { ...allowance.statutoryMinimum, youth: { ...youth, raisedAllowance } },
	};
}

/**
 * The policy's allowance of the year, prorated in a year the employee joins or leaves, and never
 * below the effective statutory minimum with `youthWerktage` (none when null). An accrual policy
 * keeps its full allowance and reports the floor of its accrual instead (#2136).
 */
function policyAllowance(
	input: Parameters<typeof resolveVacationAllowance>[0],
	youthWerktage: number | null,
): ProratedAllowance {
	const yearStart = Temporal.PlainDate.from({ year: input.year, month: 1, day: 1 });
	const yearEnd = Temporal.PlainDate.from({ year: input.year, month: 12, day: 31 });
	const inYear = employmentsInYear(input.employments, input.year);
	// The converted rates average over the dates employed in the year (Absences ADR 0003).
	const rates = allowanceRatesOf(input.policy, yearStart, yearEnd);
	const employedDates = inYear.map((employment) => employedRange(employment, yearStart, yearEnd));
	const yearRate = averageRate(
		rates,
		employedDates.length ? employedDates : [[yearStart, yearEnd]],
		youthWerktage,
	);
	const fullAllowance = yearRate.floored;
	const reportsMinimum =
		input.policy.statutoryMinimumAssessed || yearRate.statutoryMinimum?.youth != null;
	const withConversion = (allowance: ProratedAllowance): ProratedAllowance => ({
		...allowance,
		...(yearRate.workingWeek ? { workingWeek: yearRate.workingWeek } : {}),
		...(reportsMinimum && yearRate.statutoryMinimum
			? { statutoryMinimum: yearRate.statutoryMinimum }
			: {}),
	});

	if (isAccrualPolicy(input.policy)) {
		const accrual = withConversion(full(yearRate.annual, "accrual_policy"));
		const floor = accrualFloor({ input, inYear, rates, yearStart, yearEnd, youthWerktage });
		return floor === null
			? accrual
			: { ...accrual, accrualFloorDays: floor.days, accrualFloorBasis: floor.basis };
	}
	if (!input.policy.prorateInStartAndExitYear) {
		return withConversion(full(fullAllowance, "proration_off"));
	}
	if (inYear.some((employment) => employment.startDate === null)) {
		return withConversion(full(fullAllowance, "no_known_start"));
	}
	if (inYear.length === 0) {
		return withConversion({ fullAllowance, days: 0, reason: { kind: "not_employed" } });
	}

	const employments = (inYear as Array<EmploymentStint & { startDate: PlainDate }>)
		.toSorted((left, right) => comparePlainDates(left.startDate, right.startDate))
		.map((employment) => {
			const stintRate = averageRate(
				rates,
				[employedRange(employment, yearStart, yearEnd)],
				youthWerktage,
			);
			return prorateEmployment({
				employment,
				year: input.year,
				yearStart,
				yearEnd,
				fullAllowance: stintRate.floored,
				prorationRate: stintRate.youthRaises ? stintRate.flooredRaw : stintRate.floored,
				roundUp: stintRate.youthRaises,
				statutoryMinimum: stintRate.statutoryMinimum?.days ?? stintRate.minimum,
			});
		});
	if (employments.every((employment) => employment === null)) {
		return withConversion(full(fullAllowance, "full_year"));
	}

	const shares = employments.filter((share) => share !== null);
	const prorated = shares.map((share) => share.employment);
	// A youth-raised share below ½ day stays unrounded until the year's sum, rounded once (#2135).
	const total = shares.reduce((sum, share) => sum + share.combinedDays, 0);
	const sum = shares.some((share) => share.roundUp) ? roundDaysUp(total) : roundDays(total);
	return withConversion({
		fullAllowance,
		days: Math.min(sum, fullAllowance),
		reason: { kind: "prorated", employments: prorated, cappedAtFullAllowance: sum > fullAllowance },
	});
}

/**
 * The statutory entitlement of a year on an accrual policy (#2136), or null without a
 * German-designated date from 2026: the effective statutory minimum over the German-designated
 * dates (the policy's, or a larger youth minimum), prorated like an allowance, as entitled on
 * `input.asOf` (the year's end by default). A designation that starts after that date counts
 * nothing yet. An employment that is floor-eligible (it completes the waiting period and does not
 * leave by 30 June) owes the whole minimum once its waiting period is complete on that date
 * (§ 4 BUrlG); until then, and for any other employment, each full employment month completed by
 * that date earns 1/12 of the German-designated minimum of its own dates, with the half-day rule
 * (§ 19 Abs. 4 JArbSchG). The sum is rounded once, upwards, and never exceeds one statutory
 * minimum for the year (§ 6 Abs. 1 BUrlG). The accrual policy's own proration switch never
 * reduces it.
 */
function accrualFloor(context: {
	input: Parameters<typeof resolveVacationAllowance>[0];
	inYear: readonly EmploymentStint[];
	rates: readonly AllowanceRate[];
	yearStart: PlainDate;
	yearEnd: PlainDate;
	youthWerktage: number | null;
}): { days: number; basis: AccrualFloorBasis } | null {
	const { input, inYear, rates, yearStart, yearEnd, youthWerktage } = context;
	if (input.year < FIRST_WORKING_WEEK_YEAR || inYear.length === 0) return null;
	const employedDates = inYear.map((employment) => employedRange(employment, yearStart, yearEnd));
	const yearRate = averageRate(rates, employedDates, youthWerktage);
	// German statutory entitlement only (#2057, behind the rollout gate); adults included.
	if (yearRate.germanMinimum <= 0) return null;
	const asOf = input.asOf ?? yearEnd;
	const begun = begunGermanRates(rates, asOf);
	// The explanation names what the floor credits: only the designations begun by `asOf`.
	const begunYear = averageRate(begun, employedDates, youthWerktage);
	const yearMinimum = begunYear.germanMinimum;
	const basis = (prorated: boolean): AccrualFloorBasis => ({
		prorated,
		germanPeriods: germanDatesOf(begun, employedDates),
		germanDays: yearMinimum,
		youth:
			begunYear.youthRaisesMinimum && begunYear.statutoryMinimum?.youth
				? begunYear.statutoryMinimum.youth
				: null,
		bindingPeriods: bindingPeriodsOf(begun, employedDates, youthWerktage),
	});
	if (inYear.some((employment) => employment.startDate === null))
		return { days: yearMinimum, basis: basis(false) };

	const shares = (inYear as Array<EmploymentStint & { startDate: PlainDate }>).map((employment) => {
		const stintRate = averageRate(
			begun,
			[employedRange(employment, yearStart, yearEnd)],
			youthWerktage,
		);
		const minimum = stintRate.germanMinimum;
		// The existing proration decides floor eligibility (waiting period, 30 June).
		const atYearEnd = prorateEmployment({
			employment,
			year: input.year,
			yearStart,
			yearEnd,
			fullAllowance: minimum,
			prorationRate: minimum,
			roundUp: false,
			statutoryMinimum: minimum,
		});
		const eligible = atYearEnd === null || atYearEnd.employment.floorEligible;
		const waitingPeriodEnd = employmentMonthEnd(employment.startDate, WAITING_PERIOD_MONTHS);
		if (eligible && comparePlainDates(asOf, waitingPeriodEnd) >= 0)
			return { combinedDays: minimum, roundUp: false, fullMinimum: minimum, prorated: false };
		// Otherwise only the full employment months completed by `asOf` have arisen, each at the
		// German-designated minimum of its own dates.
		const countFrom = atYearEnd?.employment.startDate
			? parsePlainDate(atYearEnd.employment.startDate)
			: yearStart;
		const countTo = atYearEnd?.employment.lastWorkingDay
			? parsePlainDate(atYearEnd.employment.lastWorkingDay)
			: yearEnd;
		const months = fullMonthsBetween(
			countFrom,
			comparePlainDates(asOf, countTo) < 0 ? asOf : countTo,
		);
		// Each month earns 1/12 of the German-designated minimum of its own dates; the shares are
		// summed at full precision and rounded once below.
		let share = 0;
		let roundUp = false;
		for (let month = 1; month <= months; month++) {
			const monthFrom =
				month === 1 ? countFrom : employmentMonthEnd(countFrom, month - 1).add({ days: 1 });
			const monthRate = averageRate(
				begun,
				[[monthFrom, employmentMonthEnd(countFrom, month)]],
				youthWerktage,
			);
			share += monthRate.germanMinimumRaw / MONTHS_PER_YEAR;
			roundUp ||= monthRate.youthRaisesMinimum;
		}
		if (share === 0) return { combinedDays: 0, roundUp: false, fullMinimum: null, prorated: true };
		const halfDayRounded = share - Math.floor(share) >= HALF_DAY - 1e-9;
		return {
			// The half-day rule per employment; a smaller fraction stays at full precision until the
			// year's sum, which is rounded once (#2135's round-once rule).
			combinedDays: halfDayRounded ? Math.floor(share) + 1 : share,
			roundUp,
			fullMinimum: null,
			prorated: true,
		};
	});
	const total = shares.reduce((sum, share) => sum + share.combinedDays, 0);
	const sum = shares.some((share) => share.roundUp) ? roundDaysUp(total) : roundDays(total);
	const cap = Math.max(
		yearMinimum,
		...shares.flatMap((share) => (share.fullMinimum === null ? [] : [share.fullMinimum])),
	);
	const days = Math.min(sum, cap);
	// Only a floor below the full minimum is a share of the employment months.
	return { days, basis: basis(shares.some((share) => share.prorated) && days < cap) };
}

/**
 * The rates with a German designation that starts after `asOf` cleared: it credits nothing yet.
 * Contiguous German-designated rates are one designation, however their working weeks or
 * policies change, so the read date is checked against the start of each contiguous span.
 */
function begunGermanRates(rates: readonly AllowanceRate[], asOf: PlainDate): AllowanceRate[] {
	const sorted = rates.toSorted((left, right) => left.startDate.localeCompare(right.startDate));
	let spanStart: string | null = null;
	let previous: AllowanceRate | null = null;
	return sorted.map((rate) => {
		const continues =
			rate.germanStatutoryEntitlement &&
			previous?.germanStatutoryEntitlement &&
			parsePlainDate(previous.endDate).add({ days: 1 }).toString() === rate.startDate;
		spanStart = rate.germanStatutoryEntitlement ? (continues ? spanStart : rate.startDate) : null;
		previous = rate;
		return spanStart !== null && comparePlainDates(parsePlainDate(spanStart), asOf) > 0
			? { ...rate, germanStatutoryEntitlement: false }
			: rate;
	});
}

/**
 * The German-designated employed dates with the minimum that binds in each (#2136): the youth
 * minimum where it exceeds the policy's, otherwise the policy's. Null unless both kinds bind
 * somewhere in the year.
 */
function bindingPeriodsOf(
	rates: readonly AllowanceRate[],
	ranges: readonly DateRange[],
	youthWerktage: number | null,
): AccrualFloorPeriod[] | null {
	const periods: AccrualFloorPeriod[] = [];
	const sortedRanges = ranges.toSorted((left, right) => comparePlainDates(left[0], right[0]));
	const sortedRates = rates.toSorted((left, right) =>
		left.startDate.localeCompare(right.startDate),
	);
	for (const rate of sortedRates) {
		if (!rate.germanStatutoryEntitlement) continue;
		const policyDays =
			(rate.referenceStatutoryMinimumDays * rate.workingDaysPerWeek) /
			REFERENCE_WORKING_DAYS_PER_WEEK;
		const youthDays =
			youthWerktage === null
				? null
				: (youthWerktage * rate.workingDaysPerWeek) / YOUTH_MINIMUM_WORKING_DAYS_PER_WEEK;
		const youthBinds = youthDays !== null && youthDays > policyDays + 1e-9;
		for (const [rangeFrom, rangeThrough] of sortedRanges) {
			const from = latestDate(parsePlainDate(rate.startDate), rangeFrom);
			const through = earliestDate(parsePlainDate(rate.endDate), rangeThrough);
			if (comparePlainDates(from, through) > 0) continue;
			const period: AccrualFloorPeriod = {
				startDate: from.toString(),
				endDate: through.toString(),
				binding: youthBinds ? "youth" : "policy",
				days: youthBinds ? roundDaysUp(youthDays as number) : roundDays(policyDays),
				werktage: youthBinds ? youthWerktage : null,
				workingDaysPerWeek: rate.workingDaysPerWeek,
			};
			const last = periods.at(-1);
			if (
				last &&
				last.binding === period.binding &&
				last.days === period.days &&
				last.workingDaysPerWeek === period.workingDaysPerWeek &&
				parsePlainDate(last.endDate).add({ days: 1 }).toString() === period.startDate
			)
				last.endDate = period.endDate;
			else periods.push(period);
		}
	}
	return new Set(periods.map((period) => period.binding)).size > 1 ? periods : null;
}

/**
 * The German-designated dates of the employed dates, oldest first, or null when every employed
 * date is German-designated (#2136).
 */
function germanDatesOf(
	rates: readonly AllowanceRate[],
	ranges: readonly DateRange[],
): AccrualFloorBasis["germanPeriods"] {
	const periods: WorkingWeekConversion["periods"] = [];
	let everyDate = true;
	for (const rate of rates) {
		for (const [rangeFrom, rangeThrough] of ranges) {
			const from = latestDate(parsePlainDate(rate.startDate), rangeFrom);
			const through = earliestDate(parsePlainDate(rate.endDate), rangeThrough);
			if (comparePlainDates(from, through) > 0) continue;
			if (!rate.germanStatutoryEntitlement) {
				everyDate = false;
				continue;
			}
			periods.push({
				startDate: from.toString(),
				endDate: through.toString(),
				workingDaysPerWeek: 0,
			});
		}
	}
	return everyDate
		? null
		: mergeWeeks(periods).map(({ startDate, endDate }) => ({ startDate, endDate }));
}

function full(fullAllowance: number, cause: FullAllowanceCause): ProratedAllowance {
	return { fullAllowance, days: fullAllowance, reason: { kind: "none", cause } };
}

type DateRange = readonly [from: PlainDate, through: PlainDate];

/** The days of an employment in the year; an unknown start counts from 1 January. */
function employedRange(employment: EmploymentStint, yearStart: PlainDate, yearEnd: PlainDate) {
	const from =
		employment.startDate && comparePlainDates(employment.startDate, yearStart) > 0
			? employment.startDate
			: yearStart;
	const through =
		employment.lastWorkingDay && comparePlainDates(employment.lastWorkingDay, yearEnd) < 0
			? employment.lastWorkingDay
			: yearEnd;
	return [from, through] as const satisfies DateRange;
}

function allowanceRatesOf(
	policy: ProrationPolicy,
	yearStart: PlainDate,
	yearEnd: PlainDate,
): readonly AllowanceRate[] {
	return policy.allowanceRates?.length
		? policy.allowanceRates
		: [
				{
					startDate: yearStart.toString(),
					endDate: yearEnd.toString(),
					referenceAnnualDays: Number.parseFloat(policy.defaultAnnualDays),
					referenceStatutoryMinimumDays: Number.parseFloat(policy.statutoryMinimumDays),
					workingDaysPerWeek: REFERENCE_WORKING_DAYS_PER_WEEK,
				},
			];
}

/**
 * The share of a year the days `[from, until)` weigh: a full calendar month is 1/12, and each day
 * 1/12 of its month's actual length (#989, Absences ADR 0003).
 */
export function yearShare(from: PlainDate, until: PlainDate): number {
	let share = 0;
	for (let date = from; comparePlainDates(date, until) < 0; ) {
		const nextMonth = date.with({ day: 1 }).add({ months: 1 });
		const next = comparePlainDates(nextMonth, until) < 0 ? nextMonth : until;
		share += date.until(next).days / date.daysInMonth / MONTHS_PER_YEAR;
		date = next;
	}
	return share;
}

/**
 * The converted annual allowance and statutory minimum averaged over the given dates, each day
 * weighted by `yearShare` as in the weighted policy (#989), and the weights are
 * normalized over the dates, so days not employed never reduce the rate. Rounded once to two
 * decimals.
 *
 * With `youthWerktage`, each German-designated period's allowance and statutory minimum are
 * floored at that period's youth minimum before averaging (#2135), so a non-German share keeps
 * its own amount. Full precision is kept through the weighting; a result the youth minimum raises
 * is rounded once, upwards.
 */
function averageRate(
	rates: readonly AllowanceRate[],
	ranges: readonly DateRange[],
	youthWerktage: number | null = null,
): AverageRate {
	let weight = 0;
	let annual = 0;
	let floored = 0;
	let minimum = 0;
	let effectiveMinimum = 0;
	let germanMinimum = 0;
	let reference = 0;
	let youth = 0;
	let youthRaisesAllowance = false;
	let youthRaisesMinimum = false;
	const weeks: WorkingWeekConversion["periods"] = [];
	const youthWeeks: WorkingWeekConversion["periods"] = [];
	const sortedRanges = ranges.toSorted((left, right) => comparePlainDates(left[0], right[0]));
	for (const rate of rates) {
		const factor = rate.workingDaysPerWeek / REFERENCE_WORKING_DAYS_PER_WEEK;
		const rateAnnual = rate.referenceAnnualDays * factor;
		const rateMinimum = rate.referenceStatutoryMinimumDays * factor;
		// The youth minimum covers only German-designated dates (#2135).
		const rateYouth =
			youthWerktage !== null && rate.germanStatutoryEntitlement
				? (youthWerktage * rate.workingDaysPerWeek) / YOUTH_MINIMUM_WORKING_DAYS_PER_WEEK
				: null;
		for (const [rangeFrom, rangeThrough] of sortedRanges) {
			const from = latestDate(parsePlainDate(rate.startDate), rangeFrom);
			const through = earliestDate(parsePlainDate(rate.endDate), rangeThrough);
			if (comparePlainDates(from, through) > 0) continue;
			const share = yearShare(from, through.add({ days: 1 }));
			weight += share;
			annual += rateAnnual * share;
			floored += Math.max(rateAnnual, rateYouth ?? 0) * share;
			minimum += rateMinimum * share;
			effectiveMinimum += Math.max(rateMinimum, rateYouth ?? 0) * share;
			if (rate.germanStatutoryEntitlement)
				germanMinimum += Math.max(rateMinimum, rateYouth ?? 0) * share;
			reference += rate.referenceAnnualDays * share;
			const week = {
				startDate: from.toString(),
				endDate: through.toString(),
				workingDaysPerWeek: rate.workingDaysPerWeek,
			};
			weeks.push(week);
			if (rateYouth !== null) {
				youth += rateYouth * share;
				youthRaisesAllowance ||= rateYouth > rateAnnual + 1e-9;
				youthRaisesMinimum ||= rateYouth > rateMinimum + 1e-9;
				youthWeeks.push({ ...week });
			}
		}
	}
	if (weight === 0) {
		return {
			annual: 0,
			floored: 0,
			flooredRaw: 0,
			youthRaises: false,
			minimum: 0,
			germanMinimum: 0,
			germanMinimumRaw: 0,
			youthRaisesMinimum: false,
		};
	}
	const converted = weeks.some(
		(week) => week.workingDaysPerWeek !== REFERENCE_WORKING_DAYS_PER_WEEK,
	);
	const policyMinimum = roundDays(minimum / weight);
	const youthMinimum: YouthMinimum | null =
		youthWerktage !== null && youthWeeks.length
			? {
					werktage: youthWerktage,
					days: roundDaysUp(youth / weight),
					periods: mergeWeeks(youthWeeks),
					coversEmployedDates: youthWeeks.length === weeks.length,
					raisedAllowance: false,
				}
			: null;
	return {
		annual: roundDays(annual / weight),
		floored: youthRaisesAllowance ? roundDaysUp(floored / weight) : roundDays(annual / weight),
		flooredRaw: floored / weight,
		youthRaises: youthRaisesAllowance,
		minimum: policyMinimum,
		germanMinimum: youthRaisesMinimum
			? roundDaysUp(germanMinimum / weight)
			: roundDays(germanMinimum / weight),
		germanMinimumRaw: germanMinimum / weight,
		youthRaisesMinimum,
		workingWeek: converted
			? { referenceAllowance: roundDays(reference / weight), periods: mergeWeeks(weeks) }
			: undefined,
		statutoryMinimum: {
			policyDays: policyMinimum,
			youth: youthMinimum,
			days: youthRaisesMinimum ? roundDaysUp(effectiveMinimum / weight) : policyMinimum,
		},
	};
}

interface AverageRate {
	/** The converted policy allowance, without the youth minimum. */
	annual: number;
	/** The full allowance: each German-designated period floored at its youth minimum (#2135). */
	floored: number;
	/** `floored` before rounding, which proration keeps until its own final rounding. */
	flooredRaw: number;
	/** The youth minimum raises some period's allowance, so results round up once. */
	youthRaises: boolean;
	/** The policy's converted statutory minimum. */
	minimum: number;
	/**
	 * The effective statutory minimum over the German-designated dates only, weighted over all the
	 * dates (0 without one): an accrual policy's floor (#2136). Rounded like `statutoryMinimum`.
	 */
	germanMinimum: number;
	/** `germanMinimum` before rounding, which the accrual floor prorates. */
	germanMinimumRaw: number;
	/** The youth minimum raises some period's statutory minimum, so its share rounds up once. */
	youthRaisesMinimum: boolean;
	workingWeek?: WorkingWeekConversion;
	/** Absent when no date is employed. */
	statutoryMinimum?: EffectiveStatutoryMinimum;
}

/** Oldest first, adjacent periods with the same working days per week joined. */
function mergeWeeks(weeks: WorkingWeekConversion["periods"]): WorkingWeekConversion["periods"] {
	const merged: WorkingWeekConversion["periods"] = [];
	for (const week of weeks.toSorted((left, right) =>
		left.startDate.localeCompare(right.startDate),
	)) {
		const last = merged.at(-1);
		if (
			last?.workingDaysPerWeek === week.workingDaysPerWeek &&
			parsePlainDate(last.endDate).add({ days: 1 }).toString() === week.startDate
		) {
			last.endDate = week.endDate;
		} else {
			merged.push({ ...week });
		}
	}
	return merged;
}

function latestDate(left: PlainDate, right: PlainDate): PlainDate {
	return comparePlainDates(left, right) >= 0 ? left : right;
}

function earliestDate(left: PlainDate, right: PlainDate): PlainDate {
	return comparePlainDates(left, right) <= 0 ? left : right;
}

/** One employment's share of the year, or null when it covers the whole year. */
function prorateEmployment(input: {
	employment: EmploymentStint & { startDate: PlainDate };
	year: number;
	yearStart: PlainDate;
	yearEnd: PlainDate;
	/** The employment's converted annual allowance. */
	fullAllowance: number;
	/**
	 * The annual rate the employment months share; the unrounded youth-floored rate when the youth
	 * minimum raises it (#2135), so its share is rounded only once.
	 */
	prorationRate: number;
	/** The youth minimum raises the rate: a share below ½ day rounds up instead of to nearest. */
	roundUp: boolean;
	/** The employment's converted effective statutory minimum. */
	statutoryMinimum: number;
}): ProratedShare | null {
	const { employment, yearStart, yearEnd } = input;
	const startsInYear = comparePlainDates(employment.startDate, yearStart) > 0;
	const leavesInYear =
		employment.lastWorkingDay !== null && comparePlainDates(employment.lastWorkingDay, yearEnd) < 0;
	if (!startsInYear && !leavesInYear) return null;

	const countFrom = startsInYear ? employment.startDate : yearStart;
	const countTo = leavesInYear ? (employment.lastWorkingDay as PlainDate) : yearEnd;
	const employmentMonths = fullMonthsBetween(countFrom, countTo);
	const share = (input.prorationRate * employmentMonths) / MONTHS_PER_YEAR;
	// § 19 Abs. 4 JArbSchG applies § 5 Abs. 2 BUrlG to minors too: a share of ½ day or more
	// becomes a whole day, which never gives less than the youth minimum's exact share.
	const earned = roundHalfDayUp(share, input.roundUp);

	const waitingPeriodEnd = employmentMonthEnd(employment.startDate, WAITING_PERIOD_MONTHS);
	const firstHalfEnd = Temporal.PlainDate.from({ year: input.year, month: 6, day: 30 });
	const floorEligible =
		comparePlainDates(waitingPeriodEnd, countTo) <= 0 &&
		!(leavesInYear && comparePlainDates(countTo, firstHalfEnd) <= 0);
	const floor = Math.min(input.statutoryMinimum, input.fullAllowance);
	const floorApplied = floorEligible && floor > earned;

	const days = floorApplied ? floor : earned;
	const halfDayRounded = share - Math.floor(share) >= HALF_DAY - 1e-9;
	// A youth-raised share the half-day rule and the floor leave fractional joins the year's sum
	// unrounded, so the sum rounds once; `days` is only its display value.
	const combinedDays = input.roundUp && !floorApplied && !halfDayRounded ? share : days;
	return {
		employment: {
			kind: startsInYear && leavesInYear ? "start_and_exit" : startsInYear ? "start" : "exit",
			startDate: startsInYear ? employment.startDate.toString() : null,
			lastWorkingDay: leavesInYear ? countTo.toString() : null,
			employmentMonths,
			days,
			floorApplied,
			floorEligible,
			// Full precision, from the unrounded days: the year sums, caps and rounds once. A
			// floor-eligible employment owes the whole floor, capped at its days, never less.
			statutoryDays: floorEligible
				? Math.min(days, floor)
				: combinedDays *
					(input.fullAllowance > 0
						? Math.min(1, input.statutoryMinimum / input.fullAllowance)
						: 1),
		},
		combinedDays,
		roundUp: input.roundUp,
	};
}

/** One employment's share with what the year's sum adds for it. */
interface ProratedShare {
	employment: ProratedEmployment;
	/** The days the year's sum adds: `employment.days`, or its unrounded youth share. */
	combinedDays: number;
	/** The share is youth-raised, so the sum rounds upwards. */
	roundUp: boolean;
}

/** Full employment months from `from` (their first day) that end on or before `to`. */
function fullMonthsBetween(from: PlainDate, to: PlainDate): number {
	let months = 0;
	while (comparePlainDates(employmentMonthEnd(from, months + 1), to) <= 0) months += 1;
	return months;
}

/**
 * The last day of the `count`th employment month starting on `start`: the day before the same
 * day of the month `count` months later, or that month's last day when it has no such day
 * (BGB §§187(2), 188(2)-(3)). 15 Oct → 14 Nov; 31 Jan → 28 Feb.
 */
export function employmentMonthEnd(start: PlainDate, count: number): PlainDate {
	const sameDay = start.add({ months: count });
	return sameDay.day < start.day ? sameDay : sameDay.subtract({ days: 1 });
}

/**
 * BUrlG §5(2): a fraction of ½ day or more becomes a whole day; smaller fractions stay, rounded to
 * two decimals: to nearest, or upwards with `roundUp` (a youth minimum share, #2135, whose single
 * final rounding goes upwards). The half-day rule always wins, since it never gives less.
 */
export function roundHalfDayUp(days: number, roundUp = false): number {
	const whole = Math.floor(days);
	if (days - whole >= HALF_DAY - 1e-9) return whole + 1;
	return roundUp ? roundDaysUp(days) : roundDays(days);
}

function roundDays(days: number): number {
	return Math.round(days * 100) / 100;
}

/** Rounded upwards to two decimals; float noise below 1e-6 of a hundredth does not round up. */
export function roundDaysUp(days: number): number {
	// Never -0, which would render as "-0" (a zero share of a mid-December hire).
	if (days <= 0) return 0;
	return Math.ceil(days * 100 - 1e-6) / 100;
}
