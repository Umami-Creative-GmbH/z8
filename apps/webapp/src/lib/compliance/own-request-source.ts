import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { complianceException } from "@/db/schema";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { ComplianceExceptionOwnRequest } from "@/lib/self-service-requests/own-request";
import type { SelfServiceRequestStatus } from "@/lib/self-service-requests/types";
import { complianceExceptionExpired } from "./pending-compliance-exception";

/** The latest exceptions My Requests lists, as the central loader did. */
const OWN_REQUEST_LIMIT = 100;

type ComplianceExceptionRow = Pick<
	typeof complianceException.$inferSelect,
	| "id"
	| "status"
	| "exceptionType"
	| "plannedDurationMinutes"
	| "validFrom"
	| "validUntil"
	| "approvedAt"
	| "rejectedAt"
	| "rejectionReason"
	| "createdAt"
>;

/**
 * My Requests' compliance exception source (#2241, Approvals ADR 0006): the employee's own
 * compliance exceptions, latest 100, as the ArbZG limit each covers, its planned duration and its
 * validity window. View-only: they are requested and used from time tracking. A used exception
 * shows as the approval it was; one left undecided past its validity shows as expired, by
 * `complianceExceptionExpired`, which agrees with the "awaiting a decision" predicate the counts use.
 */
export async function listComplianceExceptionOwnRequests(
	input: OwnRequestSourceInput,
): Promise<ComplianceExceptionOwnRequest[]> {
	const rows: ComplianceExceptionRow[] = await (input.database ?? db)
		.select({
			id: complianceException.id,
			status: complianceException.status,
			exceptionType: complianceException.exceptionType,
			plannedDurationMinutes: complianceException.plannedDurationMinutes,
			validFrom: complianceException.validFrom,
			validUntil: complianceException.validUntil,
			approvedAt: complianceException.approvedAt,
			rejectedAt: complianceException.rejectedAt,
			rejectionReason: complianceException.rejectionReason,
			createdAt: complianceException.createdAt,
		})
		.from(complianceException)
		.where(
			and(
				eq(complianceException.organizationId, input.organizationId),
				eq(complianceException.employeeId, input.employeeId),
			),
		)
		.orderBy(desc(complianceException.createdAt))
		.limit(OWN_REQUEST_LIMIT);

	return rows.map((row) => {
		const status = ownStatus(row, input);
		return {
			sourceType: "compliance_exception",
			id: row.id,
			status,
			submittedAt: isoInstant(row.createdAt),
			resolvedAt:
				status === "approved"
					? isoInstantOrNull(row.approvedAt)
					: status === "rejected"
						? isoInstantOrNull(row.rejectedAt)
						: null,
			// The approver's words on a rejection.
			decisionReason: status === "rejected" ? row.rejectionReason : null,
			actions: ["view"],
			href: "/time-tracking",
			facts: {
				exceptionType: row.exceptionType,
				plannedDurationMinutes: row.plannedDurationMinutes,
				validFrom: isoInstant(row.validFrom),
				validUntil: isoInstant(row.validUntil),
			},
		};
	});
}

/** A used exception was approved first; an expired one passed its validity undecided. */
function ownStatus(
	row: ComplianceExceptionRow,
	input: Pick<OwnRequestSourceInput, "now">,
): SelfServiceRequestStatus {
	if (row.status === "used") return "approved";
	if (
		complianceExceptionExpired(
			{ status: row.status, validUntil: instantFromDate(row.validUntil) },
			input.now,
		)
	) {
		return "expired";
	}
	return row.status;
}

function isoInstant(date: Date): string {
	return instantFromDate(date).toString();
}

function isoInstantOrNull(date: Date | null): string | null {
	return date ? isoInstant(date) : null;
}
