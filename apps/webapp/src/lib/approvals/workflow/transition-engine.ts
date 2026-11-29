import { isInstant } from "@/lib/datetime/temporal-core";
import type {
	ApprovalDomainAdapterContext,
	ApprovalDomainCommand,
	ApprovalTerminalAdapterInput,
	ApprovalTerminalFinalizationResult,
	ApprovalWorkflowTransactionContext,
} from "../domain-adapters/types";
import { mapSequentially } from "../sequential";
import {
	allowsEmployeeDeactivationCancellation,
	employeeDeactivationAdapterCapability,
	isEmployeeDeactivationPrincipal,
} from "./deactivation-cancellation";
import { pinApprovalWriteGate } from "./pinned-write-gate";
import type {
	ApprovalCommandActorResolver,
	ApprovalCommandResult,
	ApprovalMaterializedTransitionPlan,
	ApprovalTransitionResultBuilder,
	ApprovalWorkflowAuthorization,
	ApprovalWorkflowAuthorizationGrant,
	ApprovalWorkflowCommandRequest,
	ApprovalWorkflowSourceLoader,
} from "./ports";
import {
	ABSENCE_CHANGE_OBSOLETE_REASON,
	ABSENCE_CHANGE_OBSOLETE_SYSTEM_ID,
	APPROVAL_ESCALATION_SYSTEM_ID,
	APPROVAL_OWNER_REROUTE_SYSTEM_ID,
	EMPLOYEE_OFFBOARDING_SYSTEM_ID,
	isCoveringDeputyGrant,
	isDeactivationHandoverPrincipal,
	isOffboardingHandoverPrincipal,
	PERIOD_SUBMISSION_CHANGE_SYSTEM_ID,
	PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON,
	PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID,
} from "./ports";
import { isOwnerRoutedApprovalKind } from "./owner-routed-kinds";
import type { ApprovalWorkflowRepository } from "./repository";
import type { ApprovalWorkflowCommand } from "./state-machine";
import {
	ApprovalStateMachineError,
	fingerprintApprovalCommandActor,
	materializeApprovalTransitionPlan,
	planStageActivation,
	planWorkflowTransition,
} from "./state-machine";

export type ApprovalTransitionEngineErrorCode =
	| "malformed_command"
	| "forbidden"
	| "idempotency_mismatch"
	| "version_conflict"
	| "result_scope"
	| "invariant"
	| "activation_cycle";

export class ApprovalTransitionEngineError extends Error {
	readonly code: ApprovalTransitionEngineErrorCode;
	readonly details: Readonly<Record<string, string>>;

	constructor(
		code: ApprovalTransitionEngineErrorCode,
		details: Readonly<Record<string, string>> = {},
	) {
		super(code);
		this.name = "ApprovalTransitionEngineError";
		this.code = code;
		this.details = details;
	}
}

const engineCreatedErrors = new WeakSet<object>();

const CANONICAL_UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type CommandRecord = Record<string, unknown>;

function createApprovalTransitionEngineError(
	code: ApprovalTransitionEngineErrorCode,
	details: Readonly<Record<string, string>> = {},
): ApprovalTransitionEngineError {
	const error = new ApprovalTransitionEngineError(code, details);
	engineCreatedErrors.add(error);
	return error;
}

function malformed(field: string): never {
	throw createApprovalTransitionEngineError("malformed_command", { field });
}

function isEngineCreatedError(
	error: unknown
): error is ApprovalTransitionEngineError {
	return typeof error === "object" &&
		error !== null &&
		engineCreatedErrors.has(error);
}

function commandRecord(value: unknown): CommandRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return malformed("command");
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		return malformed("command");
	}
	return value as CommandRecord;
}

function exactKeys(
	value: CommandRecord,
	required: readonly string[],
	optional: readonly string[] = [],
): void {
	const allowed = new Set([...required, ...optional]);
	const keys = Reflect.ownKeys(value);
	if (
		keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
		required.some((key) => !Object.hasOwn(value, key))
	) {
		malformed("command_shape");
	}
}

function property(value: CommandRecord, key: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (!descriptor?.enumerable || !("value" in descriptor)) {
		return malformed(key);
	}
	return descriptor.value;
}

