/**
 * The severe disability module's public types (#2138, spec #2062). Client-safe:
 * the vacation settings UI renders these views and words these refusals.
 */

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
