import type { SQL } from "drizzle-orm";
import type { Instant } from "@/lib/datetime/temporal-core";
import type { ApprovalWriteGateResult } from "../authority/resolution";
import type { PeriodSubmissionApprovalSource } from "../domain-adapters/period-submission-contract";
import type { ApprovedCancellationAuthorization } from "../domain-adapters/registry";
import type { ApprovalTerminalFinalizationResult } from "../domain-adapters/types";
import type { OrdinaryWorkPeriodApprovalSource } from "../domain-adapters/work-period-contract";
import type { RequesterEligibilityMode } from "../policies/manager-eligibility";
import type { ApprovalProjectionWriteInput } from "../projection/contracts";
import type { ApprovalWorkflowCommand } from "./state-machine";
import type {
	ApprovalActorKind,
	ApprovalAssignmentStatus,
	ApprovalOutboxDisposition,
	ApprovalStageStatus,
	ApprovalWorkflowEventType,
	ApprovalWorkflowStatus,
	ApprovalWorkflowType,
} from "./types";

export type {
	ApprovalActorKind,
	ApprovalAssignmentStatus,
	ApprovalOutboxDisposition,
	ApprovalStageStatus,
	ApprovalWorkflowEventType,
	ApprovalWorkflowStatus,
	ApprovalWorkflowType,
};

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
	[key: string]: JsonValue;
}

export const APPROVAL_WORKFLOW_LIFECYCLE_MODES = [
	"legacy",
	"shadow",
	"ready",
	"canonical",
	"complete",
] as const;

export type ApprovalWorkflowLifecycleMode =
	(typeof APPROVAL_WORKFLOW_LIFECYCLE_MODES)[number];

export interface ApprovalTransactionClient {
	execute(query: SQL): Promise<unknown>;
}

export interface ApprovalDbService {
	db: ApprovalTransactionClient;
}

export interface ApprovalWriteGate {
	/**
	 * Acquires the transaction-scoped rollout lock before reading authority.
	 * The future engine must call this for every write, including complete mode.
	 */
	acquire(input: {
		organizationId: string;
		workflowType: ApprovalWorkflowType;
	}): Promise<ApprovalWriteGateResult>;
}

export type ApprovalAssignmentActorIdentity =
	| { kind: "employee"; employeeId: string; userId: null }
	| { kind: "system"; employeeId: null; userId: null };

export type ApprovalEventActorIdentity =
	| {
			kind: "employee";
			employeeId: string;
			userId: string | null;
	  }
	| { kind: "system"; employeeId: null; userId: null }
	| { kind: "legacy_unknown"; employeeId: null; userId: null };

export type ApprovalCommandActor =
	| { kind: "employee"; employeeId: string; userId: string }
	| { kind: "system"; employeeId: null; userId: null };

export type ApprovalWorkflowPrincipal =
	| { kind: "employee"; userId: string }
	| {
			kind: "system";
			systemId:
				| "approval-expiry"
				| "approval-activation"
				| typeof APPROVAL_ESCALATION_SYSTEM_ID
				| typeof PERIOD_SUBMISSION_CHANGE_SYSTEM_ID
				| typeof ABSENCE_CHANGE_OBSOLETE_SYSTEM_ID
				| typeof EMPLOYEE_DEACTIVATION_SYSTEM_ID
				| typeof APPROVAL_OWNER_REROUTE_SYSTEM_ID
				| typeof PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID;
	  }
	| OffboardingHandoverPrincipal;

/**
 * Narrow capability of the period submission writer seam (#1062): a change to a submitted
 * period withdraws its pending submission. It may only cancel a pending period submission
 * workflow, with the "withdrawn after a change" reason the adapter checks; it needs no signed-in
 * user and no active employee, so a change to a departed employee's period still withdraws it.
 */
export const PERIOD_SUBMISSION_CHANGE_SYSTEM_ID = "period-submission-change";

/**
 * Narrow capability of the module that owns an owner-routed approval kind
 * (`owner-routed-kinds.ts`, #2072): when a reviewer left, it moves their pending
 * assignment to a reviewer its own rule chose. It only reassigns, only on such a
 * kind, and the kind's adapter (`preflightReassignment`) must accept it; it never
 * approves, rejects, cancels or expires.
 */