function canonicalUuid(value: unknown, field: string): string {
	if (typeof value !== "string" || !CANONICAL_UUID.test(value)) {
		return malformed(field);
	}
	return value;
}

function requiredReason(value: unknown): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		return malformed("reason");
	}
	return value;
}

function optionalReason(value: CommandRecord): string | null {
	if (!Object.hasOwn(value, "reason")) return null;
	return requiredReason(property(value, "reason"));
}

function canonicalizeCommand(command: unknown): Record<string, string | null> {
	const value = commandRecord(command);
	const type = property(value, "type");
	if (typeof type !== "string") return malformed("type");

	switch (type) {
		case "approve":
			exactKeys(value, ["type", "stageId", "assignmentId"], ["reason"]);
			return {
				type,
				stageId: canonicalUuid(property(value, "stageId"), "stageId"),
				assignmentId: canonicalUuid(
					property(value, "assignmentId"),
					"assignmentId"
				),
				reason: optionalReason(value),
			};
		case "reject":
			exactKeys(value, ["type", "stageId", "assignmentId", "reason"]);
			return {
				type,
				stageId: canonicalUuid(property(value, "stageId"), "stageId"),
				assignmentId: canonicalUuid(
					property(value, "assignmentId"),
					"assignmentId"
				),
				reason: requiredReason(property(value, "reason")),
			};
		case "cancel":
		case "expire":
			exactKeys(value, ["type", "reason"]);
			return { type, reason: requiredReason(property(value, "reason")) };
		case "reassign":
		case "escalate":
			exactKeys(value, ["type", "stageId", "fromEmployeeId", "toEmployeeId"]);
			return {
				type,
				stageId: canonicalUuid(property(value, "stageId"), "stageId"),
				fromEmployeeId: canonicalUuid(
					property(value, "fromEmployeeId"),
					"fromEmployeeId"
				),
				toEmployeeId: canonicalUuid(
					property(value, "toEmployeeId"),
					"toEmployeeId"
				),
			};
		default:
			return malformed("type");
	}
}

/** Produces a stable receipt value from every semantic state-machine command field. */
export function fingerprintApprovalWorkflowCommand(
	command: ApprovalWorkflowCommand
): string {
	try {
		return JSON.stringify(canonicalizeCommand(command));
	} catch (error) {
		if (isEngineCreatedError(error)) throw error;
		return malformed("command");
	}
}

export interface ApprovalTransitionEngine {
	execute(
		request: ApprovalWorkflowCommandRequest
	): Promise<ApprovalCommandResult>;
	executeInTransactionWithDisposition(
		context: ApprovalWorkflowTransactionContext,
		request: ApprovalWorkflowCommandRequest,
	): Promise<{
		result: ApprovalCommandResult;
		disposition: "executed" | "replayed";
		finalization: ApprovalTerminalFinalizationResult | null;
	}>;
	executeInTransaction(
		context: ApprovalWorkflowTransactionContext,
		request: ApprovalWorkflowCommandRequest,
	): Promise<ApprovalCommandResult>;
}

export interface ApprovalTransitionEngineDependencies {
	repository: ApprovalWorkflowRepository;
	actorResolver: ApprovalCommandActorResolver;
	authorization: ApprovalWorkflowAuthorization;
	sourceLoader: ApprovalWorkflowSourceLoader;
	resultBuilder: ApprovalTransitionResultBuilder;
	clock: { nowInstant(): import("@/lib/datetime/temporal-core").Instant };
}

function engineError(
	code: Exclude<ApprovalTransitionEngineErrorCode, "malformed_command">,
	details: Readonly<Record<string, string>> = {},
): ApprovalTransitionEngineError {
	return createApprovalTransitionEngineError(code, details);
}

function assertSnapshotScope(
	request: ApprovalWorkflowCommandRequest,
	workflow: { id: string; organizationId: string },
): void {
	if (
		workflow.organizationId !== request.organizationId ||
		workflow.id !== request.workflowId
	) {
		throw engineError("forbidden", { field: "workflow_scope" });
	}
}

