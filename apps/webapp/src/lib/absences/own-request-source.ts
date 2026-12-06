import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { absenceCategory, absenceEntry, employee } from "@/db/schema";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { AbsenceOwnRequest } from "@/lib/self-service-requests/own-request";
import type { SelfServiceRequestAction } from "@/lib/self-service-requests/types";

/** The latest absence requests My Requests lists. */
const OWN_REQUEST_LIMIT = 100;

/**
 * My Requests' absence source (#2236, Approvals ADR 0006): the employee's own
 * latest 100 absence requests in the organization, as typed facts (the name of
 * its category, when the category is the organization's own, and the inclusive
 * range of plain dates). A pending request
 * can be cancelled, and a rejected one asks for a fix. Read on the caller's
 * database or transaction.
 */
export async function listAbsenceOwnRequests(
	input: OwnRequestSourceInput,
): Promise<AbsenceOwnRequest[]> {
	const database = input.database ?? db;
	const rows = await database
		.select({
			id: absenceEntry.id,
			status: absenceEntry.status,
			startDate: absenceEntry.startDate,
			endDate: absenceEntry.endDate,
			rejectionReason: absenceEntry.rejectionReason,
			approvedAt: absenceEntry.approvedAt,
			createdAt: absenceEntry.createdAt,
			updatedAt: absenceEntry.updatedAt,
			categoryName: absenceCategory.name,
		})
		.from(absenceEntry)
		// Only the organization's own category names it: another organization's category names
		// nothing, and the request is still listed.
		.leftJoin(
			absenceCategory,
			and(
				eq(absenceCategory.id, absenceEntry.categoryId),
				eq(absenceCategory.organizationId, input.organizationId),
			),
		)
		// Only the organization's own employee: a row stored under another organization never leaks.
		.innerJoin(
			employee,
			and(
				eq(employee.id, absenceEntry.employeeId),
				eq(employee.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(absenceEntry.organizationId, input.organizationId),
				eq(absenceEntry.employeeId, input.employeeId),
			),
		)
		.orderBy(desc(absenceEntry.createdAt))
		.limit(OWN_REQUEST_LIMIT);

	return rows.map((row) => {
		const resolvedAt =
			row.status === "approved"
				? row.approvedAt
				: row.status === "rejected"
					? (row.approvedAt ?? row.updatedAt)
					: null;
		return {
			sourceType: "absence",
			id: row.id,
			status: row.status,
			submittedAt: instantFromDate(row.createdAt).toString(),
			resolvedAt: resolvedAt ? instantFromDate(resolvedAt).toString() : null,
			decisionReason: row.rejectionReason,
			actions: absenceActions(row.status),
			href: "/absences",
			facts: { categoryName: row.categoryName, startDate: row.startDate, endDate: row.endDate },
		};
	});
}

function absenceActions(status: AbsenceOwnRequest["status"]): SelfServiceRequestAction[] {
	if (status === "pending") return ["cancel", "view"];
	if (status === "rejected") return ["fix", "view"];
	return ["view"];
}
