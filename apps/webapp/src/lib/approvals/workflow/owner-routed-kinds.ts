import { type SQL, sql } from "drizzle-orm";
import type { ApprovalWorkflowType } from "./types";

/**
 * Approval kinds whose module fixes who reviews them, so an assignment is never
 * handed over to someone else (#2072): a departure's replacement, a manager or
 * a deputy might not be allowed to decide. When a reviewer of such a kind
 * leaves, the kind's module releases them from it instead (`approval_release`
 * departure tasks), re-routing by its own rule.
 *
 * - `personal_details_change`: org admins and covering payroll access holders
 *   but the requester (`listPersonalDetailsDeciders`).
 */
export const OWNER_ROUTED_APPROVAL_KINDS = [
	"personal_details_change",
] as const satisfies readonly ApprovalWorkflowType[];

export type OwnerRoutedApprovalKind = (typeof OWNER_ROUTED_APPROVAL_KINDS)[number];

export function isOwnerRoutedApprovalKind(kind: string): kind is OwnerRoutedApprovalKind {
	return (OWNER_ROUTED_APPROVAL_KINDS as readonly string[]).includes(kind);
}

function kindList(): SQL {
	return sql.join(
		OWNER_ROUTED_APPROVAL_KINDS.map((kind) => sql`${kind}`),
		sql`, `,
	);
}

/** `<workflow>.workflow_type` is a kind whose assignments are handed over (the default). */
export function handedOverWorkflowSql(workflowAlias: string): SQL {
	return sql`${sql.raw(workflowAlias)}.workflow_type::text NOT IN (${kindList()})`;
}

/** `<workflow>.workflow_type` is a kind its own module re-routes when a reviewer leaves. */
export function ownerRoutedWorkflowSql(workflowAlias: string): SQL {
	return sql`${sql.raw(workflowAlias)}.workflow_type::text IN (${kindList()})`;
}

/**
 * What releasing a reviewer who left did to one of their pending assignments:
 *
 * - `rerouted`: moved to a reviewer the kind's rule names now;
 * - `kept_by_others`: no one new to move it to, but others still review the stage;
 * - `still_reviews`: the person may review it again (rehired, reactivated);
 * - `source_resolved`: decided, withdrawn or moved meanwhile;
 * - `no_reviewer`: no one is left who may decide it, which needs an admin.
 */
export type ApprovalReleaseOutcome =
	| "rerouted"
	| "kept_by_others"
	| "still_reviews"
	| "source_resolved"
	| "no_reviewer";

/** One pending assignment of a reviewer who left, as its release task names it. */
export type ApprovalReleaseInput = {
	organizationId: string;
	workflowId: string;
	stageId: string;
	assignmentId: string;
};
