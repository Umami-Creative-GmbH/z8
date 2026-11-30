import { Temporal } from "temporal-polyfill";
import type { VacationAccrualType } from "@/db/schema/vacation";
import {
	compareInstants,
	dateFromInstant,
	type Instant,
	instantFromDate,
} from "@/lib/datetime/temporal-core";
import {
	clipAbsenceDayRange,
	countAbsenceDays,
	type IsWorkingDay,
	mondayToFriday,
} from "./absence-days";
import {
	allocateLeaveCharges,
	chargesByDay,
	type EarningYearLeave,
	establishedExpiry,
	type LeaveCharge,
	type LeaveExpiryClassification,
	leaveProtection,
} from "./earning-year-leave";
import { leaveItemKey, roundLeaveDays as round2 } from "./leave-item-key";
import { type ProratedAllowance, type ProratedEmployment, roundDaysUp } from "./prorated-allowance";
import type { AdditionalLeave } from "./severe-disability/additional-leave";
import type { AbsenceWithCategory, EarningYearBalance, VacationBalance } from "./types";
import { isAccrualPolicy } from "./vacation-policy-settings";

/** The fields of a vacation policy (`vacation_allowance`) a balance reads. */
export interface VacationAllowanceData {
	defaultAnnualDays: string; // decimal from DB
	accrualType: VacationAccrualType;
	allowCarryover: boolean;
	maxCarryoverDays: string | null; // decimal from DB
	carryoverExpiryMonths: number | null;
}

interface EmployeeAllowanceData {
	customAnnualDays: string | null; // decimal from DB
	customCarryoverDays: string | null; // decimal from DB
}

/**
 * The days a balance starts from before carryover and adjustments: on an annual policy the
 * vacation allowance (prorated in a start or exit year, `loadProratedVacationAllowances`), or
 * without one the custom or policy allowance; on an accrual policy 0, whose balance grows only
 * through its accrual adjustments (#1106), or the statutory floor's top-up (`accrualFloorTopUp`).
 */
export function startingAllowanceDays(input: {
	policy: Pick<VacationAllowanceData, "defaultAnnualDays" | "accrualType">;
	allowance?: Pick<ProratedAllowance, "days" | "accrualFloorDays"> | null;
	employeeAllowance?: Pick<EmployeeAllowanceData, "customAnnualDays"> | null;
	/** The year's posted accrual adjustments, which the statutory floor tops up (#2136). */
	accrualDays?: number;
}): number {
	if (isAccrualPolicy(input.policy))
		return input.accrualDays === undefined
			? 0
			: accrualFloorTopUp(input.allowance ?? null, input.accrualDays);
	if (input.allowance) return input.allowance.days;
	return input.employeeAllowance?.customAnnualDays
		? parseFloat(input.employeeAllowance.customAnnualDays)
		: parseFloat(input.policy.defaultAnnualDays);
}

/**
 * The days the statutory floor adds on an accrual policy (#2136): what the posted accrual adjustments
 * fall short of the year's floor (`ProratedAllowance.accrualFloorDays`), so the year's own days
 * are at least the floor. Derived on read and never written; once the monthly shares reach the
 * floor it adds nothing, so the floor is never counted twice. Manual adjustments come on top.
 */
export function accrualFloorTopUp(
	allowance: Pick<ProratedAllowance, "accrualFloorDays"> | null,
	accrualDays: number,
): number {
	const floor = allowance?.accrualFloorDays;
	return floor === undefined ? 0 : Math.max(0, round2(floor - accrualDays));
}

/** Approved vacation taken beyond the balance's days, to the hundredth; 0 when none (#1111). */
export function overdrawnVacationDays(usedDays: number, totalDays: number): number {
	return Math.max(0, Math.round((usedDays - totalDays) * 100) / 100);
}

