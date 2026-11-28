import { and, eq, inArray } from "drizzle-orm";
import { type Effect, Exit } from "effect";
import { db } from "@/db";
import { approvalRequest, approvalStageAssignment, workPeriod } from "@/db/schema";
import {
	isDeputyDecisionEntityType,
	isDeputyDecisionRefusal,
} from "@/lib/approvals/deputy/deputy-decision";
import type {
	ApprovalActionOptions,
	ApprovalHandlerServices,
	ApprovalTypeHandler,
} from "@/lib/approvals/domain/types";
import {
	isOwnRequestDecision,
	isOwnRequestDecisionRefusal,
	ownRequestDecisionError,
} from "@/lib/approvals/policies/self-decision";
import { classifyPersistedTimeApprovalRequest } from "@/lib/approvals/server/time-approval-classification";
import type { TimeApprovalKind } from "@/lib/approvals/time-request-kind";
import type { ApprovalWorkflowType } from "@/lib/approvals/workflow/types";
import { failureOfCause } from "@/lib/effect/cause-failure";
import { NotFoundError } from "@/lib/effect/errors";
import { runtime } from "@/lib/effect/runtime";
import { createLogger } from "@/lib/logger";
import { monthClosedRefusalOf } from "@/lib/time-tracking/closed-months/refusal";
import { monthClosedMessage } from "@/lib/time-tracking/closed-months/refusal-message";
import type { CanonicalInboxRead } from "./canonical-inbox-read";
import { CANONICAL_INBOX_READS } from "./canonical-inbox-reads";
import {
	findComplianceExceptionIds,
	resolveComplianceExceptionInboxScope,
} from "./compliance-exception-inbox";
import { createFastLaneDecisionGuard } from "./fast-lane-decision-guard";
import {
	decideInboxTimeApproval,
	inboxErrorOfTimeRefusal,
} from "./time-approval-inbox-decision";
import {
	type ApprovalFastLaneReview,
	type FastLaneDecisionItem,
	fastLaneDecisionItemOf,
	matchesFastLaneReview,
} from "./fast-lane-review";
import {
	getSupportedInboxHandler,
	isSupportedInboxType,
} from "./source-adapters";
import type {
	ApprovalInboxBulkDecisionResult,
	ApprovalInboxDecisionFailure,
	ApprovalInboxDecisionSuccess,
	ApprovalInboxStatus,
} from "./types";

type InboxDecisionAction = "approve" | "reject";
// Runs a handler's approve/reject effect, providing the services it declares.
type DecisionEffectRunner = (
	effect: Effect.Effect<void, unknown, ApprovalHandlerServices>,
) => Promise<Exit.Exit<void, unknown>>;
type EligibleApprovalScope = {
	requesterEmployeeId: string;
	eligibleApproverIds: string[];
};
type DecisionVisibilityInput = {
	includeAllApprovers?: boolean;
	eligibleApprovalScopes?: EligibleApprovalScope[];
	/**
	 * Absent approvers the actor covers for now (#1016): their items of the
	 * deputy kinds may be attempted; the decision owners judge the deputy right
	 * again inside the decision transaction.
	 */
	coveredApproverIds?: string[];
	/**
	 * The actor has no approver access and decides only kinds whose read judges
	 * the actor's own current right (#2072, `decidesByCurrentRight`): any other
	 * target is not found, even one that names them as approver.
	 */
	currentRightKindsOnly?: boolean;
};
/**
 * The actor manages Compliance (#1977): every compliance exception of the organization is
 * theirs to see, else only those of the employees they manage.
 */
type ComplianceExceptionVisibilityInput = {
	canManageCompliance?: boolean;
};
type BulkDecisionOutcome =
	| { status: "succeeded"; success: ApprovalInboxDecisionSuccess }
	| { status: "failed"; failure: ApprovalInboxDecisionFailure };

const defaultDecisionEffectRunner: DecisionEffectRunner = (effect) =>
	runtime.runPromiseExit(effect);
const logger = createLogger("ApprovalInboxDecisionService");

export interface PersistedApprovalRequestForDecision {
	id: string;
	targetType: "compatibility_request" | "canonical_assignment";
	entityType: string;
	entityId: string;
	organizationId: string;
	approverId: string;
	requesterEmployeeId: string;
	status: ApprovalInboxStatus;
	/** A time request's kind, or a registered canonical read's workflow kind. */
	workflowKind: TimeApprovalKind | ApprovalWorkflowType | null;
}

export function canAttemptApprovalInboxDecisionTarget(input: {
	status: ApprovalInboxStatus | string;
	workflowKind: TimeApprovalKind | ApprovalWorkflowType | null;
}): boolean {
	return (
		input.status === "pending" ||
		((input.status === "approved" || input.status === "rejected") &&
			(input.workflowKind === "manual_time_submission" ||
				input.workflowKind === "policy_clock_out"))
	);
}

