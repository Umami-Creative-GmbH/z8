import "server-only";

import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { PersonalDetailsChangeOwnRequest } from "@/lib/self-service-requests/own-request";
import { listOwnPersonalDetailsRequests } from "./change-request-reads";
import { PersonalDetailsRefusal } from "./types";

/**
 * My Requests' personal details source (#2235, Approvals ADR 0006): the
 * employee's own change requests, as `listOwnPersonalDetailsRequests` lists
 * them (latest 50, External Contractor redaction), projected to the part
 * changed and its valid-from, or a child request's action. The asked values,
 * the employee's note and which child stay on their own settings page. Read by
 * the signed-in user: without one, for someone who no longer sees their own
 * personal details, or when the user's own employee in the organization is not
 * the given employee, it lists nothing.
 */
export async function listPersonalDetailsOwnRequests(
	input: OwnRequestSourceInput,
): Promise<PersonalDetailsChangeOwnRequest[]> {
	if (!input.userId) return [];
	const requests = await listOwnPersonalDetailsRequests(
		{
			organizationId: input.organizationId,
			actorUserId: input.userId,
			employeeId: input.employeeId,
		},
		{ database: input.database },
	).catch((error: unknown) => {
		if (error instanceof PersonalDetailsRefusal) return [];
		throw error;
	});
	return requests.map((request) => ({
		sourceType: "personal_details_change",
		id: request.id,
		status: request.status === "open" ? "pending" : request.status,
		submittedAt: request.submittedAt,
		resolvedAt: request.decidedAt,
		// The decider's words on a rejection; already hidden where the values are.
		decisionReason: request.status === "rejected" ? request.decisionReason : null,
		// Withdrawn from the employee's own settings, where the asked values are shown.
		actions: ["view"],
		href: "/settings/profile",
		facts:
			request.part === "child"
				? { part: request.part, action: request.action }
				: { part: request.part, validFrom: request.validFrom },
	}));
}