/** Carried earning-year leave as the balance reads it (#2080). */
export type CarriedEarningYearLeave = EarningYearLeave & {
	/** The expiry job already removed this leave's unused days (`expired_at` set). */
	debited: boolean;
	/** Carried again at a later year-end; the successor holds the unused days. */
	carriedForward?: boolean;
	/**
	 * Days returned to HR review after their deadline (#2081): requestable without that deadline
	 * until HR decides. Keyed `review:<earning-year row id>`.
	 */
	underReview?: boolean;
};

/** The vacation year's own leave: its earning policy and how much of it is statutory. */
export interface OwnYearLeaveTerms {
	earningPolicyId: string | null;
	classification?: LeaveExpiryClassification;
	/**
	 * The employee's statutory days of the year: the policy's statutory minimum, converted to the
	 * working week and prorated like the allowance. A custom allowance never changes it.
	 */
	statutoryDays: number;
	/**
	 * The year's additional leave for severe disability (§ 208 SGB IX, #2139), on top of `days`:
	 * statutory leave earned under a German-designated policy (`earningPolicyId`), so it always
	 * keeps German protection, also when the year's earning policy (31 December) is not German.
	 */
	additionalLeave?: { days: number; earningPolicyId: string | null };
}

/**
 * The statutory days of the year's own leave (`OwnYearLeaveTerms.statutoryDays`): the share of
 * the earned days the statutory minimum makes up. With an effective statutory minimum (#2135) it
 * is that minimum's share of the full allowance, applied to the earned days; in a prorated year
 * the sum of each employment's statutory part (the whole minimum once it is floor-eligible:
 * waiting period complete, not leaving by 30 June), capped at one statutory minimum for the year
 * and rounded once; never more than the earned days; a youth minimum is statutory, never
 * extra contractual leave. On an accrual policy with a statutory floor (#2136) the floor is the
 * statutory part, capped at the earned days. Without one, the policy's ratio of statutory to
 * annual days applies.
 * A custom allowance is final, so its statutory days stay the statutory minimum.
 */
export function ownYearStatutoryDays(input: {
	policy: { defaultAnnualDays: string; statutoryMinimumDays: string };
	allowance: ProratedAllowance;
	/** The year's earned own days: the allowance and the accrual to date. */
	earnedDays: number;
}): number {
	const { allowance, earnedDays } = input;
	const custom = allowance.reason.kind === "none" && allowance.reason.cause === "custom_allowance";
	// An accrual policy's floor is its statutory part: never less, and the monthly shares'
	// rounding above it never becomes statutory (#2136).
	if (allowance.accrualFloorDays !== undefined)
		return round2(Math.max(0, Math.min(earnedDays, allowance.accrualFloorDays)));
	const effective = allowance.statutoryMinimum;
	if (effective?.youth) {
		if (custom) return effective.days;
		// Each employment's own statutory part, so a later one never reclassifies an earlier floor.
		const share =
			allowance.fullAllowance > 0 ? Math.min(1, effective.days / allowance.fullAllowance) : 1;
		const statutory =
			allowance.reason.kind === "prorated"
				? statutoryDaysOfEmployments(allowance.reason.employments, effective.days)
				: share * earnedDays;
		const clamped = Math.max(0, Math.min(earnedDays, statutory));
		// Rounded like the allowance: upwards once where the youth minimum raised it, so an
		// allowance that is all youth minimum never leaves 0.01 day as extra leave.
		return effective.youth.raisedAllowance ? roundDaysUp(clamped) : round2(clamped);
	}
	const statutoryMinimum = Number(input.policy.statutoryMinimumDays);
	const annual = Number(input.policy.defaultAnnualDays);
	if (custom) return statutoryMinimum;
	return annual > 0 ? (statutoryMinimum / annual) * earnedDays : statutoryMinimum;
}

/**
 * The statutory days of a prorated year's employments: their statutory parts summed, but never
 * more than one statutory minimum for the year (§ 6 Abs. 1 BUrlG rules out a second statutory
 * entitlement in the same calendar year). That minimum is the year's effective statutory minimum,
 * or a floor-eligible employment's own full minimum when it is larger.
 */