export const APPROVAL_OWNER_REROUTE_SYSTEM_ID = "approval-owner-reroute";

/**
 * Narrow capability of the personal details module at Employment ending (#2075):
 * when an employee's employment ends, it cancels their open personal details
 * change requests. It only cancels a pending `personal_details_change` workflow,
 * with this reason; it never approves, rejects, reassigns or expires.
 */
export const PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID = "personal-details-employment-ending";
export const PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON = "The employment ended.";

/** Only retires a pending absence-change workflow whose proposal is obsolete. */
export const ABSENCE_CHANGE_OBSOLETE_SYSTEM_ID = "absence-change-obsolete";
export const ABSENCE_CHANGE_OBSOLETE_REASON = "This request is obsolete. Submit a fresh request.";

/**
 * Narrow capability of the employee deactivation (#1440, Organization ADR 0006): it only cancels
 * a pending or approved absence of a former employee that starts after the day they left, with
 * this reason. The authorization re-reads the evidence in the command's transaction
 * (`deactivation-cancellation.ts`); it never approves, rejects, reassigns or expires.
 */
export const EMPLOYEE_DEACTIVATION_SYSTEM_ID = "employee-deactivation";
export const EMPLOYEE_DEACTIVATION_CANCEL_REASON = "Cancelled because the employee was deactivated";

/**
 * Narrow departure-handover capability (#341). It carries the persisted
 * evidence the engine re-verifies in its own transaction and may only
 * reassign the exact captured pending assignment of an effective departure.
 * It never approves, rejects, cancels or expires, and never impersonates the
 * admin who initiated the departure.
 */
export const EMPLOYEE_OFFBOARDING_SYSTEM_ID = "employee-offboarding";

export interface DepartureHandoverPrincipal {
	kind: "system";
	systemId: typeof EMPLOYEE_OFFBOARDING_SYSTEM_ID;
	departureId: string;
	employmentPeriodId: string;
	assignmentId: string;
	handoverTaskId: string;
	/** Current worker lease; never part of the stable command fingerprint. */
	claimToken: string;
}

/**
 * The same capability for a deactivation (#1440, Organization ADR 0006): the
 * evidence is an `employee_deactivation` row that no reactivation ended
 * instead of an effective departure.
 */
export interface DeactivationHandoverPrincipal {
	kind: "system";
	systemId: typeof EMPLOYEE_OFFBOARDING_SYSTEM_ID;
	deactivationId: string;
	employmentPeriodId: string;
	assignmentId: string;
	handoverTaskId: string;
	/** Current worker lease; never part of the stable command fingerprint. */
	claimToken: string;
}

export type OffboardingHandoverPrincipal =
	| DepartureHandoverPrincipal
	| DeactivationHandoverPrincipal;

export function isDeactivationHandoverPrincipal(
	principal: OffboardingHandoverPrincipal,
): principal is DeactivationHandoverPrincipal {
	return "deactivationId" in principal && typeof principal.deactivationId === "string";
}

export function isOffboardingHandoverPrincipal(
	principal: ApprovalWorkflowPrincipal,
): principal is OffboardingHandoverPrincipal {
	return principal.kind === "system" &&
		principal.systemId === EMPLOYEE_OFFBOARDING_SYSTEM_ID;
}

/**
 * Narrow scheduled-escalation capability (#255 §3). It may only replace one
 * overdue assignment: never approve, reject, cancel, expire, edit policy or
 * nominate an arbitrary recipient. Its receipts carry a distinct versioned
 * actor fingerprint so they never collide with generic system receipts.
 */
export const APPROVAL_ESCALATION_SYSTEM_ID = "approval-escalation";

/**
 * System capabilities whose receipts carry their own versioned actor fingerprint,
 * so a replay under one capability never returns another capability's result.
 */
export type ApprovalSystemCapability =
	| typeof APPROVAL_ESCALATION_SYSTEM_ID
	| typeof EMPLOYEE_OFFBOARDING_SYSTEM_ID
	| typeof APPROVAL_OWNER_REROUTE_SYSTEM_ID
	| typeof PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID;