/**
 * The inbox's checks before any decision, whatever authority admitted the
 * actor and whoever decides: no self-decision, a decidable target and a
 * rejection reason. Returns the trimmed reason.
 */
function assertDecisionAttempt(input: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
}): string | undefined {
	const refusal = decisionAttemptRefusal(input);
	if (refusal) throw refusal.cause;
	return input.reason?.trim();
}

/** The pre-decision checks as a refusal: the error to throw and its bulk failure. */
function decisionAttemptRefusal({
	request,
	actorEmployeeId,
	action,
	reason,
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
}): { cause: Error; failure: ApprovalInboxDecisionFailure } | null {
	if (
		isOwnRequestDecision({
			requesterEmployeeId: request.requesterEmployeeId,
			actorEmployeeId,
		})
	) {
		const cause = ownRequestDecisionError({
			actorEmployeeId,
			resource: request.entityType,
			action,
		});
		return {
			cause,
			failure: { id: request.id, code: "forbidden", message: cause.message },
		};
	}

	if (!canAttemptApprovalInboxDecisionTarget(request)) {
		const message = `Request is already ${request.status}`;
		return {
			cause: new Error(message),
			failure: { id: request.id, code: "stale", message },
		};
	}

	if (action === "reject" && !reason?.trim()) {
		const message = "Rejection reason is required";
		return {
			cause: new Error(message),
			failure: { id: request.id, code: "validation_failed", message },
		};
	}
	return null;
}

/**
 * A time approval (#1676) is decided by the time approval decision, never by
 * the time_entry handler: the pre-checks, then one claimed right.
 */
async function decideTimeApprovalInboxItem({
	request,
	actorEmployeeId,
	action,
	reason,
	shortcutGuard,
	...visibility
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
	shortcutGuard?: ApprovalActionOptions["shortcutGuard"];
} & DecisionVisibilityInput): Promise<
	| { status: "decided"; success: ApprovalInboxDecisionSuccess }
	/** `error` is what a single decision throws to its route. */
	| { status: "refused"; failure: ApprovalInboxDecisionFailure; error: unknown }
> {
	const refusal = decisionAttemptRefusal({
		request,
		actorEmployeeId,
		action,
		reason,
	});
	if (refusal) return { status: "refused", failure: refusal.failure, error: refusal.cause };
	const decision = await decideInboxTimeApproval({
		request,
		actorEmployeeId,
		decision:
			action === "approve"
				? { kind: "approve" }
				: { kind: "reject", reason: reason?.trim() ?? "" },
		...visibility,
		fastLaneGuard: shortcutGuard,
	});
	return decision.status === "decided"
		? decision
		: {
				status: "refused",
				failure: decision.failure,
				error: inboxErrorOfTimeRefusal(decision.refusal),
			};
}

/** A single time approval decision: a refusal throws, translated for the route. */
async function decideSingleTimeApprovalInboxItem(
	input: Parameters<typeof decideTimeApprovalInboxItem>[0],
): Promise<ApprovalInboxDecisionSuccess> {
	const decision = await decideTimeApprovalInboxItem(input);
	if (decision.status === "refused") throw decision.error;
	return decision.success;
}

type CanonicalDecider = CanonicalInboxRead &
	Required<Pick<CanonicalInboxRead, "decide">>;

/**
 * The registered canonical read that decides this target itself (#1058), or
 * null when a legacy handler decides it.
 */
function canonicalDeciderOf(
	request: PersistedApprovalRequestForDecision,
	reads: readonly CanonicalInboxRead[] = CANONICAL_INBOX_READS,
): CanonicalDecider | null {
	if (request.targetType !== "canonical_assignment" || !request.workflowKind)
		return null;
	const kind = request.workflowKind;
	const read = reads.find(
		(candidate) =>
			candidate.type === request.entityType &&
			(candidate.workflowTypes as readonly string[]).includes(kind),
	);
	return read?.decide ? (read as CanonicalDecider) : null;
}

/**
 * Whether the target's kind judges the actor's own current right itself
 * (`decidesByCurrentRight`, #2072): anyone whose inbox opens to that kind may
 * attempt it without holding the assignment it lists; the kind's decision
 * refuses whoever lacks the right, and the requester.
 */
export function decidesByCurrentRight(
	request: PersistedApprovalRequestForDecision,
): boolean {
	return canonicalDeciderOf(request)?.decidesByCurrentRight === true;
}