function allowsAuthorization(
	request: ApprovalWorkflowCommandRequest,
	authorization: ApprovalWorkflowAuthorizationGrant,
	workflowType: string,
): boolean {
	if (isOffboardingHandoverPrincipal(request.principal)) {
		// The departure-handover capability only replaces its captured duty.
		return authorization === "offboarding_reassignment" &&
			request.command.type === "reassign";
	}
	if (authorization === "offboarding_reassignment") return false;
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === "approval-activation"
	) {
		return false;
	}
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === APPROVAL_ESCALATION_SYSTEM_ID
	) {
		// The narrow scheduled capability replaces an overdue assignment only.
		return authorization === "system" && request.command.type === "escalate";
	}
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === PERIOD_SUBMISSION_CHANGE_SYSTEM_ID
	) {
		// The period submission writer seam (#1062) only withdraws a period submission.
		return (
			authorization === "system" &&
			request.command.type === "cancel" &&
			workflowType === "period_submission"
		);
	}
	if (authorization === "active_assignment" || isCoveringDeputyGrant(authorization)) {
		return (
			request.principal.kind === "employee" &&
			(request.command.type === "approve" || request.command.type === "reject")
		);
	}
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === ABSENCE_CHANGE_OBSOLETE_SYSTEM_ID
	) {
		return (authorization === "system" &&
			workflowType === "absence_change" &&
			request.command.type === "cancel" &&
			request.command.reason === ABSENCE_CHANGE_OBSOLETE_REASON
		);
	}
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === APPROVAL_OWNER_REROUTE_SYSTEM_ID
	) {
		// An owner-routed kind's module only moves a leaver's assignment (#2072);
		// the kind's adapter must accept the move too.
		return (
			authorization === "system" &&
			request.command.type === "reassign" &&
			isOwnerRoutedApprovalKind(workflowType)
		);
	}
	if (
		request.principal.kind === "system" &&
		request.principal.systemId === PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID
	) {
		// Employment ending (#2075) only cancels a leaver's open personal details request.
		return (
			authorization === "system" &&
			workflowType === "personal_details_change" &&
			request.command.type === "cancel" &&
			request.command.reason === PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON
		);
	}
	if (isEmployeeDeactivationPrincipal(request.principal)) {
		// The deactivation (#1440) only cancels a former employee's later absence.
		return allowsEmployeeDeactivationCancellation(request, authorization, workflowType);
	}
	if (authorization === "requester") {
		return request.principal.kind === "employee" && request.command.type === "cancel";
	}
	if (authorization === "manage_approval") {
		return request.principal.kind === "employee" && request.command.type !== "expire";
	}
	return (
		request.command.type === "expire" &&
		request.principal.kind === "system" &&
		request.principal.systemId === "approval-expiry"
	);
}

function adapterCommand(
	command: ApprovalWorkflowCommand
): ApprovalDomainCommand | null {
	switch (command.type) {
		case "approve":
			return { kind: "approve", reason: command.reason ?? null };
		case "reject":
			return { kind: "reject", reason: command.reason };
		case "cancel":
			return { kind: "cancel", reason: command.reason };
		default:
			return null;
	}
}

function proposedStatus(
	command: ApprovalDomainCommand
): "approved" | "rejected" | "cancelled" {
	if (command.kind === "approve") return "approved";
	if (command.kind === "reject") return "rejected";
	return "cancelled";
}

function assertResultScope(
	request: ApprovalWorkflowCommandRequest,
	result: ApprovalCommandResult,
): void {
	const snapshotChildrenAreScoped = result.snapshot.stages.every(
		(stage) =>
			stage.organizationId === request.organizationId &&
			stage.workflowId === request.workflowId &&
			stage.assignments.every(
				(assignment) =>
					assignment.organizationId === request.organizationId &&
					assignment.workflowId === request.workflowId &&
					assignment.stageId === stage.id,
			),
	);
	if (
		result.snapshot.organizationId !== request.organizationId ||
		result.snapshot.id !== request.workflowId ||
		!snapshotChildrenAreScoped ||
		result.projection.organizationId !== request.organizationId ||
		result.projection.workflowId !== request.workflowId ||
		result.events.some(
			(event) =>
				event.organizationId !== request.organizationId ||
				event.workflowId !== request.workflowId,
		) ||
		result.outbox.some(
			(outbox) =>
				outbox.organizationId !== request.organizationId ||
				outbox.workflowId !== request.workflowId,
		)
	) {
		throw engineError("result_scope");
	}
}