export interface ApprovalWorkflowCommandRequest {
	/** Legacy card access may return an exact receipt, but never execute a new command. */
	historicalOnly?: boolean;
	organizationId: string;
	workflowId: string;
	expectedVersion: number;
	idempotencyKey: string;
	principal: ApprovalWorkflowPrincipal;
	command: ApprovalWorkflowCommand;
	/** Opaque reviewed-view handle; validated at transaction time, never authority. */
	reviewedBindingId?: string;
}

export interface ApprovalCommandActorResolver {
	resolve(input: {
		dbService: ApprovalDbService;
		organizationId: string;
		principal: ApprovalWorkflowPrincipal;
	}): Promise<ApprovalCommandActor>;
}

export interface ApprovalSourceIdentity {
	organizationId: string;
	workflowType: ApprovalWorkflowType;
	sourceType: string;
	sourceId: string;
}

export interface ApprovalAssignmentSnapshot {
	id: string;
	organizationId: string;
	workflowId: string;
	stageId: string;
	sequence: number;
	approverEmployeeId: string;
	status: ApprovalAssignmentStatus;
	assignedAt: Instant;
	resolvedAt: Instant | null;
	resolvedBy: ApprovalAssignmentActorIdentity | null;
	reassignedByEmployeeId: string | null;
	reassignedFromAssignmentId: string | null;
	reassignmentMetadata: JsonObject | null;
}

export interface ApprovalStageSnapshot {
	id: string;
	organizationId: string;
	workflowId: string;
	sequence: number;
	label: string;
	resolverSnapshot: JsonObject;
	activationMode: string;
	status: ApprovalStageStatus;
	activatedAt: Instant | null;
	decidedAt: Instant | null;
	decisionReason: string | null;
	legacyApprovalRequestId: string | null;
	assignments: ApprovalAssignmentSnapshot[];
}

export interface ApprovalWorkflowSnapshot extends ApprovalSourceIdentity {
	id: string;
	requesterEmployeeId: string | null;
	status: ApprovalWorkflowStatus;
	currentStageOrder: number | null;
	version: number;
	policySnapshot: JsonObject;
	contextSnapshot: JsonObject;
	displaySnapshot: JsonObject;
	submittedAt: Instant;
	completedAt: Instant | null;
	cancelledAt: Instant | null;
	decisionReason: string | null;
	stages: ApprovalStageSnapshot[];
}

export interface ApprovalWorkflowEventSnapshot {
	id: string;
	organizationId: string;
	workflowId: string;
	version: number;
	eventIndex: number;
	eventType: ApprovalWorkflowEventType;
	actor: ApprovalEventActorIdentity;
	previousState: JsonObject | null;
	resultingState: JsonObject;
	reason: string | null;
	metadata: JsonObject | null;
	references?: ApprovalWorkflowEventReferences;
	idempotencyKey: string | null;
	occurredAt: Instant;
}

export type ApprovalPlannedEntityReference =
	| { kind: "persisted"; id: string }
	| { kind: "allocate"; allocationKey: string };

export interface ApprovalIdentityAllocationIntent {
	/** Idempotent within (organizationId, workflowId, allocationKey). */
	allocationKey: string;
	entityKind: "assignment" | "event";
}

export interface ApprovalTransitionIdentityResolution {
	allocationKey: string;
	entityKind: "assignment" | "event";
	id: string;
}

export type ApprovalEventActorIntent = { kind: "command_actor" }
	| { kind: "system" };

export type ApprovalPlannedActorReference =
	| ApprovalEventActorIntent
	| { kind: "persisted"; actor: ApprovalAssignmentActorIdentity };

export type ApprovalPlannedReassignmentActorReference =
	| ApprovalEventActorIntent
	| { kind: "persisted_employee"; employeeId: string };