function statutoryDaysOfEmployments(
	employments: readonly ProratedEmployment[],
	yearMinimum: number,
): number {
	const sum = employments.reduce((total, employment) => total + employment.statutoryDays, 0);
	const flooredMinimum = Math.max(
		0,
		...employments
			.filter((employment) => employment.floorEligible)
			.map((employment) => employment.statutoryDays),
	);
	return Math.min(sum, Math.max(yearMinimum, flooredMinimum));
}

/**
 * The year's own earned days as earning-year leave, split only under separate terms. The
 * additional leave for severe disability is statutory and German-protected: under a German
 * earning policy it joins the statutory (or the whole) portion, which already has that
 * protection, on top of the statutory days (youth minimum included); under any other earning
 * policy it is a statutory portion of its own, under the German-designated policy it was earned
 * under, capped at the year's own days.
 */
export function ownYearLeave(
	year: number,
	days: number,
	terms: OwnYearLeaveTerms,
): EarningYearLeave[] {
	const additional = round2(Math.max(0, terms.additionalLeave?.days ?? 0));
	const own = Math.max(0, round2(days + additional));
	const base = {
		earningYear: year,
		earningPolicyId: terms.earningPolicyId,
		configuredExpiry: null,
	};
	if (terms.classification?.expiryRules !== "german" && additional > 0) {
		const additionalCapacity = Math.min(own, additional);
		return [
			{
				...base,
				key: leaveItemKey({ kind: "own", year, portion: "all" }),
				portion: "all",
				protection: leaveProtection("all", terms.classification),
				capacity: round2(own - additionalCapacity),
			},
			{
				...base,
				// Stored rows derive their protection from this policy and portion (`leaveProtection`).
				earningPolicyId: terms.additionalLeave?.earningPolicyId ?? null,
				key: leaveItemKey({ kind: "own", year, portion: "statutory" }),
				portion: "statutory",
				protection: "german_protection",
				capacity: additionalCapacity,
			},
		];
	}
	if (
		terms.classification?.expiryRules === "german" &&
		terms.classification.extraDaysSeparateTerms
	) {
		const statutory = Math.min(own, round2(Math.max(0, terms.statutoryDays) + additional));
		return [
			{
				...base,
				key: leaveItemKey({ kind: "own", year, portion: "statutory" }),
				portion: "statutory",
				protection: leaveProtection("statutory", terms.classification),
				capacity: statutory,
			},
			{
				...base,
				key: leaveItemKey({ kind: "own", year, portion: "extra" }),
				portion: "extra",
				protection: leaveProtection("extra", terms.classification),
				capacity: round2(own - statutory),
			},
		];
	}
	return [
		{
			...base,
			key: leaveItemKey({ kind: "own", year, portion: "all" }),
			portion: "all",
			protection: leaveProtection("all", terms.classification),
			capacity: own,
		},
	];
}

/**
 * The vacation days of each day of the year, from approved (and unless `settledOnly`, pending)
 * vacation, with historical usage charged on 1 January.
 */
export function vacationCharges(input: {
	absences: readonly AbsenceWithCategory[];
	year: number;
	isWorkingDay: IsWorkingDay;
	previouslyTakenDays: number;
	settledOnly?: boolean;
}): LeaveCharge[] {
	const charged = input.absences.filter(
		(absence) =>
			absence.category.countsAgainstVacation &&
			(absence.status === "approved" || (!input.settledOnly && absence.status === "pending")),
	);
	// Each request keeps its submission time: only a timely request protects dated leave (#2081).
	const charges = charged.flatMap((absence) => {
		// A record made without a request (a manager's record, an import) is judged by its dates.
		const submittedAt = absence.requestSubmittedAt
			? instantFromDate(absence.requestSubmittedAt)
			: undefined;
		return chargesByDay([absence], input.year, (_, date) => {
			const clipped = clipAbsenceDayRange(absence, { startDate: date, endDate: date });
			return clipped ? countAbsenceDays(clipped, input.isWorkingDay) : 0;
		}).map((charge) => (submittedAt ? { ...charge, submittedAt } : charge));
	});
	if (input.previouslyTakenDays > 0)
		charges.push({ date: `${input.year}-01-01`, days: input.previouslyTakenDays });
	return charges;
}