/** Decides a registered canonical kind's assignment through its own read. */
async function decideCanonicalInboxItem({
	shortcutGuard,
	request,
	read,
	actorEmployeeId,
	action,
	reason,
	allowOrganizationWideApprover,
}: {
	request: PersistedApprovalRequestForDecision;
	read: CanonicalDecider;
	shortcutGuard?: ApprovalActionOptions["shortcutGuard"];
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
	allowOrganizationWideApprover?: boolean;
}): Promise<ApprovalInboxDecisionSuccess> {
	if (!isSupportedInboxType(request.entityType)) {
		throw new Error(`Unsupported approval type: ${request.entityType}`);
	}
	const trimmedReason = assertDecisionAttempt({
		request,
		actorEmployeeId,
		action,
		reason,
	});
	await read.decide({
		...(shortcutGuard ? { shortcutGuard } : {}),
		target: {
			...request,
			targetType: "canonical_assignment",
			entityType: request.entityType,
			workflowKind: request.workflowKind as ApprovalWorkflowType,
		},
		actorEmployeeId,
		action,
		...(trimmedReason ? { reason: trimmedReason } : {}),
		allowOrganizationWideApprover: allowOrganizationWideApprover === true,
	});
	return {
		id: request.id,
		type: request.entityType,
		status: action === "approve" ? "approved" : "rejected",
	};
}

export async function decideApprovalInboxItemFromRequest({
	shortcutGuard,
	request,
	actorEmployeeId,
	action,
	reason,
	handler,
	allowOrganizationWideApprover,
	acceptedReceiptExceptionItemIds,
	runEffect = defaultDecisionEffectRunner,
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
	handler: ApprovalTypeHandler;
	shortcutGuard?: ApprovalActionOptions["shortcutGuard"];
	allowOrganizationWideApprover?: boolean;
	/** Expense reports (#604): missing-receipt exceptions the approver accepts. */
	acceptedReceiptExceptionItemIds?: readonly string[];
	runEffect?: DecisionEffectRunner;
}): Promise<ApprovalInboxDecisionSuccess> {
	const requestType = request.entityType;
	if (!isSupportedInboxType(requestType) || handler.type !== requestType) {
		throw new Error(`Unsupported approval type: ${request.entityType}`);
	}
	const trimmedReason = assertDecisionAttempt({
		request,
		actorEmployeeId,
		action,
		reason,
	});
	const identityOptions: ApprovalActionOptions =
		actorEmployeeId === request.approverId
			? { approvalRequestId: request.id }
			: allowOrganizationWideApprover
				? { approvalRequestId: request.id, allowOrganizationWideApprover: true }
				: { approvalRequestId: request.id, allowAnyApprover: true };

	const actionOptions = {
		...identityOptions,
		...(shortcutGuard ? { shortcutGuard } : {}),
	};
	const effect =
		action === "approve"
			? handler.approve(
					request.entityId,
					actorEmployeeId,
					acceptedReceiptExceptionItemIds
						? { ...actionOptions, acceptedReceiptExceptionItemIds }
						: actionOptions,
				)
			: handler.reject(
					request.entityId,
					actorEmployeeId,
					trimmedReason ?? "",
					actionOptions,
				);
	const exit = await runEffect(effect);

	return Exit.match(exit, {
		onFailure: (cause) => {
			throw failureOfCause(cause);
		},
		onSuccess: () => ({
			id: request.id,
			type: requestType,
			status: action === "approve" ? "approved" : "rejected",
		}),
	});
}