export interface ApprovalPlannedAssignmentSnapshot {
	reference: ApprovalPlannedEntityReference;
	organizationId: string;
	workflowId: string;
	stageId: string;
	sequence: number;
	approverEmployeeId: string;
	status: ApprovalAssignmentStatus;
	assignedAt: Instant;
	resolvedAt: Instant | null;
	resolvedBy: ApprovalPlannedActorReference | null;
	reassignedBy: ApprovalPlannedReassignmentActorReference | null;
	reassignedFrom: ApprovalPlannedEntityReference | null;
	reassignmentMetadata: JsonObject | null;
}

export interface ApprovalPlannedStageSnapshot
	extends Omit<ApprovalStageSnapshot, "assignments"> {
	assignments: ApprovalPlannedAssignmentSnapshot[];
}

export interface ApprovalPlannedWorkflowSnapshot
	extends Omit<ApprovalWorkflowSnapshot, "stages"> {
	stages: ApprovalPlannedStageSnapshot[];
}

export interface ApprovalWorkflowEventReferenceIntents {
	assignment?: ApprovalPlannedEntityReference;
	sourceAssignment?: ApprovalPlannedEntityReference;
	targetAssignment?: ApprovalPlannedEntityReference;
}

export interface ApprovalWorkflowEventReferences {
	assignmentId?: string;
	sourceAssignmentId?: string;
	targetAssignmentId?: string;
}

export interface ApprovalWorkflowEventIntent {
	reference: Extract<ApprovalPlannedEntityReference, { kind: "allocate" }>;
	organizationId: string;
	workflowId: string;
	version: number;
	eventIndex: number;
	eventType: ApprovalWorkflowEventType;
	actor: ApprovalEventActorIntent;
	previousState: JsonObject | null;
	resultingState: JsonObject;
	reason: string | null;
	metadata: JsonObject | null;
	references: ApprovalWorkflowEventReferenceIntents;
	occurredAt: Instant;
}

export interface ApprovalOutboxWriteInput {
	organizationId: string;
	workflowId: string;
	eventId: string;
	eventType: string;
	dedupeKey: string;
	payload: JsonObject;
	disposition: ApprovalOutboxDisposition;
	createdAt: Instant;
}

export type ApprovalOutboxWriteResult =
	| { kind: "inserted"; id: string }
	| { kind: "duplicate"; id: string };

export interface ApprovalOutboxWriter {
	write(input: ApprovalOutboxWriteInput): Promise<ApprovalOutboxWriteResult>;
}

export interface ApprovalProjectionWriter {
	write(input: ApprovalProjectionWriteInput): Promise<void>;
}

export interface ApprovalCommandResult {
	snapshot: ApprovalWorkflowSnapshot;
	events: ApprovalWorkflowEventSnapshot[];
	projection: ApprovalProjectionWriteInput;
	outbox: ApprovalOutboxWriteInput[];
}

export type ApprovalWorkflowAuthorizationGrant =
	| "active_assignment"
	| "requester"
	| "manage_approval"
	| "system"
	| "offboarding_reassignment"
	| ApprovalCoveringDeputyGrant;

/**
 * A covering deputy decides an active assignment for its absent approver
 * (#1016, Approvals ADR 0002). The decision event records whom it acted for.
 */
export interface ApprovalCoveringDeputyGrant {
	kind: "covering_deputy";
	actingFor: {
		/** The assignment's approver X, who stays assigned. */
		approverEmployeeId: string;
		/** X's absence naming the deputy. */
		absenceId: string;
	};
}

export function isCoveringDeputyGrant(
	grant: ApprovalWorkflowAuthorizationGrant,
): grant is ApprovalCoveringDeputyGrant {
	return typeof grant === "object" && grant !== null && grant.kind === "covering_deputy";
}

export interface ApprovalWorkflowAuthorization {
	authorize(input: {
		dbService: ApprovalDbService;
		organizationId: string;
		workflow: ApprovalWorkflowSnapshot;
		actor: ApprovalCommandActor;
		command: ApprovalWorkflowCommand;
		/** The engine always passes the request principal; a system actor carries no evidence. */
		principal?: ApprovalWorkflowPrincipal;
		/**
		 * A completed receipt being replayed. Evidence-bearing principals are
		 * re-verified against it instead of against the current pending state.
		 */
		replay?: ApprovalCommandResult;
	}): Promise<ApprovalWorkflowAuthorizationGrant>;
}

