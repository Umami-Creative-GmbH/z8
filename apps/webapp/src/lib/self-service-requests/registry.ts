import "server-only";

import { listAbsenceOwnRequests } from "@/lib/absences/own-request-source";
import { listOwnTimeCorrections } from "@/lib/approvals/server/own-time-corrections";
import { listComplianceExceptionOwnRequests } from "@/lib/compliance/own-request-source";
import { listPersonalDetailsOwnRequests } from "@/lib/organization/personal-details/personal-details";
import { listEarlierExpenseClaimOwnRequests } from "@/lib/travel-expenses/earlier-claim-own-request-source";
import { dateFromInstant, instantFromDate } from "@/lib/datetime/temporal-core";
import { listExpenseReportOwnRequests } from "@/lib/travel-expenses/report-own-requests";
import {
	type AggregateOwnRequestsInput,
	aggregateOwnRequests,
	type OwnRequestSourceInput,
	type OwnRequestSources,
} from "./aggregate-own-requests";
import { LEGACY_REQUEST_LOADERS, type LegacyRequestKind } from "./get-self-service-requests";
import type { LegacyOwnRequest, OwnRequestFeed } from "./own-request";
import type { SelfServiceRequestItem } from "./types";

/**
 * The source of each kind of the employee's own requests (Approvals ADR 0006),
 * keyed on the self-service request source type. Each owning context lists
 * its kind; a kind not yet moved there is still listed by the central loader,
 * as a legacy case (spec #2233). A kind left out is a type error.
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

/**
 * Transitional: a kind's requests from today's loader, in the envelope with
 * their display text carried as it was. The loader reads the application
 * database, whatever database the input names.
 */
function legacySource<Kind extends LegacyRequestKind>(kind: Kind) {
	return async (input: OwnRequestSourceInput): Promise<LegacyOwnRequest<Kind>[]> => {
		const items = await LEGACY_REQUEST_LOADERS[kind]({
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			now: dateFromInstant(input.now),
		});
		return items.map((item) => legacyOwnRequest(kind, item));
	};
}

function legacyOwnRequest<Kind extends LegacyRequestKind>(
	kind: Kind,
	item: SelfServiceRequestItem,
): LegacyOwnRequest<Kind> {
	// Today's loaders key some kinds as `<kind>:<id>`; the envelope's id is unique within its kind.
	const prefix = `${kind}:`;
	return {
		sourceType: kind,
		id: item.id.startsWith(prefix) ? item.id.slice(prefix.length) : item.id,
		status: item.status,
		submittedAt: instantFromDate(item.submittedAt).toString(),
		resolvedAt: item.resolvedAt ? instantFromDate(item.resolvedAt).toString() : null,
		decisionReason: item.decisionReason,
		actions: item.availableActions,
		href: item.sourceHref,
		legacy: {
			sourceId: item.sourceId,
			title: item.title,
			subtitle: item.subtitle,
			...(item.details ? { details: item.details } : {}),
		},
	};
}