export async function bulkDecideApprovalInboxItemsFromRequests({
	requests,
	actorEmployeeId,
	action,
	reason,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
	fastLane,
	loadCurrentFastLaneItem = loadCurrentFastLaneDecisionItem,
	resolveHandler = getSupportedInboxHandler,
	runEffect = defaultDecisionEffectRunner,
}: {
	requests: PersistedApprovalRequestForDecision[];
	actorEmployeeId: string;
	action: InboxDecisionAction;
	reason?: string;
	includeAllApprovers?: boolean;
	eligibleApprovalScopes?: EligibleApprovalScope[];
	coveredApproverIds?: string[];
	currentRightKindsOnly?: boolean;
	fastLane?: ApprovalFastLaneReview;
	loadCurrentFastLaneItem?: (
		input: {
			request: PersistedApprovalRequestForDecision;
			actorEmployeeId: string;
		} & DecisionVisibilityInput,
	) => Promise<FastLaneDecisionItem>;
	resolveHandler?: (type: string) => ApprovalTypeHandler | null;
	runEffect?: DecisionEffectRunner;
}): Promise<ApprovalInboxBulkDecisionResult> {
	const result: ApprovalInboxBulkDecisionResult = { succeeded: [], failed: [] };

	const decisions = await Promise.all(
		requests.map(async (request): Promise<BulkDecisionOutcome> => {
			if (
				!canDecideRequest({
					request,
					actorEmployeeId,
					includeAllApprovers,
					eligibleApprovalScopes,
					coveredApproverIds,
					currentRightKindsOnly,
				})
			) {
				return {
					status: "failed" as const,
					failure: {
						id: request.id,
						code: "not_found",
						message: "Approval not found",
					},
				};
			}

			if (fastLane) {
				try {
					const item = await loadCurrentFastLaneItem({
						request,
						actorEmployeeId,
						includeAllApprovers,
						eligibleApprovalScopes,
						coveredApproverIds,
					});
					const capable =
						action === "approve"
							? item.capabilities.canApprove &&
								item.capabilities.canBulkApprove &&
								!item.capabilities.requiresDetailReview
							: item.capabilities.canReject;
					if (
						item.id !== request.id ||
						item.entityId !== request.entityId ||
						item.type !== request.entityType ||
						!capable ||
						!matchesFastLaneReview(item, fastLane)
					)
						throw new Error("Fast-lane assessment changed");
				} catch {
					return {
						status: "failed",
						failure: {
							id: request.id,
							code: "stale",
							message:
								"This fast-lane assessment changed. Refresh or open the request for manual review.",
						},
					};
				}
			}
			const shortcutGuard =
				fastLane &&
				["absence", "absence_change", "time_correction"].includes(
					request.workflowKind ?? "",
				)
					? createFastLaneDecisionGuard({
							request,
							actorEmployeeId,
							action,
							review: fastLane,
						})
					: undefined;
			const canonicalDecider = canonicalDeciderOf(request);
			if (canonicalDecider) {
				try {
					return {
						status: "succeeded" as const,
						success: await decideCanonicalInboxItem({
							request,
							read: canonicalDecider,
							shortcutGuard,
							actorEmployeeId,
							action,
							reason,
							allowOrganizationWideApprover: includeAllApprovers === true,
						}),
					};
				} catch (error) {
					return {
						status: "failed" as const,
						failure: await decisionFailure(request.id, error),
					};
				}
			}

			if (request.entityType === "time_entry") {
				try {
					const decision = await decideTimeApprovalInboxItem({
						request,
						actorEmployeeId,
						action,
						reason,
						shortcutGuard,
						includeAllApprovers,
						eligibleApprovalScopes,
						coveredApproverIds,
					});
					return decision.status === "decided"
						? { status: "succeeded" as const, success: decision.success }
						: { status: "failed" as const, failure: decision.failure };
				} catch (error) {
					logger.error(
						{ error, approvalId: request.id },
						"Approval inbox bulk time approval decision failed",
					);
					return {
						status: "failed" as const,
						failure: {
							id: request.id,
							code: "validation_failed",
							message: "Approval decision failed",
						},
					};
				}
			}

			const handler = resolveHandler(request.entityType);

			if (
				!handler ||
				!isSupportedInboxType(request.entityType) ||
				handler.type !== request.entityType
			) {
				return {
					status: "failed" as const,
					failure: {
						id: request.id,
						code: "unsupported",
						message: `Unsupported approval type: ${request.entityType}`,
					},
				};
			}

			if (!canAttemptApprovalInboxDecisionTarget(request)) {
				return {
					status: "failed" as const,
					failure: {
						id: request.id,
						code: "stale",
						message: `Request is already ${request.status}`,
					},
				};
			}

			try {
				return {
					status: "succeeded" as const,
					success: await decideApprovalInboxItemFromRequest({
						request,
						actorEmployeeId,
						action,
						reason,
						handler,
						shortcutGuard,
						allowOrganizationWideApprover: includeAllApprovers === true,
						runEffect,
					}),
				};
			} catch (error) {
				return {
					status: "failed" as const,
					failure: await decisionFailure(request.id, error),
				};
			}
		}),
	);

	for (const decision of decisions) {
		if (decision.status === "succeeded") {
			result.succeeded.push(decision.success);
		} else {
			result.failed.push(decision.failure);
		}
	}

	return result;
}

export async function approveApprovalInboxItem({
	approvalId,
	actorEmployeeId,
	organizationId,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
	acceptedReceiptExceptionItemIds,
}: {
	approvalId: string;
	actorEmployeeId: string;
	organizationId: string;
	/** Expense reports (#604): missing-receipt exceptions the approver accepts. */
	acceptedReceiptExceptionItemIds?: readonly string[];
} & DecisionVisibilityInput): Promise<ApprovalInboxDecisionSuccess> {
	const request = await loadApprovalInboxDecisionTarget({
		approvalId,
		organizationId,
	});
	assertCanDecideRequest({
		request,
		actorEmployeeId,
		includeAllApprovers,
		eligibleApprovalScopes,
		coveredApproverIds,
		currentRightKindsOnly,
	});
	const canonicalDecider = canonicalDeciderOf(request);
	if (canonicalDecider) {
		return decideCanonicalInboxItem({
			request,
			read: canonicalDecider,
			actorEmployeeId,
			action: "approve",
			allowOrganizationWideApprover: includeAllApprovers === true,
		});
	}
	if (request.entityType === "time_entry") {
		return decideSingleTimeApprovalInboxItem({
			request,
			actorEmployeeId,
			action: "approve",
			includeAllApprovers,
			eligibleApprovalScopes,
			coveredApproverIds,
		});
	}
	const handler = getSupportedInboxHandler(request.entityType);
	if (!handler) {
		throw new Error(`Unsupported approval type: ${request.entityType}`);
	}

	return decideApprovalInboxItemFromRequest({
		request,
		actorEmployeeId,
		action: "approve",
		handler,
		allowOrganizationWideApprover: includeAllApprovers === true,
		...(acceptedReceiptExceptionItemIds
			? { acceptedReceiptExceptionItemIds }
			: {}),
	});
}

