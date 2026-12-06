import "server-only";

import { listAbsenceOwnRequests } from "@/lib/absences/own-request-source";
import { listOwnTimeCorrections } from "@/lib/approvals/server/own-time-corrections";
import { listComplianceExceptionOwnRequests } from "@/lib/compliance/own-request-source";
import { listPersonalDetailsOwnRequests } from "@/lib/organization/personal-details/personal-details";
import { listEarlierExpenseClaimOwnRequests } from "@/lib/travel-expenses/earlier-claim-own-request-source";
import { listExpenseReportOwnRequests } from "@/lib/travel-expenses/report-own-requests";
import {
	type AggregateOwnRequestsInput,
	aggregateOwnRequests,
	type OwnRequestSources,
} from "./aggregate-own-requests";
import type { OwnRequestFeed } from "./own-request";

/**
 * The source of each kind of the employee's own requests (Approvals ADR 0006),
 * keyed on the self-service request source type. Each owning context lists
 * its kind; a kind left out is a type error.
 */
export const OWN_REQUEST_SOURCES = {
	time_correction: listOwnTimeCorrections,
	absence: listAbsenceOwnRequests,
	/**
	 * Earlier expense claims: with expense reports, the two halves of the
	 * `travel_expense` approval workflow type.
	 */
	travel_expense_claim: listEarlierExpenseClaimOwnRequests,
	travel_expense_report: listExpenseReportOwnRequests,
	compliance_exception: listComplianceExceptionOwnRequests,
	personal_details_change: listPersonalDetailsOwnRequests,
} satisfies OwnRequestSources;

/** The employee's own requests of every kind (or the selected ones), merged, counted and ordered. */
export function listMyOwnRequests(input: AggregateOwnRequestsInput): Promise<OwnRequestFeed> {
	return aggregateOwnRequests(OWN_REQUEST_SOURCES, input);
}
