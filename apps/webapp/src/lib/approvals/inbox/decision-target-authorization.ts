import { db } from "@/db";
import { coversCurrentApprover } from "@/lib/approvals/deputy/deputy-decision-store";
import { isEligibleManagerForApprovalRequest } from "@/lib/approvals/policies/manager-eligibility-db";
import { systemClock } from "@/lib/datetime/temporal-core";
import {
	decidesByCurrentRight,
	type PersistedApprovalRequestForDecision,
} from "./decision-service";
import type { ApprovalInboxAccess } from "./inbox-access";

/** What a single-item decision may pass to the decision service for its target. */
export type ApprovalInboxDecisionVisibility = {
	includeAllApprovers?: true;
	eligibleApprovalScopes: { requesterEmployeeId: string; eligibleApproverIds: string[] }[];
	coveredApproverIds?: string[];
	currentRightKindsOnly?: true;
};

/**
 * Whether the actor may attempt this one approval from the inbox, and with what visibility, or
 * null when it is not theirs to see (answered as an unknown id). The single-item approve and
 * reject routes share it.
 *
 * - A kind that judges the actor's own current right (#2072, `decidesByCurrentRight`, personal
 *   details change requests) is attempted by anyone its inbox opens to, assignment or not; the
 *   kind's decision refuses whoever lacks the right, and the requester.
 * - Any other target needs approver access, and then the assignment, eligible manager scope,
 *   `manage Approval` or a cover for its absent approver (#1016); the owners judge the right again
 *   inside the decision transaction.
 */
export async function authorizeApprovalInboxDecisionTarget(input: {
	access: ApprovalInboxAccess;
	canManageApprovals: boolean;
	actor: { id: string; organizationId: string };
	request: PersistedApprovalRequestForDecision;
}): Promise<ApprovalInboxDecisionVisibility | null> {
	const { access, actor, request } = input;
	const canManageApprovals = access.approver && input.canManageApprovals;
	if (decidesByCurrentRight(request)) {
		return {
			...(canManageApprovals ? { includeAllApprovers: true } : {}),
			eligibleApprovalScopes: [],
			...(access.approver ? {} : { currentRightKindsOnly: true }),
		};
	}
	if (!access.approver) return null;
	const isAssignedApprover = request.approverId === actor.id;
	const isEligibleManager = isAssignedApprover
		? true
		: request.targetType === "compatibility_request"
			? await isEligibleManagerForApprovalRequest({
					db,
					approvalRequestId: request.id,
					managerEmployeeId: actor.id,
					organizationId: actor.organizationId,
				})
			: false;
	const isCoveringDeputy =
		!isEligibleManager &&
		!canManageApprovals &&
		(await coversCurrentApprover(db, {
			organizationId: actor.organizationId,
			entityType: request.entityType,
			approverEmployeeId: request.approverId,
			actorEmployeeId: actor.id,
			at: systemClock.nowInstant(),
		}));
	if (!isEligibleManager && !canManageApprovals && !isCoveringDeputy) return null;
	return {
		...(canManageApprovals ? { includeAllApprovers: true } : {}),
		eligibleApprovalScopes:
			!canManageApprovals && isEligibleManager
				? [
						{
							requesterEmployeeId: request.requesterEmployeeId,
							eligibleApproverIds: [request.approverId, actor.id],
						},
					]
				: [],
		...(isCoveringDeputy ? { coveredApproverIds: [request.approverId] } : {}),
	};
}