export async function rejectApprovalInboxItem({
	approvalId,
	actorEmployeeId,
	organizationId,
	reason,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
}: {
	approvalId: string;
	actorEmployeeId: string;
	organizationId: string;
	reason: string;
} & DecisionVisibilityInput): Promise<ApprovalInboxDecisionSuccess> {
	const request = await loadApprovalInboxDecisionTarget({
		approvalId,
		organizationId,
	});
	assertCanDecideRequest({
		request,
		actorEmployeeId,
		includeAllApprovers,
		eligibleApprovalScopes,
		coveredApproverIds,
		currentRightKindsOnly,
	});
	const canonicalDecider = canonicalDeciderOf(request);
	if (canonicalDecider) {
		return decideCanonicalInboxItem({
			request,
			read: canonicalDecider,
			actorEmployeeId,
			action: "reject",
			reason,
			allowOrganizationWideApprover: includeAllApprovers === true,
		});
	}
	if (request.entityType === "time_entry") {
		return decideSingleTimeApprovalInboxItem({
			request,
			actorEmployeeId,
			action: "reject",
			reason,
			includeAllApprovers,
			eligibleApprovalScopes,
			coveredApproverIds,
		});
	}
	const handler = getSupportedInboxHandler(request.entityType);
	if (!handler) {
		throw new Error(`Unsupported approval type: ${request.entityType}`);
	}

	return decideApprovalInboxItemFromRequest({
		request,
		actorEmployeeId,
		action: "reject",
		reason,
		handler,
		allowOrganizationWideApprover: includeAllApprovers === true,
	});
}

export async function bulkApproveApprovalInboxItems({
	approvalIds,
	actorEmployeeId,
	organizationId,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
	fastLane,
	canManageCompliance,
}: {
	approvalIds: string[];
	actorEmployeeId: string;
	organizationId: string;
	fastLane?: ApprovalFastLaneReview;
} & DecisionVisibilityInput &
	ComplianceExceptionVisibilityInput): Promise<ApprovalInboxBulkDecisionResult> {
	const requests = await loadApprovalInboxDecisionTargets({
		approvalIds,
		organizationId,
	});
	const result = await bulkDecideApprovalInboxItemsFromRequests({
		requests,
		actorEmployeeId,
		action: "approve",
		fastLane,
		includeAllApprovers,
		eligibleApprovalScopes,
		coveredApproverIds,
		currentRightKindsOnly,
	});

	return withMissingApprovalFailures(approvalIds, requests, result, {
		organizationId,
		actorEmployeeId,
		canManageCompliance,
	});
}

export async function bulkRejectApprovalInboxItems({
	approvalIds,
	actorEmployeeId,
	organizationId,
	reason,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
	fastLane,
	canManageCompliance,
}: {
	approvalIds: string[];
	actorEmployeeId: string;
	organizationId: string;
	reason: string;
	fastLane?: ApprovalFastLaneReview;
} & DecisionVisibilityInput &
	ComplianceExceptionVisibilityInput): Promise<ApprovalInboxBulkDecisionResult> {
	const requests = await loadApprovalInboxDecisionTargets({
		approvalIds,
		organizationId,
	});
	const result = await bulkDecideApprovalInboxItemsFromRequests({
		requests,
		actorEmployeeId,
		action: "reject",
		fastLane,
		reason,
		includeAllApprovers,
		eligibleApprovalScopes,
		coveredApproverIds,
		currentRightKindsOnly,
	});

	return withMissingApprovalFailures(approvalIds, requests, result, {
		organizationId,
		actorEmployeeId,
		canManageCompliance,
	});
}

async function loadCurrentFastLaneDecisionItem({
	request,
	actorEmployeeId,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
} & DecisionVisibilityInput): Promise<FastLaneDecisionItem> {
	const { getApprovalInboxDetail } = await import("./read-service");
	const detail = await getApprovalInboxDetail({
		approvalId: request.id,
		organizationId: request.organizationId,
		approverId: actorEmployeeId,
		includeAllApprovers,
		eligibleApprovalScopes,
		covering: coveredApproverIds?.map((approverId) => ({
			approverId,
			approverName: "",
		})),
	});
	return fastLaneDecisionItemOf(detail);
}