/** Carried leave's days in the balance at `now`, and its per-year view. */
function carriedLeaveBalances(
	carried: readonly CarriedEarningYearLeave[],
	used: ReadonlyMap<string, number>,
	now: Instant,
): { days: number; rows: EarningYearBalance[] } {
	let days = 0;
	const rows: EarningYearBalance[] = [];
	for (const item of carried) {
		const expiry = establishedExpiry(item);
		const expired = Boolean(expiry) && compareInstants(now, expiry as Instant) > 0;
		const usedDays = used.get(item.key) ?? 0;
		// A passed deadline leaves only the days used by it, whether or not the job already ran:
		// days a timely request held and later released go to HR review, never back here (#2081).
		const counted = expired ? usedDays : item.capacity;
		days += counted;
		rows.push({
			earningYear: item.earningYear,
			earningPolicyId: item.earningPolicyId,
			portion: item.portion,
			protection: item.protection,
			days: round2(counted),
			usedDays,
			remainingDays: expired ? 0 : round2(Math.max(0, item.capacity - usedDays)),
			expiryDate: expiry ? dateFromInstant(expiry) : null,
			expired,
			...(item.underReview ? { underReview: true } : {}),
			...(item.notice ? { noticeId: item.notice.noticeId } : {}),
		});
	}
	return { days: round2(days), rows };
}

/**
 * Calculate vacation balance for an employee
 *
 * @param organizationAllowance - Organization-wide vacation allowance
 * @param employeeAllowance - Employee-specific allowance overrides
 * @param absences - Absence entries for the employee
 * @param currentDate - Current date for carryover expiry check
 * @returns Vacation balance
 */