export interface ApprovalTransitionResultBuilder {
	build(input: {
		materializedBatch: readonly [
			ApprovalMaterializedTransitionPlan,
			...ApprovalMaterializedTransitionPlan[],
		];
		finalization: ApprovalTerminalFinalizationResult | null;
	}): ApprovalCommandResult;
}

export interface ApprovalEngineClock {
	nowInstant(): Instant;
}

export interface ObservedApprovalOutboxWriteInput
	extends Omit<ApprovalOutboxWriteInput, "disposition"> {
	disposition: "observe";
}

export interface ObservedLegacyTransitionPlan
	extends Omit<ApprovalCommandResult, "outbox"> {
	outbox: ObservedApprovalOutboxWriteInput[];
}

export interface ObservedLegacyTransitionResult
	extends ObservedLegacyTransitionPlan {
	/** The repository atomically persisted the aggregate, children, and these events exactly once. */
	eventPersistence: {
		kind: "aggregate_and_events_persisted";
		eventIds: string[];
	};
}

export interface ApprovalWorkflowRootState {
	status: ApprovalWorkflowStatus;
	currentStageOrder: number | null;
	version: number;
	completedAt: Instant | null;
	cancelledAt: Instant | null;
	decisionReason: string | null;
}

export interface ApprovalWorkflowRootChange {
	previous: ApprovalWorkflowRootState;
	resulting: ApprovalWorkflowRootState;
}

export interface ApprovalStageChange {
	stageId: string;
	previous: ApprovalStageSnapshot;
	resulting: ApprovalPlannedStageSnapshot;
}

export type ApprovalAssignmentChange =
	| {
			kind: "update";
			reference: Extract<ApprovalPlannedEntityReference, { kind: "persisted" }>;
			previous: ApprovalAssignmentSnapshot;
			resulting: ApprovalPlannedAssignmentSnapshot;
	  }
	| {
			kind: "create";
			reference: Extract<ApprovalPlannedEntityReference, { kind: "allocate" }>;
			resulting: ApprovalPlannedAssignmentSnapshot;
	  };

export interface ApprovalTransitionChanges {
	root: ApprovalWorkflowRootChange;
	stages: ApprovalStageChange[];
	assignments: ApprovalAssignmentChange[];
}

export type ApprovalTerminalTransitionIntent =
	| {
			kind: "approve";
			from: "pending";
			to: "approved";
			reason: string | null;
	  }
	| {
			kind: "reject";
			from: "pending";
			to: "rejected";
			reason: string;
	  }
	| {
			kind: "cancel_pending";
			from: "pending";
			to: "cancelled";
			reason: string;
	  }
	| {
			kind: "expire";
			from: "pending";
			to: "expired";
			reason: string;
	  }
	| {
			kind: "cancel_approved";
			from: "approved";
			to: "cancelled";
			reason: string;
			authorization: ApprovedCancellationAuthorization;
	  };

export type ApprovalTransitionNextAction =
	| { kind: "none" }
	| { kind: "needs_activation"; stageId: string; stageOrder: number }
	| {
			kind: "finalize_terminal";
			transition: ApprovalTerminalTransitionIntent;
	  };

export interface ApprovalTransitionPlan {
	expectedVersion: number;
	previousSnapshot: ApprovalWorkflowSnapshot;
	plannedSnapshot: ApprovalPlannedWorkflowSnapshot;
	changes: ApprovalTransitionChanges;
	events: ApprovalWorkflowEventIntent[];
	identityAllocations: ApprovalIdentityAllocationIntent[];
	nextAction: ApprovalTransitionNextAction;
}

export interface ApprovalMaterializedStageChange {
	stageId: string;
	previous: ApprovalStageSnapshot;
	resulting: ApprovalStageSnapshot;
}

export type ApprovalMaterializedAssignmentChange =
	| {
			kind: "update";
			assignmentId: string;
			previous: ApprovalAssignmentSnapshot;
			resulting: ApprovalAssignmentSnapshot;
	  }
	| {
			kind: "create";
			assignmentId: string;
			resulting: ApprovalAssignmentSnapshot;
	  };