async function withMissingApprovalFailures(
	approvalIds: string[],
	requests: PersistedApprovalRequestForDecision[],
	result: ApprovalInboxBulkDecisionResult,
	actor: { organizationId: string; actorEmployeeId: string } & ComplianceExceptionVisibilityInput,
): Promise<ApprovalInboxBulkDecisionResult> {
	const foundIds = new Set(requests.map((request) => request.id));
	const requestedOrder = new Map(
		approvalIds.map((approvalId, index) => [approvalId, index]),
	);
	const failed = [...result.failed];
	// Compliance exceptions are never bulk-decided (#1977, ADR-0005): each gets its own review.
	// Only those the actor sees say so; any other id is not found, as an unknown one is.
	const missingIds = approvalIds.filter((approvalId) => !foundIds.has(approvalId));
	const complianceExceptionScope =
		missingIds.length > 0
			? await resolveComplianceExceptionInboxScope({
					organizationId: actor.organizationId,
					employeeId: actor.actorEmployeeId,
					canManageCompliance: actor.canManageCompliance === true,
				})
			: null;
	const complianceExceptionIds = complianceExceptionScope
		? await findComplianceExceptionIds({
				organizationId: actor.organizationId,
				ids: missingIds,
				scope: complianceExceptionScope,
			})
		: new Set<string>();

	for (const approvalId of approvalIds) {
		if (foundIds.has(approvalId)) {
			continue;
		}

		failed.push(
			complianceExceptionIds.has(approvalId)
				? {
						id: approvalId,
						code: "unsupported",
						message: "Compliance exceptions are decided one at a time",
					}
				: {
						id: approvalId,
						code: "not_found",
						message: "Approval not found",
					},
		);
	}

	failed.sort((first, second) => {
		return (
			(requestedOrder.get(first.id) ?? Number.MAX_SAFE_INTEGER) -
			(requestedOrder.get(second.id) ?? Number.MAX_SAFE_INTEGER)
		);
	});

	return { succeeded: result.succeeded, failed };
}

export async function loadApprovalInboxDecisionTarget({
	approvalId,
	organizationId,
	database = db,
}: {
	approvalId: string;
	organizationId: string;
	database?: typeof db;
}): Promise<PersistedApprovalRequestForDecision> {
	const request = await database.query.approvalRequest.findFirst({
		where: and(
			eq(approvalRequest.id, approvalId),
			eq(approvalRequest.organizationId, organizationId),
		),
	});

	if (!request) {
		// An assignment belongs to one kind: the first registered read that lists it.
		for (const read of CANONICAL_INBOX_READS) {
			const canonical = await read.load({
				database,
				organizationId,
				approverId: "canonical-decision-discovery",
				includeAllApprovers: true,
				assignmentId: approvalId,
				limit: 1,
			});
			const canonicalTarget = canonical.find(
				(candidate) => candidate.item.id === approvalId,
			)?.decisionTarget;
			if (canonicalTarget) return canonicalTarget;
		}
		const assignment = await database.query.approvalStageAssignment.findFirst({
			where: and(
				eq(approvalStageAssignment.id, approvalId),
				eq(approvalStageAssignment.organizationId, organizationId),
			),
			with: { workflow: true, stage: true },
		});
		if (assignment?.status === "pending") throw approvalNotFound(approvalId);
		const terminalCanonical = toPersistedCanonicalDecisionRequest(
			assignment,
			approvalId,
			organizationId,
		);
		if (terminalCanonical) return terminalCanonical;
		throw approvalNotFound(approvalId);
	}

	return await toPersistedDecisionRequest(request, database);
}

export async function loadApprovalInboxDecisionTargets({
	approvalIds,
	organizationId,
	database = db,
}: {
	approvalIds: string[];
	organizationId: string;
	database?: typeof db;
}): Promise<PersistedApprovalRequestForDecision[]> {
	if (approvalIds.length === 0) {
		return [];
	}

	const requests = await database.query.approvalRequest.findMany({
		where: and(
			inArray(approvalRequest.id, approvalIds),
			eq(approvalRequest.organizationId, organizationId),
		),
	});
	const requestsById = new Map(
		requests.map((request) => [request.id, request]),
	);
	const missingIds = approvalIds.filter(
		(approvalId) => !requestsById.has(approvalId),
	);
	const canonical =
		missingIds.length > 0
			? (
					await Promise.all(
						CANONICAL_INBOX_READS.map((read) =>
							read.load({
								database,
								organizationId,
								approverId: "canonical-decision-discovery",
								includeAllApprovers: true,
								assignmentIds: missingIds,
								limit: missingIds.length,
							}),
						),
					)
				).flat()
			: [];
	const missingIdSet = new Set(missingIds);
	const canonicalById = new Map(
		canonical.flatMap((candidate) =>
			missingIdSet.has(candidate.item.id)
				? [[candidate.item.id, candidate.decisionTarget] as const]
				: [],
		),
	);
	const terminalMissingIds = missingIds.filter(
		(approvalId) => !canonicalById.has(approvalId),
	);
	const assignments =
		terminalMissingIds.length === 0
			? []
			: await database.query.approvalStageAssignment.findMany({
					where: and(
						inArray(approvalStageAssignment.id, terminalMissingIds),
						eq(approvalStageAssignment.organizationId, organizationId),
					),
					with: { workflow: true, stage: true },
				});
	const assignmentsById = new Map(
		assignments.flatMap((assignment) => {
			if (assignment.status === "pending") return [];
			const decision = toPersistedCanonicalDecisionRequest(
				assignment,
				assignment.id,
				organizationId,
			);
			return decision ? [[decision.id, decision] as const] : [];
		}),
	);

	const ordered = approvalIds
		.map((approvalId) => {
			const request = requestsById.get(approvalId);
			return request
				? request
				: (canonicalById.get(approvalId) ?? assignmentsById.get(approvalId));
		})
		.filter((request): request is NonNullable<typeof request> =>
			Boolean(request),
		);
	return await Promise.all(
		ordered.map((request) =>
			"requestedBy" in request
				? toPersistedDecisionRequest(request, database)
				: Promise.resolve(request),
		),
	);
}