export function calculateVacationBalance({
	organizationAllowance,
	frozenCarryover,
	employeeAllowance,
	allowance,
	absences,
	isWorkingDay = mondayToFriday,
	currentDate,
	year,
	adjustmentTotal = 0,
	accrualDays,
	previouslyTakenDays = 0,
	timezone = "UTC",
	earningYearLeave,
	legacyCarryoverProtected = false,
	additionalLeave,
}: {
	/**
	 * The year's additional leave for severe disability (#2139): a statutory component of its own
	 * on top of the whole basic entitlement, on annual and accrual policies alike. Never part of
	 * the accrual adjustments, so it counts exactly once here.
	 */
	additionalLeave?: AdditionalLeave | null;
	organizationAllowance: VacationAllowanceData;
	/** Persisted terms of a newly committed transfer, including explicit no-expiry. */
	frozenCarryover?: {
		expiryDate: Date | null;
		expiredAt?: Date | null;
		timezone?: string;
	};
	employeeAllowance?: EmployeeAllowanceData | null;
	/**
	 * The employee's vacation allowance for the year, prorated in a year they join or leave
	 * (`loadProratedVacationAllowances`). Without it, the custom or the policy's full allowance.
	 */
	allowance?: ProratedAllowance;
	absences: AbsenceWithCategory[];
	/** The employee's working days; defaults to Monday to Friday. */
	isWorkingDay?: IsWorkingDay;
	currentDate: Date | Instant;
	year: number;
	previouslyTakenDays?: number;
	adjustmentTotal?: number; // Sum of all vacation adjustment events
	/** The accrual adjustments within `adjustmentTotal`, which the statutory floor tops up (#2136). */
	accrualDays?: number;
	timezone?: string;
	/**
	 * Earning-year leave carried into the year by committed transfers (#2080). Replaces
	 * `frozenCarryover`: each earning year counts by its own protection and deadline.
	 */
	earningYearLeave?: {
		carried: readonly CarriedEarningYearLeave[];
		/**
		 * Historical leave HR restored into this year (#2087): leave of its original earning year
		 * without a deadline. It counts beside `frozenCarryover` or legacy carryover when nothing
		 * else is carried.
		 */
		restored?: readonly CarriedEarningYearLeave[];
		ownYear: OwnYearLeaveTerms;
	};
	/**
	 * Legacy carryover (no committed transfer) whose earning policy is not designated for the
	 * policy's own terms: it stays outstanding regardless of the policy's permission or deadline.
	 */
	legacyCarryoverProtected?: boolean;
}): VacationBalance {
	const currentInstant = currentDate instanceof Date ? instantFromDate(currentDate) : currentDate;

	// 1. Calculate total annual days: the (prorated) allowance, or on an accrual policy the youth
	// floor's top-up (#2136), else 0
	const allowanceDays = startingAllowanceDays({
		policy: organizationAllowance,
		allowance,
		employeeAllowance,
		accrualDays,
	});
	const additionalLeaveDays = additionalLeave?.days ?? 0;
	let totalDays = allowanceDays + additionalLeaveDays;

	// 2. Add carryover days from previous year (if not expired)
	let carryoverDays = 0;
	let carryoverExpiryDate: Date | undefined;

	let earningYears: EarningYearBalance[] | undefined;
	const restored = earningYearLeave?.restored ?? [];
	const chargedTo = (items: readonly CarriedEarningYearLeave[], ownYear: OwnYearLeaveTerms) =>
		allocateLeaveCharges(
			[...items, ...ownYearLeave(year, allowanceDays + adjustmentTotal, ownYear)],
			vacationCharges({ absences, year, isWorkingDay, previouslyTakenDays }),
			timezone,
		).used;
	if (earningYearLeave?.carried.length) {
		const items = [...earningYearLeave.carried, ...restored];
		const carried = carriedLeaveBalances(
			items,
			chargedTo(items, earningYearLeave.ownYear),
			currentInstant,
		);
		carryoverDays = carried.days;
		totalDays += carried.days;
		earningYears = carried.rows;
		const upcoming = carried.rows
			.filter((row) => row.expiryDate && !row.expired && row.remainingDays > 0)
			.map((row) => row.expiryDate as Date)
			.toSorted((a, b) => a.getTime() - b.getTime())[0];
		carryoverExpiryDate =
			upcoming ??
			carried.rows
				.filter((row) => row.expiryDate && row.expired)
				.map((row) => row.expiryDate as Date)
				.toSorted((a, b) => b.getTime() - a.getTime())[0];
	} else if (frozenCarryover) {
		carryoverExpiryDate = frozenCarryover.expiryDate ?? undefined;
		if (
			!frozenCarryover.expiredAt &&
			(!frozenCarryover.expiryDate ||
				compareInstants(currentInstant, instantFromDate(frozenCarryover.expiryDate)) <= 0)
		) {
			carryoverDays = Number(employeeAllowance?.customCarryoverDays ?? 0);
			totalDays += carryoverDays;
		}
	} else if (
		(organizationAllowance.allowCarryover || legacyCarryoverProtected) &&
		employeeAllowance?.customCarryoverDays
	) {
		const carryover = parseFloat(employeeAllowance.customCarryoverDays);

		if (organizationAllowance.carryoverExpiryMonths && !legacyCarryoverProtected) {
			const carryoverExpiryInstant = Temporal.PlainDate.from({
				year,
				month: 1,
				day: 1,
			})
				.add({ months: organizationAllowance.carryoverExpiryMonths })
				.toZonedDateTime(timezone)
				.toInstant()
				.subtract({ milliseconds: 1 });

			// Only add carryover if not expired
			if (compareInstants(currentInstant, carryoverExpiryInstant) <= 0) {
				carryoverDays = carryover;
				totalDays += carryover;
			}

			// Convert back to Date for VacationBalance interface
			carryoverExpiryDate = dateFromInstant(carryoverExpiryInstant);
		} else {
			// No expiry, add full carryover
			carryoverDays = carryover;
			totalDays += carryover;
		}
	}
	// Restored historical leave without carried earning-year leave beside it (#2087).
	if (earningYearLeave && !earningYearLeave.carried.length && restored.length) {
		const restoredBalance = carriedLeaveBalances(
			restored,
			chargedTo(restored, earningYearLeave.ownYear),
			currentInstant,
		);
		carryoverDays = round2(carryoverDays + restoredBalance.days);
		totalDays += restoredBalance.days;
		earningYears = restoredBalance.rows;
	}

	// 3. Add adjustments (sum of manual and accrual adjustment events)
	totalDays += adjustmentTotal;

	// 4. Absence days of approved (used) and pending vacation inside the calendar year
	const calendarYear = { startDate: `${year}-01-01`, endDate: `${year}-12-31` };
	const vacationDaysInYear = (status: AbsenceWithCategory["status"]) =>
		absences.reduce((sum, absence) => {
			if (absence.status !== status || !absence.category.countsAgainstVacation) return sum;
			const clipped = clipAbsenceDayRange(absence, calendarYear);
			return clipped ? sum + countAbsenceDays(clipped, isWorkingDay) : sum;
		}, 0);
	const usedDays = vacationDaysInYear("approved") + previouslyTakenDays;

	// 5. Calculate pending days (pending requests that count against vacation)
	const pendingDays = vacationDaysInYear("pending");

	// 6. Calculate remaining days
	const remainingDays = Math.max(0, totalDays - usedDays - pendingDays);

	// 7. Overdrawn vacation: approved vacation beyond the balance, shown but never reclaimed (#1111)
	const overdrawnDays = overdrawnVacationDays(usedDays, totalDays);

	return {
		year,
		totalDays,
		allowanceDays,
		usedDays,
		...(previouslyTakenDays !== 0 ? { previouslyTakenDays } : {}),
		pendingDays,
		remainingDays,
		overdrawnDays,
		carryoverDays: carryoverDays > 0 ? carryoverDays : undefined,
		carryoverExpiryDate,
		...(carryoverExpiryDate
			? { carryoverExpiryTimezone: frozenCarryover?.timezone ?? timezone }
			: {}),
		...(allowance
			? {
					allowance:
						// The statutory floor raised the accrual (#2136): the explanation says from what.
						isAccrualPolicy(organizationAllowance) && allowanceDays > 0 && accrualDays !== undefined
							? { ...allowance, accrualFloorRaisedFrom: round2(accrualDays) }
							: allowance,
				}
			: {}),
		...(earningYears?.length ? { earningYears } : {}),
	};
}

/**
 * Check if employee has sufficient vacation balance for a request
 *
 * @param balance - Current vacation balance
 * @param requestedDays - Number of days being requested
 * @returns True if sufficient balance
 */
export function hasSufficientBalance(balance: VacationBalance, requestedDays: number): boolean {
	return balance.remainingDays >= requestedDays;
}

/** Annual carryover excludes approved and explicitly recorded historical usage; pending requests do not settle usage. */
export function calculateCarryoverDays(input: {
	totalAllowance: number;
	usedDays: number;
	previouslyTakenDays: number;
	maxCarryoverDays: string | null;
}) {
	const remaining = Math.max(0, input.totalAllowance - input.usedDays - input.previouslyTakenDays);
	const cap = input.maxCarryoverDays === null ? remaining : Number(input.maxCarryoverDays);
	return {
		remaining,
		applied: Math.min(remaining, cap),
		capped: remaining > cap,
	};
}
