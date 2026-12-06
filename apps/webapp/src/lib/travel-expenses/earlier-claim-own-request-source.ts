import "server-only";

import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { travelExpenseClaim, travelExpenseDecisionLog } from "@/db/schema";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { EarlierExpenseClaimOwnRequest } from "@/lib/self-service-requests/own-request";

/** The latest claims listed; older ones stay on the Travel Expenses pages. */
const EARLIER_CLAIMS_LIMIT = 100;

/**
 * My Requests' earlier expense claims source (#2239, Approvals ADR 0006): the
 * employee's own legacy travel expense claims once submitted, the latest 100,
 * with their type, destination, amount and currency. A submitted claim is
 * pending; a decided one carries its latest decision's reason, else the
 * approver's note. An earlier claim is read-only once submitted: a rejection
 * is final, so it is viewed, never fixed.
 */
export async function listEarlierExpenseClaimOwnRequests(
	input: OwnRequestSourceInput,
): Promise<EarlierExpenseClaimOwnRequest[]> {
	const database = input.database ?? db;
	const claims = await database.query.travelExpenseClaim.findMany({
		columns: {
			id: true,
			type: true,
			status: true,
			destinationCity: true,
			destinationCountry: true,
			calculatedAmount: true,
			calculatedCurrency: true,
			submittedAt: true,
			decidedAt: true,
			createdAt: true,
		},
		where: and(
			eq(travelExpenseClaim.organizationId, input.organizationId),
			eq(travelExpenseClaim.employeeId, input.employeeId),
			ne(travelExpenseClaim.status, "draft"),
		),
		with: {
			decisionLogs: {
				columns: { reason: true, comment: true },
				where: eq(travelExpenseDecisionLog.organizationId, input.organizationId),
				orderBy: [desc(travelExpenseDecisionLog.createdAt)],
				limit: 1,
			},
		},
		orderBy: [desc(travelExpenseClaim.createdAt)],
		limit: EARLIER_CLAIMS_LIMIT,
	});

	return claims.flatMap((claim) => {
		if (claim.status === "draft") return [];
		const [latestDecision] = claim.decisionLogs;
		return [
			{
				sourceType: "travel_expense_claim",
				id: claim.id,
				status: claim.status === "submitted" ? "pending" : claim.status,
				submittedAt: instantFromDate(claim.submittedAt ?? claim.createdAt).toString(),
				resolvedAt: claim.decidedAt ? instantFromDate(claim.decidedAt).toString() : null,
				decisionReason: latestDecision?.reason ?? latestDecision?.comment ?? null,
				actions: ["view"],
				href: `/travel-expenses/${claim.id}`,
				facts: {
					claimType: claim.type,
					destinationCity: claim.destinationCity,
					destinationCountry: claim.destinationCountry,
					amount: claim.calculatedAmount,
					currency: claim.calculatedCurrency,
				},
			} satisfies EarlierExpenseClaimOwnRequest,
		];
	});
}
