import type { EarningYearLeavePortion } from "@/db/schema/vacation";
import type { LeaveProtection } from "./earning-year-leave";
import type { ProratedAllowance } from "./prorated-allowance";
import type { AdditionalLeave } from "./severe-disability/additional-leave";

// Legacy half-day compatibility period for absence forms and stored requests.
export type DayPeriod = "full_day" | "am" | "pm";
export type SickDetail = "child_sick" | "with_certificate" | "without_certificate" | "other";

export type AbsenceDurationKind = "full_day" | "partial_day";

export interface VacationBalance {
	year: number;
	totalDays: number; // Annual allowance (default + custom + carryover + adjustments)
	/**
	 * The days of the vacation allowance in 	otalDays: the custom or policy allowance, prorated in
	 * a start or exit year (#1110), or 0 on an accrual policy, whose accrual adjustments carry it
	 * (#1106).
	 */
	allowanceDays: number;
	/** Historical usage included in usedDays; never changes allowanceDays. */
	previouslyTakenDays?: number;
	usedDays: number; // Approved absences and historical usage taken
	pendingDays: number; // Pending requests
	remainingDays: number; // Available to request; never below 0
	/**
	 * Approved vacation taken beyond `totalDays` (overdrawn vacation, #1111). Shown to admins and
	 * managers for information only: it is never reclaimed or deducted.
	 */
	overdrawnDays: number;
	carryoverDays?: number; // From previous year
	carryoverExpiryDate?: Date;
	carryoverExpiryTimezone?: string; // When carryover expires
	/** The vacation allowance in `totalDays` and why it is prorated or full (#1110). */
	allowance?: ProratedAllowance;
	/**
	 * Leave carried in from earlier years, one entry per earning year and portion, in charge order
	 * (#2080). Present when committed transfers carry earning-year leave into this year.
	 */
	earningYears?: EarningYearBalance[];
	/**
	 * The additional leave for severe disability (§ 208 SGB IX, #2139) already in `totalDays`.
	 * Present only for the employee and holders of the severe disability permission
	 * (`balanceView`); everyone else sees only the totals.
	 */
	additionalLeave?: AdditionalLeave;
}

/**
 * A vacation balance as anyone but the employee and holders of the severe disability permission
 * sees it (#2139, `balanceView`): totals only, the same for every employee.
 */
export type VacationBalanceTotals = Pick<
	VacationBalance,
	| "year"
	| "totalDays"
	| "usedDays"
	| "previouslyTakenDays"
	| "pendingDays"
	| "remainingDays"
	| "overdrawnDays"
	| "carryoverDays"
	| "carryoverExpiryDate"
	| "carryoverExpiryTimezone"
> & { totalsOnly: true };

/** A balance a response carries: the whole balance, or totals only (`balanceView`). */
export type VacationBalanceView = VacationBalance | VacationBalanceTotals;

/** Carried leave of one earning year (and portion) in a vacation year (#2080). */
export interface EarningYearBalance {
	earningYear: number;
	/** The vacation policy the days were earned under; null when it is no longer known. */
	earningPolicyId: string | null;
	portion: EarningYearLeavePortion;
	/** `unclassified`/`german_protection` days stay outstanding; the others follow the policy terms. */
	protection: LeaveProtection;
	/** Days carried into this year, after any expiry already applied. */
	days: number;
	/** Vacation of this year charged to these days. */
	usedDays: number;
	/** Days still available to request from this earning year. */
	remainingDays: number;
	/** The established deadline (last valid instant); null when none is established. */
	expiryDate: Date | null;
	/** The established deadline has passed; unused days no longer count. */
	expired: boolean;
	/**
	 * Days a timely request held beyond their deadline, returned to HR review when it was denied
	 * or cancelled (#2081). Requestable until HR decides; no deadline applies meanwhile.
	 */
	underReview?: boolean;
	/** The leave notice whose deadline dates these days (#2084); absent for other leave. */
	noticeId?: string;
}

export interface AbsenceRequest {
	categoryId: string;
	startDate: string; // YYYY-MM-DD format
	startPeriod: DayPeriod;
	endDate: string; // YYYY-MM-DD format
	endPeriod: DayPeriod;
	durationKind?: AbsenceDurationKind;
	startTime?: string;
	endTime?: string;
	notes?: string;
	sickDetail?: SickDetail;
	/** The colleague covering while the employee is away (#1011). */
	deputyEmployeeId?: string;
}

export interface EmployeeAllowanceUpdate {
	employeeId: string;
	year: number;
	customAnnualDays?: number;
	customCarryoverDays?: number;
	adjustmentDays?: number;
	adjustmentReason?: string;
}

export interface AbsenceWithCategory {
	id: string;
	employeeId: string;
	startDate: string; // YYYY-MM-DD format
	startPeriod: DayPeriod;
	endDate: string; // YYYY-MM-DD format
	endPeriod: DayPeriod;
	status: "pending" | "approved" | "rejected";
	notes: string | null;
	sickDetail: SickDetail | null;
	category: {
		id: string;
		name: string;
		type: string;
		color: string | null;
		countsAgainstVacation: boolean;
		/** Absences of this category must name a deputy (#1011). */
		deputyRequired?: boolean;
	};
	/** Who covers while the employee is away (#1011); loaded where it is shown. */
	deputy?: { id: string; name: string; canOpenProfile?: boolean } | null;
	approvedBy: string | null;
	approvedAt: Date | null;
	rejectionReason: string | null;
	createdAt: Date;
	/** When the employee submitted the request; null when recorded without one (#2081). */
	requestSubmittedAt?: Date | null;
}

/** An absence with its absence days, resolved on the server (Absences ADR 0001). */
export interface AbsenceWithDays extends AbsenceWithCategory {
	absenceDays: number;
}

export interface Holiday {
	id: string;
	name: string;
	startDate: Date;
	endDate: Date;
	categoryId: string;
}

/** One reviewed problem period of a vacation balance configuration. */
export interface VacationConfigurationProblemPeriod {
	startDate: string;
	endDate: string;
	policyIds?: string[];
	/**
	 * `zero_working_days`: the effective work policy explicitly schedules no working days, so the
	 * allowance cannot be converted to the working week (Absences ADR 0003).
	 */
	reason?: "incompatible_transition" | "zero_working_days";
	/** The work policy of a `zero_working_days` period. */
	workPolicyId?: string | null;
}

/** Whether the required employee policy periods can produce a reliable balance. */
export type VacationBalanceConfiguration =
	| { status: "resolved" | "legacy" }
	| {
			status: "missing" | "conflict";
			periods: VacationConfigurationProblemPeriod[];
	  };

/** A conflict that comes from a work schedule without working days, not from vacation policies. */
export function hasZeroWorkingDaysSchedule(
	configuration: VacationBalanceConfiguration | undefined | null,
): boolean {
	return (
		configuration?.status === "conflict" &&
		configuration.periods.some((period) => period.reason === "zero_working_days")
	);
}

/** Human-readable refusal for reviewed operations that require a known allowance. */
export function vacationConfigurationProblem(
	configuration: VacationBalanceConfiguration | undefined | null,
): string {
	if (hasZeroWorkingDaysSchedule(configuration))
		return "A work schedule without working days requires review for the selected year.";
	return configuration?.status === "conflict"
		? "Conflicting vacation policies require review for the selected year."
		: "Missing vacation policy coverage requires review for the selected year.";
}
