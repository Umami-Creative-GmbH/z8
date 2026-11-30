import type { SevereDisabilityNotRestoredReason } from "@/db/schema/severe-disability";

/**
 * The severe disability module's public types (#2138, spec #2062). Client-safe:
 * the vacation settings UI renders these views and words these refusals.
 */

/** One employee's record in one organization: what every read and write is scoped by. */
export type SevereDisabilityScope = { organizationId: string; employeeId: string };

/** The scope of an operation for an acting user; the module resolves their permission itself. */
export type SevereDisabilityActorScope = SevereDisabilityScope & { actorUserId: string };

/** Dates as `YYYY-MM-DD`; `validUntil` is the last eligible day, null while open-ended. */
export type SevereDisabilityDates = { validFrom: string; validUntil: string | null };

/** One recorded period, with who recorded and last changed it. */
export type SevereDisabilityPeriodView = SevereDisabilityDates & {
	id: string;
	createdAt: string;
	createdBy: string | null;
	createdByName: string | null;
	updatedAt: string;
	updatedBy: string | null;
	updatedByName: string | null;
};

/** One audited write of the record, newest first; dates only. */
export type SevereDisabilityHistoryEntry = SevereDisabilityDates & {
	id: string;
	action: "recorded" | "changed" | "removed";
	/** The dates before a change; null for a recording or removal. */
	previous: SevereDisabilityDates | null;
	performedBy: string;
	performedByName: string | null;
	/** ISO instant. */
	at: string;
};

/**
 * The days of additional leave HR states the employee's custom allowance or manual adjustments
 * of a leave year already include (#2140). A year without one states 0.
 */
export type AlreadyGrantedDaysView = {
	leaveYear: number;
	days: number;
	/** ISO instant of the last change. */
	updatedAt: string;
	updatedByName: string | null;
};

/** One audited statement of already granted days, newest first; the year and days only. */
export type AlreadyGrantedHistoryEntry = {
	id: string;
	leaveYear: number;
	days: number;
	/** The days stated before; 0 when there were none. */
	previousDays: number;
	performedBy: string;
	performedByName: string | null;
	/** ISO instant. */
	at: string;
};

export type SevereDisabilityStatusView = {
	employeeId: string;
	/** Whose record it is, so a holder arriving by link knows. */
	employeeName: string;
	/** Today in the organization's timezone, the form's default valid-from. */
	today: string;
	/** Oldest first. */
	periods: SevereDisabilityPeriodView[];
	history: SevereDisabilityHistoryEntry[];
	/** Only the years with days stated, oldest first (#2140). */
	alreadyGranted: AlreadyGrantedDaysView[];
	alreadyGrantedHistory: AlreadyGrantedHistoryEntry[];
};

export type SevereDisabilityRefusalCode =
	/** No such employee or period in this organization. */
	| "not_found"
	/** The actor lacks the severe disability permission. */
	| "not_allowed"
	/** A date is no calendar date, or the period ends before it starts. */
	| "invalid_dates"
	/** The period overlaps another of the employee's periods. */
	| "overlap"
	/** Already granted days are no amount from 0 to 999.99 in hundredths, or the year is invalid (#2140). */
	| "invalid_days"
	/**
	 * Positive already granted days for a year without a status period, or without a custom
	 * allowance or manual adjustment that could include them (#2140).
	 */
	| "no_basis";

export class SevereDisabilityRefusal extends Error {
	constructor(
		readonly code: SevereDisabilityRefusalCode,
		message: string,
	) {
		super(message);
		this.name = "SevereDisabilityRefusal";
	}
}

/** HR's decision on a historical difference of a committed leave year (#2141). */
export type SevereDisabilityLeaveReviewView = {
	id: string;
	decision: "restored" | "not_restored";
	restoredDays: number;
	/** The leave year the restored days count in; null unless restored. */
	restoredIntoYear: number | null;
	/** Why no restoration is made, from a fixed list; null on a restoration. */
	reasonCode: SevereDisabilityNotRestoredReason | null;
	/** ISO instant. */
	decidedAt: string;
	decidedBy: string | null;
	decidedByName: string | null;
};

/**
 * The additional leave for severe disability (§ 208 SGB IX) the records derive for a committed
 * leave year beyond what it was committed with and what earlier decisions covered (#2141): pending
 * while `review` is null, neither outstanding nor spendable. Only holders of the severe disability
 * permission see it.
 */
export type SevereDisabilityLeaveDifferenceView = {
	employeeId: string;
	earningYear: number;
	/** The days the year was committed with, plus earlier decided differences. */
	committedDays: number;
	/** What the records derived when it was listed or decided. */
	derivedDays: number;
	differenceDays: number;
	review: SevereDisabilityLeaveReviewView | null;
};

export type SevereDisabilityLeaveReviewRefusalCode =
	/** The actor lacks the severe disability permission. */
	| "not_allowed"
	/** No such employee, or no pending difference for the year. */
	| "not_found"
	/** The difference changed since HR opened it (another baseline or derived total). */
	| "difference_changed"
	/** HR already decided this difference. */
	| "already_reviewed"
	/** No restoration needs one of the fixed reasons. */
	| "reason_required";

export class SevereDisabilityLeaveReviewRefusal extends Error {
	constructor(
		readonly code: SevereDisabilityLeaveReviewRefusalCode,
		message: string,
	) {
		super(message);
		this.name = "SevereDisabilityLeaveReviewRefusal";
	}
}