function comparable(value: unknown): unknown {
	if (isInstant(value)) return value.toString();
	if (Array.isArray(value)) return value.map(comparable);
	if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(record)
				.sort()
				.map((key) => [key, comparable(record[key])]),
		);
	}
	return value;
}

function semanticallyEqual(left: unknown, right: unknown): boolean {
	return JSON.stringify(comparable(left)) === JSON.stringify(comparable(right));
}

interface MaterializedBatchBaseline {
	snapshot: unknown;
	events: unknown[];
	eventReferences: Array<{ eventId: string; eventType: string }>;
}

function createMaterializedBatchBaseline(
	materializedBatch: readonly [
		ApprovalMaterializedTransitionPlan,
		...ApprovalMaterializedTransitionPlan[],
	],
): MaterializedBatchBaseline {
	const finalPass = materializedBatch.at(-1);
	if (!finalPass) invariant({ field: "result_builder" });
	const events = materializedBatch.flatMap((pass) =>
		pass.events.map(
			({ persistenceMetadata: _persistenceMetadata, ...event }) => event
		),
	);
	return {
		snapshot: comparable(finalPass.resultingSnapshot),
		events: events.map(comparable),
		eventReferences: events.map((event) => ({
			eventId: event.id,
			eventType: event.eventType,
		})),
	};
}

function isolateForResultBuilder<T>(value: T): T {
	if (isInstant(value)) return value;
	if (Array.isArray(value)) {
		return value.map(isolateForResultBuilder) as T;
	}
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, child]) => [
				key,
				isolateForResultBuilder(child)
			]),
		) as T;
	}
	return value;
}

function assertResultMatchesMaterializedBatch(
	result: ApprovalCommandResult,
	baseline: MaterializedBatchBaseline,
): void {
	const eventsMatch =
		result.events.length === baseline.events.length &&
		baseline.events.every((event, index) =>
			semanticallyEqual(result.events[index], event)
		);
	const outboxMatches =
		result.outbox.length === baseline.eventReferences.length &&
		baseline.eventReferences.every(
			(event) =>
				result.outbox.filter(
					(outbox) =>
						outbox.eventId === event.eventId &&
						outbox.eventType === event.eventType,
				).length === 1,
		);
	if (
		!semanticallyEqual(result.snapshot, baseline.snapshot) ||
		!eventsMatch ||
		!outboxMatches
	) {
		invariant({ field: "result_builder" });
	}
}

const activationActor = {
	kind: "system",
	employeeId: null,
	userId: null,
} as const;

function invariant(details: Readonly<Record<string, string>> = {}): never {
	throw engineError("invariant", details);
}