function approvalNotFound(approvalId: string): NotFoundError {
	return new NotFoundError({
		message: "Approval not found",
		entityType: "approval_request",
		entityId: approvalId,
	});
}

function toPersistedCanonicalDecisionRequest(
	assignment:
		| {
				id: string;
				organizationId: string;
				workflowId: string;
				stageId: string;
				approverEmployeeId: string;
				status: string;
				workflow: {
					id: string;
					organizationId: string;
					workflowType: string;
					sourceType: string;
					sourceId: string;
					requesterEmployeeId: string | null;
					status: string;
					currentStageOrder: number | null;
				} | null;
				stage: {
					id: string;
					organizationId: string;
					workflowId: string;
					sequence: number;
					status: string;
				} | null;
		  }
		| null
		| undefined,
	approvalId: string,
	organizationId: string,
): PersistedApprovalRequestForDecision | null {
	const workflow = assignment?.workflow;
	const stage = assignment?.stage;
	// A decided period submission (#1059) is reported as already decided, like the time kinds.
	const periodSubmission =
		workflow?.workflowType === "period_submission" &&
		workflow.sourceType === "period_submission";
	const supportedWorkflow =
		periodSubmission ||
		(workflow?.sourceType === "time_entry" &&
			(workflow.workflowType === "manual_time_submission" ||
				workflow.workflowType === "policy_clock_out" ||
				workflow.workflowType === "time_correction"));
	const ordinaryWorkflow =
		workflow?.workflowType === "manual_time_submission" ||
		workflow?.workflowType === "policy_clock_out";
	const pendingTarget =
		assignment?.status === "pending" &&
		stage?.status === "pending" &&
		workflow?.status === "pending" &&
		stage.sequence === workflow.currentStageOrder;
	const terminalTarget =
		(assignment?.status === "approved" || assignment?.status === "rejected") &&
		stage?.status === assignment.status &&
		((workflow?.status === assignment.status &&
			workflow.currentStageOrder === null) ||
			(ordinaryWorkflow &&
				workflow?.status === "pending" &&
				assignment.status === "approved" &&
				typeof workflow.currentStageOrder === "number" &&
				stage.sequence < workflow.currentStageOrder));
	if (
		!assignment ||
		!workflow ||
		!stage ||
		assignment.id !== approvalId ||
		assignment.organizationId !== organizationId ||
		assignment.workflowId !== workflow.id ||
		assignment.stageId !== stage.id ||
		workflow.organizationId !== organizationId ||
		stage.organizationId !== organizationId ||
		stage.workflowId !== workflow.id ||
		!workflow.sourceId ||
		!workflow.requesterEmployeeId ||
		!supportedWorkflow ||
		(!pendingTarget && !terminalTarget)
	) {
		return null;
	}
	return {
		id: assignment.id,
		targetType: "canonical_assignment",
		entityType: periodSubmission ? "period_submission" : "time_entry",
		entityId: workflow.sourceId,
		organizationId,
		approverId: assignment.approverEmployeeId,
		requesterEmployeeId: workflow.requesterEmployeeId,
		status: assignment.status as ApprovalInboxStatus,
		workflowKind: periodSubmission
			? "period_submission"
			: (workflow.workflowType as TimeApprovalKind),
	};
}

async function toPersistedDecisionRequest(
	request: {
		id: string;
		entityType: string;
		entityId: string;
		organizationId: string;
		approverId: string;
		requestedBy: string;
		status: string;
		metadata: unknown;
		reason: string | null;
	},
	database: typeof db,
): Promise<PersistedApprovalRequestForDecision> {
	let workflowKind: PersistedApprovalRequestForDecision["workflowKind"] =
		request.entityType === "absence_entry" ? "absence" : null;
	if (request.entityType === "time_entry") {
		const period = await database.query.workPeriod.findFirst({
			where: and(
				eq(workPeriod.id, request.entityId),
				eq(workPeriod.organizationId, request.organizationId),
				eq(workPeriod.employeeId, request.requestedBy),
			),
			columns: {
				pendingChanges: true,
				clockInId: true,
				clockOutId: true,
			},
		});
		workflowKind = period
			? await classifyPersistedTimeApprovalRequest(database, {
					organizationId: request.organizationId,
					request,
					period,
				})
			: "unclassified";
	}
	return {
		id: request.id,
		targetType: "compatibility_request",
		entityType: request.entityType,
		entityId: request.entityId,
		organizationId: request.organizationId,
		approverId: request.approverId,
		requesterEmployeeId: request.requestedBy,
		status: request.status as ApprovalInboxStatus,
		workflowKind,
	};
}

