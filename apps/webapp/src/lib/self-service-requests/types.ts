export type SelfServiceRequestSourceType =
	| "time_correction"
	| "absence"
	/**
	 * Earlier expense claims (#2239): with expense reports, the two halves of the
	 * `travel_expense` approval workflow type.
	 */
	| "travel_expense_claim"
	| "travel_expense_report"
	| "compliance_exception"
	| "personal_details_change";

/**
 * `returned`: an expense report a reviewer sent back for changes, waiting for the employee.
 * `expired`: a compliance exception whose 24-hour validity window passed undecided.
 * `withdrawn`: a personal details change request the employee took back before its decision.
 */
export type SelfServiceRequestStatus =
	| "pending"
	| "returned"
	| "approved"
	| "rejected"
	| "expired"
	| "withdrawn"
	| "cancelled";

export type SelfServiceRequestAction = "view" | "fix" | "cancel";

export type ComplianceExceptionKind =
	| "rest_period"
	| "overtime_daily"
	| "overtime_weekly"
	| "overtime_monthly";

export interface SelfServiceRequestCounts {
	pending: number;
	requiredFixes: number;
	recentDecisions: number;
	total: number;
}
