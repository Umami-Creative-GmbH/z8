import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { complianceException } from "@/db/schema";
import { type Instant, instantFromDate, parseInstant } from "@/lib/datetime/temporal-core";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { ComplianceExceptionOwnRequest } from "@/lib/self-service-requests/own-request";
import type { SelfServiceRequestStatus } from "@/lib/self-service-requests/types";
import {
	complianceExceptionExpired,
	complianceExceptionInstant,
} from "./pending-compliance-exception";

/** The latest exceptions My Requests lists, as the central loader did. */
const OWN_REQUEST_LIMIT = 100;

/**
 * My Requests' compliance exception source (#2241, Approvals ADR 0006): the employee's own
 * compliance exceptions, latest 100, as the ArbZG limit each covers, its planned duration and its
 * validity window. View-only: they are requested and used from time tracking. A used exception
 * shows as the approval it was; one left undecided past its validity shows as expired, by
 * `complianceExceptionExpired`, which agrees with the "awaiting a decision" predicate the counts
 * use. The window is read to the microsecond PostgreSQL stores, so they agree at every instant.
 */
export async function listComplianceExceptionOwnRequests(
	input: OwnRequestSourceInput,
): Promise<ComplianceExceptionOwnRequest[]> {
	const rows = await (input.database ?? db)
		.select({
			id: complianceException.id,
			status: complianceException.status,
			exceptionType: complianceException.exceptionType,
			plannedDurationMinutes: complianceException.plannedDurationMinutes,
			validFrom: complianceExceptionInstant(complianceException.validFrom),
			validUntil: complianceExceptionInstant(complianceException.validUntil),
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
		const validUntil = parseInstant(row.validUntil);
		const status = ownStatus(row.status, validUntil, input.now);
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
				validFrom: parseInstant(row.validFrom).toString(),
				validUntil: validUntil.toString(),
			},
		};
	});
}

/** A used exception was approved first; an expired one passed its validity undecided. */
function ownStatus(
	status: (typeof complianceException.$inferSelect)["status"],
	validUntil: Instant,
	now: Instant,
): SelfServiceRequestStatus {
	if (status === "used") return "approved";
	if (complianceExceptionExpired({ status, validUntil }, now)) return "expired";
	return status;
}

function isoInstant(date: Date): string {
	return instantFromDate(date).toString();
}

function isoInstantOrNull(date: Date | null): string | null {
	return date ? isoInstant(date) : null;
}
