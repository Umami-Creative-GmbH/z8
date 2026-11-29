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

export type SevereDisabilityStatusView = {
	employeeId: string;
	/** Whose record it is, so a holder arriving by link knows. */
	employeeName: string;
	/** Today in the organization's timezone, the form's default valid-from. */
	today: string;
	/** Oldest first. */
	periods: SevereDisabilityPeriodView[];
	history: SevereDisabilityHistoryEntry[];
};

export type SevereDisabilityRefusalCode =
	/** No such employee or period in this organization. */
	| "not_found"
	/** The actor lacks the severe disability permission. */
	| "not_allowed"
	/** A date is no calendar date, or the period ends before it starts. */
	| "invalid_dates"
	/** The period overlaps another of the employee's periods. */
	| "overlap";

export class SevereDisabilityRefusal extends Error {
	constructor(
		readonly code: SevereDisabilityRefusalCode,
		message: string,
	) {
		super(message);
		this.name = "SevereDisabilityRefusal";
	}
}
