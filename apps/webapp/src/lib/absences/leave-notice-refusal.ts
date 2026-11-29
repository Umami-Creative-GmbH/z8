export type LeaveNoticeRefusalCode =
	| "employee_not_found"
	| "notice_incomplete"
	| "delivered_in_future"
	| "deadline_not_after_delivery"
	| "leave_year_after_delivery"
	| "delivery_details_required"
	| "notice_not_found"
	| "basis_required"
	| "already_assessed"
	// Z8 leave notices (#2083)
	| "deadline_basis_required"
	| "deadline_not_after_today"
	| "no_outstanding_days"
	| "notice_not_prepared"
	| "notice_not_delivered"
	| "already_acknowledged"
	// Corrected leave notices (#2086)
	| "correction_basis_required"
	| "deadline_unchanged"
	| "already_corrected"
	| "notice_suspended"
	| "correction_not_found"
	| "correction_mismatch"
	// Spec #2057 review (ADR 0010)
	| "deadline_in_leave_year"
	| "deadline_year_ended";

/** A leave notice, its delivery, acknowledgement or opportunity assessment that cannot be recorded. */
export class LeaveNoticeRefused extends Error {
	constructor(
		readonly code: LeaveNoticeRefusalCode,
		message: string,
	) {
		super(message);
	}
}