export interface ApprovalMaterializedTransitionChanges {
	root: ApprovalWorkflowRootChange;
	stages: ApprovalMaterializedStageChange[];
	assignments: ApprovalMaterializedAssignmentChange[];
}

export interface ApprovalMaterializedWorkflowEvent
	extends ApprovalWorkflowEventSnapshot {
	references: ApprovalWorkflowEventReferences;
	/** Exact JSONB value the repository writes to approval_workflow_event.metadata. */
	persistenceMetadata: JsonObject | null;
}

export interface ApprovalMaterializedTransitionPlan {
	expectedVersion: number;
	resultingSnapshot: ApprovalWorkflowSnapshot;
	changes: ApprovalMaterializedTransitionChanges;
	events: ApprovalMaterializedWorkflowEvent[];
	nextAction: ApprovalTransitionNextAction;
}

export interface ApprovalCommandReceiptIdentity {
	organizationId: string;
	workflowId: string;
	idempotencyKey: string;
	actorFingerprint: string;
	commandFingerprint: string;
}

export interface ApprovalCommandActorBinding {
	/**
	 * Task 2.3 must resolve and verify the employeeId/userId pair from trusted
	 * organization membership before claiming the command receipt.
	 */
	receipt: ApprovalCommandReceiptIdentity;
	/**
	 * The original receipt actor when an internally generated system transition
	 * is materialized under a caller-owned idempotency receipt.
	 */
	receiptActor?: ApprovalCommandActor;
	/** Narrow system capability the receipt actor fingerprint was bound to. */
	systemCapability?: ApprovalSystemCapability;
	actor: ApprovalCommandActor;
}

export interface LegacyApprovalRequestSnapshot {
	id: string;
	organizationId: string;
	entityType: string;
	entityId: string;
	requestedBy: string;
	approverId: string;
	status: "pending" | "approved" | "rejected";
	reason: string | null;
	rejectionReason: string | null;
	approvedAt: Instant | null;
	metadata: JsonObject | null;
	updatedAt: Instant;
}

export type LegacyApprovalChainStatus = "pending"
	| "approved"
	| "rejected"
	| "cancelled";

export interface LegacyApprovalChainSnapshot {
	id: string;
	organizationId: string;
	policyId: string;
	policyNameSnapshot: string;
	entityType: string;
	entityId: string;
	requesterEmployeeId: string;
	currentStageOrder: number;
	status: LegacyApprovalChainStatus;
	createdAt: Instant;
	updatedAt: Instant;
	completedAt: Instant | null;
}

export interface LegacyApprovalChainRowSnapshot {
	id: string;
	organizationId: string;
	chainInstanceId: string;
	policyStageId: string;
	stepOrder: number;
	labelSnapshot: string;
	approverTypeSnapshot: string;
	resolvedApproverEmployeeId: string;
	approvalRequestId: string | null;
	status: LegacyApprovalChainStatus;
	decidedBy: string | null;
	decidedAt: Instant | null;
	createdAt: Instant;
	updatedAt: Instant;
}

export interface VerifiedLegacyApprovalState {
	organizationId: string;
	source: ApprovalSourceIdentity;
	approvalRequest: LegacyApprovalRequestSnapshot | null;
	chain: LegacyApprovalChainSnapshot | null;
	chainRows: LegacyApprovalChainRowSnapshot[];
	sourceSnapshot: JsonObject;
	displaySnapshot?: JsonObject;
	capturedAt: Instant;
}

export interface ObservedLegacyTransition {
	organizationId: string;
	source: ApprovalSourceIdentity;
	before: VerifiedLegacyApprovalState;
	after: VerifiedLegacyApprovalState;
	actor: ApprovalEventActorIdentity;
	idempotencyKey: string;
	expectedVersion: number | null;
}