export function createApprovalTransitionEngine(
	dependencies: ApprovalTransitionEngineDependencies,
): ApprovalTransitionEngine {
	const executeInTransactionWithDisposition: ApprovalTransitionEngine["executeInTransactionWithDisposition"] =
		async (context, request) => {
			const actor = await dependencies.actorResolver.resolve({
				dbService: context.dbService,
				organizationId: request.organizationId,
				principal: request.principal,
			});
			const actorMatchesPrincipal =
				request.principal.kind === "system"
					? actor.kind === "system"
					: actor.kind === "employee" &&
						actor.userId === request.principal.userId;
			if (!actorMatchesPrincipal) {
				throw engineError("forbidden", { field: "principal_actor" });
			}
			const workflow = await context.repository.loadSnapshot({
				organizationId: request.organizationId,
				workflowId: request.workflowId,
			});
			assertSnapshotScope(request, workflow);
			const gate = await context.writeGate.acquire({
				organizationId: request.organizationId,
				workflowType: workflow.workflowType,
			});
			assertSnapshotScope(request, workflow);
			if (gate.authority !== "canonical") {
				throw engineError("forbidden", {
					field: "canonical_authority",
					mode: gate.mode,
				});
			}
			const offboardingPrincipal = isOffboardingHandoverPrincipal(
				request.principal
			)
				? request.principal
				: null;
			const systemCapability = offboardingPrincipal
				? EMPLOYEE_OFFBOARDING_SYSTEM_ID
				: request.principal.kind === "system" &&
						(request.principal.systemId === APPROVAL_ESCALATION_SYSTEM_ID ||
							request.principal.systemId === APPROVAL_OWNER_REROUTE_SYSTEM_ID ||
							request.principal.systemId ===
								PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID)
					? request.principal.systemId
					: undefined;
			const receipt = {
				organizationId: request.organizationId,
				workflowId: request.workflowId,
				idempotencyKey: request.idempotencyKey,
				actorFingerprint: fingerprintApprovalCommandActor(
					actor,
					systemCapability
				),
				commandFingerprint: fingerprintApprovalWorkflowCommand(request.command),
			};
			const claim = await context.repository.claimCommand(receipt);
			if (claim.kind === "completed") {
				assertResultScope(request, claim.result);
				if (offboardingPrincipal) {
					// A handover replay still proves current evidence and the
					// recorded transfer; the lease may have rotated since.
					const replayAuthorization =
						await dependencies.authorization.authorize({
							dbService: context.dbService,
							organizationId: request.organizationId,
							workflow,
							actor,
							command: request.command,
							principal: request.principal,
							replay: claim.result,
						});
					if (
						!allowsAuthorization(
							request,
							replayAuthorization,
							workflow.workflowType
						)
					) {
						throw engineError("forbidden", { command: request.command.type });
					}
				}
				return {
					result: claim.result,
					disposition: "replayed",
					finalization: null,
				};
			}
			if (claim.kind === "fingerprint_mismatch") {
				throw engineError("idempotency_mismatch");
			}
			if (request.historicalOnly) {
				// The enclosing transaction rolls back any new receipt reservation.
				throw engineError("forbidden", {
					field: "historical_receipt_required",
				});
			}
			if (workflow.version !== request.expectedVersion) {
				throw engineError("version_conflict", {
					expectedVersion: String(request.expectedVersion),
					actualVersion: String(workflow.version),
				});
			}

			const authorization = await dependencies.authorization.authorize({
				dbService: context.dbService,
				organizationId: request.organizationId,
				workflow,
				actor,
				command: request.command,
				principal: request.principal,
			});
			if (
				!allowsAuthorization(request, authorization, workflow.workflowType)
			) {
				throw engineError("forbidden", { command: request.command.type });
			}

			const adapter = context.adapterRegistry.get(workflow.workflowType);
			// The snapshot was read before the version CAS. A concurrent command that
			// committed meanwhile also moved the source, so a source or adapter check
			// that fails against this stale snapshot is a version race, not a bad source.
			const reportingVersionRace = async <T>(step: () => Promise<T>): Promise<T> => {
				try {
					return await step();
				} catch (error) {
					const current = await context.repository.loadSnapshot({
						organizationId: request.organizationId,
						workflowId: request.workflowId,
					});
					if (current.version !== workflow.version) {
						throw engineError("version_conflict", {
							expectedVersion: String(workflow.version),
							actualVersion: String(current.version),
						});
					}
					throw error;
				}
			};
			const source = await reportingVersionRace(() =>
				dependencies.sourceLoader.load({
					dbService: context.dbService,
					organizationId: request.organizationId,
					workflow,
					actor,
				}),
			);
			const adapterContext: ApprovalDomainAdapterContext<unknown> = {
				organizationId: request.organizationId,
				workflow,
				sourceIdentity: {
					organizationId: workflow.organizationId,
					workflowType: workflow.workflowType,
					sourceType: workflow.sourceType,
					sourceId: workflow.sourceId,
				},
				source,
				actor,
				...employeeDeactivationAdapterCapability(request.principal),
			};
			const capabilities = await reportingVersionRace(() =>
				adapter.getTrustedCapabilities(adapterContext),
			);
			const preflight = adapterCommand(request.command);
			if (preflight) {
				await reportingVersionRace(() =>
					adapter.preflightCommand({
						...adapterContext,
						command: preflight,
						proposedStatus: proposedStatus(preflight),
					}),
				);
			}
			const moveGate = adapter.preflightReassignment?.bind(adapter);
			if (
				(request.command.type === "reassign" || request.command.type === "escalate") &&
				moveGate
			) {
				const move = request.command;
				await reportingVersionRace(() =>
					moveGate({
						...adapterContext,
						command: {
							kind: move.type,
							stageId: move.stageId,
							fromEmployeeId: move.fromEmployeeId,
							toEmployeeId: move.toEmployeeId,
						},
						principal: request.principal,
					}),
				);
			}
			const decisionCommand =
				request.command.type === "approve" || request.command.type === "reject"
					? request.command
					: null;
			if (
				request.reviewedBindingId !== undefined &&
				(!decisionCommand || !adapter.preflightDecisionEvidence)
			) {
				// A reviewed binding is never silently ignored.
				throw engineError("forbidden", { field: "reviewed_binding" });
			}
			const decisionEvidence = decisionCommand
				? {
						...adapterContext,
						dbService: context.dbService,
						command: decisionCommand,
						reviewedBindingId: request.reviewedBindingId ?? null,
					}
				: null;
			if (decisionEvidence && adapter.preflightDecisionEvidence) {
				await adapter.preflightDecisionEvidence(decisionEvidence);
			}
			const policy =
				request.command.type === "cancel" && workflow.status === "approved"
					? {
							kind: "approved_cancellation" as const,
							authorization: capabilities.canCancelAfterApproval
								? await context.adapterRegistry.authorizeApprovedCancellation(
										adapterContext
									)
								: (() => {
										throw engineError("forbidden", { command: "cancel" });
									})(),
						}
					: ({ kind: "standard" } as const);
			const plan = planWorkflowTransition(
				workflow,
				request.command,
				policy,
				dependencies.clock.nowInstant(),
				offboardingPrincipal
					? {
							// Stable lineage only; the worker lease is never recorded.
							offboardingLineage: {
								...(isDeactivationHandoverPrincipal(offboardingPrincipal)
									? { deactivationId: offboardingPrincipal.deactivationId }
									: { departureId: offboardingPrincipal.departureId }),
								employmentPeriodId: offboardingPrincipal.employmentPeriodId,
								handoverTaskId: offboardingPrincipal.handoverTaskId,
								sourceAssignmentId: offboardingPrincipal.assignmentId,
							},
						}
					: isCoveringDeputyGrant(authorization)
						? { actingFor: authorization.actingFor }
						: {},
			);
			if (plan.expectedVersion !== request.expectedVersion) {
				throw engineError("version_conflict", {
					expectedVersion: String(request.expectedVersion),
					actualVersion: String(plan.expectedVersion),
				});
			}

			const terminal = plan.nextAction;
			const terminalTransition =
				terminal.kind === "finalize_terminal" ? terminal.transition : null;

			const materializeAndApply = async (
				transitionPlan: typeof plan,
				commandActor: typeof actor,
			) => {
				const identities =
					await context.repository.allocateTransitionIdentities({
						organizationId: request.organizationId,
						workflowId: request.workflowId,
						identityAllocations: transitionPlan.identityAllocations,
					});
				const materialized = materializeApprovalTransitionPlan(
					transitionPlan,
					identities,
					{
						receipt,
						receiptActor: commandActor.kind === "system" ? actor : undefined,
						...(systemCapability ? { systemCapability } : {}),
						actor: commandActor,
					}
				);
				const cas = await context.repository.tryAdvanceVersion({
					organizationId: request.organizationId,
					workflowId: request.workflowId,
					expectedVersion: transitionPlan.expectedVersion,
				});
				if (cas.kind === "conflict") {
					throw engineError("version_conflict", {
						expectedVersion: String(transitionPlan.expectedVersion),
						actualVersion: cas.version === null ? "" : String(cas.version),
					});
				}
				await context.repository.applyMaterializedTransition(materialized);
				return materialized;
			};

			let materialized = await materializeAndApply(plan, actor);
			const materializedBatch: [
				ApprovalMaterializedTransitionPlan,
				...ApprovalMaterializedTransitionPlan[],
			] = [materialized];
			let finalization = null;
			if (terminalTransition) {
				const terminalInput: ApprovalTerminalAdapterInput<unknown> = {
					...adapterContext,
					workflow: materialized.resultingSnapshot,
					dbService: context.dbService,
					transition: terminalTransition,
					finalizationCause: "command",
					finalizedAt: dependencies.clock.nowInstant(),
				};
				await adapter.preflightTerminal(terminalInput);
				finalization = await adapter.finalizeTerminal(terminalInput);
			}
			let currentSnapshot = materialized.resultingSnapshot;
			let activationPasses = 0;
			const activationPassLimit = workflow.stages.length + 1;
			const routingContext =
				materialized.nextAction.kind === "needs_activation"
					? await adapter.produceRoutingContext(adapterContext)
					: null;

			while (materialized.nextAction.kind === "needs_activation") {
				if (activationPasses >= activationPassLimit) {
					throw engineError("activation_cycle", {
						limit: String(activationPassLimit),
					});
				}
				const requested = materialized.nextAction;
				const stage = currentSnapshot.stages.find(
					(candidate) =>
						candidate.id === requested.stageId &&
						candidate.sequence === requested.stageOrder,
				);
				if (
					!stage ||
					currentSnapshot.status !== "pending" ||
					currentSnapshot.currentStageOrder !== requested.stageOrder ||
					stage.organizationId !== request.organizationId ||
					stage.workflowId !== request.workflowId ||
					stage.status !== "waiting" ||
					routingContext === null
				) {
					invariant({ activation: "missing_or_invalid_stage" });
				}
				const resolved = await context.activationResolver.resolve({
					dbService: context.dbService,
					organizationId: request.organizationId,
					workflow: currentSnapshot,
					stage,
					actor: activationActor,
					routingContext,
					requesterMode: "existing_workflow",
				});
				if (
					resolved.organizationId !== request.organizationId ||
					resolved.workflowId !== request.workflowId ||
					resolved.stageId !== stage.id
				) {
					invariant({ activation: "resolver_scope" });
				}
				let activationPlan: typeof plan;
				try {
					activationPlan = planStageActivation(
						currentSnapshot,
						resolved,
						dependencies.clock.nowInstant(),
					);
				} catch (error) {
					if (error instanceof ApprovalStateMachineError) {
						invariant({ activation: error.code });
					}
					throw error;
				}
				const activationMaterialized = await materializeAndApply(
					activationPlan,
					activationActor
				);
				materializedBatch.push(activationMaterialized);
				materialized = activationMaterialized;
				currentSnapshot = materialized.resultingSnapshot;
				activationPasses += 1;

				if (materialized.nextAction.kind === "finalize_terminal") {
					const activationTerminalInput: ApprovalTerminalAdapterInput<unknown> =
						{
							...adapterContext,
							workflow: currentSnapshot,
							actor: activationActor,
							dbService: context.dbService,
							transition: materialized.nextAction.transition,
							finalizationCause: "activation",
							finalizedAt: dependencies.clock.nowInstant(),
						};
					await adapter.preflightTerminal(activationTerminalInput);
					finalization = await adapter.finalizeTerminal(
						activationTerminalInput
					);
				}
			}
			const resultBaseline = createMaterializedBatchBaseline(materializedBatch);
			const result = dependencies.resultBuilder.build({
				materializedBatch: isolateForResultBuilder(materializedBatch),
				finalization,
			});
			assertResultScope(request, result);
			assertResultMatchesMaterializedBatch(result, resultBaseline);
			if (decisionEvidence && adapter.recordDecisionEvidence) {
				await adapter.recordDecisionEvidence({
					...decisionEvidence,
					receipt: {
						idempotencyKey: receipt.idempotencyKey,
						actorFingerprint: receipt.actorFingerprint,
						commandFingerprint: receipt.commandFingerprint,
					},
					result,
					finalization,
				});
			}
			if (gate.compatibilityWriting) {
				await context.compatibilityWriter
					.withWriteGate(
						pinApprovalWriteGate({
							organizationId: result.snapshot.organizationId,
							workflowType: result.snapshot.workflowType,
							authority: gate,
							refuse: () => invariant({ mirror: "write_gate_scope" }),
						}),
					)
					.mirrorCanonicalToLegacy({ result });
			}
			await context.projectionWriter.write(result.projection);
			await mapSequentially(result.outbox, (outbox) =>
				context.outboxWriter.write(outbox)
			);
			await context.repository.completeCommand({ ...receipt, result });
			return { result, disposition: "executed", finalization };
		};
	const executeInTransaction: ApprovalTransitionEngine["executeInTransaction"] =
		async (context, request,) =>
			(await executeInTransactionWithDisposition(context, request)).result;
	return {
		execute: (request) =>
			dependencies.repository.withTransaction((context) =>
				executeInTransaction(context, request)
			),
		executeInTransaction,
		executeInTransactionWithDisposition,
	};
}