function assertCanDecideRequest({
	request,
	actorEmployeeId,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
} & DecisionVisibilityInput): void {
	if (
		canDecideRequest({
			request,
			actorEmployeeId,
			includeAllApprovers,
			eligibleApprovalScopes,
			coveredApproverIds,
			currentRightKindsOnly,
		})
	) {
		return;
	}

	throw new NotFoundError({
		message: "Approval not found",
		entityType: "approval_request",
		entityId: request.id,
	});
}

function canDecideRequest({
	request,
	actorEmployeeId,
	includeAllApprovers,
	eligibleApprovalScopes,
	coveredApproverIds,
	currentRightKindsOnly,
}: {
	request: PersistedApprovalRequestForDecision;
	actorEmployeeId: string;
} & DecisionVisibilityInput): boolean {
	if (decidesByCurrentRight(request)) {
		return true;
	}
	if (currentRightKindsOnly === true) {
		return false;
	}
	if (request.approverId === actorEmployeeId || includeAllApprovers === true) {
		return true;
	}
	if (
		coveredApproverIds?.includes(request.approverId) &&
		isDeputyDecisionEntityType(request.entityType)
	) {
		return true;
	}

	return (
		eligibleApprovalScopes?.some(
			(scope) =>
				scope.requesterEmployeeId === request.requesterEmployeeId &&
				scope.eligibleApproverIds.includes(actorEmployeeId) &&
				scope.eligibleApproverIds.includes(request.approverId),
		) ?? false
	);
}

/**
 * A closed month (#762) refuses the decision with its own words; every other
 * failure is classified below.
 */
async function decisionFailure(
	id: string,
	error: unknown,
): Promise<ApprovalInboxDecisionFailure> {
	const closed = monthClosedRefusalOf(error);
	if (closed) {
		return {
			id,
			code: "validation_failed",
			message: await monthClosedMessage(closed.month),
		};
	}
	return mapDecisionFailure(id, error);
}

function mapDecisionFailure(
	id: string,
	error: unknown,
): ApprovalInboxDecisionFailure {
	const message =
		error instanceof Error ? error.message : getErrorMessage(error);
	const tag =
		error && typeof error === "object" && "_tag" in error
			? String(error._tag)
			: null;
	const normalizedMessage = message.toLowerCase();
	const hasStaleMessage = isStaleDecisionMessage(normalizedMessage);
	const hasAuthorizationMessage =
		isAuthorizationFailureMessage(normalizedMessage);

	if (message.startsWith("Unsupported approval type")) {
		return { id, code: "unsupported", message };
	}

	// Four-eyes for a covering deputy (#1016): a refusal, not a stale request.
	if (isDeputyDecisionRefusal(message)) {
		return { id, code: "forbidden", message };
	}

	if (
		(hasStaleMessage && !hasAuthorizationMessage) ||
		tag === "ConflictError"
	) {
		return { id, code: "stale", message };
	}

	if (tag === "NotFoundError") {
		return { id, code: "not_found", message: "Approval not found" };
	}

	if (tag === "ValidationError") {
		return { id, code: "validation_failed", message };
	}

	if (
		hasAuthorizationMessage ||
		tag === "AuthorizationError" ||
		tag === "AuthenticationError"
	) {
		return {
			id,
			code: "forbidden",
			message: getSafeAuthorizationMessage(message),
		};
	}

	logger.error(
		{ error, approvalId: id },
		"Approval inbox bulk decision failed",
	);
	return { id, code: "validation_failed", message: "Approval decision failed" };
}

function getSafeAuthorizationMessage(message: string): string {
	return message === "You are not authorized to decide this request" ||
		isOwnRequestDecisionRefusal(message) ||
		isDeputyDecisionRefusal(message)
		? message
		: "You are not authorized to decide this request";
}

function isStaleDecisionMessage(message: string): boolean {
	return (
		message.includes("already") ||
		message.includes("already processed") ||
		message.includes("processed") ||
		message.includes("non-pending")
	);
}

function isAuthorizationFailureMessage(message: string): boolean {
	return (
		message.includes("not authorized") ||
		message.includes("forbidden") ||
		message.includes("access denied") ||
		message.includes("not the approver")
	);
}

function getErrorMessage(error: unknown): string {
	if (
		error &&
		typeof error === "object" &&
		"message" in error &&
		typeof error.message === "string"
	) {
		return error.message;
	}

	return "Approval decision failed";
}