export interface TransactionalWorkflowRepository {
	findInitialWorkflow(input: {
		organizationId: string;
		workflowType: ApprovalWorkflowType;
		sourceType: string;
		sourceId: string;
		submissionKey: string;
		requesterEmployeeId: string;
		contextSnapshot: JsonObject;
		displaySnapshot: JsonObject;
	}): Promise<
		| { kind: "none" }
		| { kind: "existing"; snapshot: ApprovalWorkflowSnapshot }
		| { kind: "source_conflict" }
	>;
	loadSnapshot(input: {
		organizationId: string;
		workflowId: string;
	}): Promise<ApprovalWorkflowSnapshot>;
	createInitialWorkflow(input: {
		snapshot: ApprovalWorkflowSnapshot;
		events: ApprovalWorkflowEventSnapshot[];
		submissionKey: string;
	}): Promise<
		| { kind: "created"; snapshot: ApprovalWorkflowSnapshot }
		| { kind: "existing"; snapshot: ApprovalWorkflowSnapshot }
		| { kind: "source_conflict" }
	>;
	/**
	 * The receipt identity is scoped by (organizationId, workflowId, idempotencyKey).
	 * A reused key with different actor/command fingerprints returns mismatch. A
	 * concurrent loser waits for and returns the winner's serialized completed result.
	 */
	claimCommand(
		input: ApprovalCommandReceiptIdentity,
	): Promise<
		| { kind: "reserved" }
		| { kind: "completed"; result: ApprovalCommandResult }
		| { kind: "fingerprint_mismatch" }
	>;
	tryAdvanceVersion(input: {
		organizationId: string;
		workflowId: string;
		expectedVersion: number;
	}): Promise< { kind: "advanced"; version: number }
		| { kind: "conflict"; version: number | null }
	>;
	allocateTransitionIdentities(input: {
		organizationId: string;
		workflowId: string;
		identityAllocations: ApprovalIdentityAllocationIntent[];
	}): Promise<ApprovalTransitionIdentityResolution[]>;
	/**
	 * Called after a successful root version CAS. Persists every non-version root
	 * field, materialized stage/assignment change, and append-only event in the
	 * caller-owned transaction.
	 */
	applyMaterializedTransition(
		plan: ApprovalMaterializedTransitionPlan
	): Promise<void>;
	completeCommand(
		input: ApprovalCommandReceiptIdentity & { result: ApprovalCommandResult },
	): Promise<void>;
	applyObservedLegacyTransition(
		input: ObservedLegacyTransition,
	): Promise<ObservedLegacyTransitionResult>;
}

export interface StageActivationInput {
	dbService: ApprovalDbService;
	organizationId: string;
	workflow: ApprovalWorkflowSnapshot;
	stage: ApprovalStageSnapshot;
	actor: ApprovalEventActorIdentity;
	routingContext: JsonObject;
	/**
	 * Set by the transition engine for stages of a persisted workflow, whose
	 * requester may have departed since submission. Defaults to
	 * `new_submission`.
	 */
	requesterMode?: RequesterEligibilityMode;
}

export interface ResolvedStage {
	organizationId: string;
	workflowId: string;
	stageId: string;
	activationMode: string;
	assignments: Array<{
		approverEmployeeId: string;
		metadata: JsonObject;
	}>;
}

export interface StageActivationResolver {
	resolve(input: StageActivationInput): Promise<ResolvedStage>;
}

export interface ApprovalWorkflowSourceMap {
	absence: unknown;
	absence_change: import("../domain-adapters/absence-change.adapter").AbsenceChangeApprovalSource;
	time_correction: unknown;
	manual_time_submission: OrdinaryWorkPeriodApprovalSource;
	policy_clock_out: OrdinaryWorkPeriodApprovalSource;
	travel_expense: unknown;
	shift_request: unknown;
	compliance_exception: unknown;
	period_submission: PeriodSubmissionApprovalSource;
	personal_details_change: import("../domain-adapters/personal-details-change.adapter").PersonalDetailsChangeApprovalSource;
}

/** Loads a source only from the transaction-scoped canonical workflow identity. */
export interface ApprovalWorkflowSourceLoader {
	load<Type extends ApprovalWorkflowType>(input: {
		dbService: ApprovalDbService;
		organizationId: string;
		workflow: ApprovalWorkflowSnapshot & { workflowType: Type };
		actor: ApprovalEventActorIdentity;
	}): Promise<ApprovalWorkflowSourceMap[Type]>;
}

export type { ApprovalWriteGateResult };
