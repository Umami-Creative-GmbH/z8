import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { employee } from "@/db/schema";
import { startApprovalWorkflow } from "@/lib/approvals/workflow/start-workflow";
import { APPROVAL_OWNER_REROUTE_SYSTEM_ID, type JsonObject } from "@/lib/approvals/workflow/ports";
import type { ApprovalWorkflowCommand } from "@/lib/approvals/workflow/state-machine";
import { AuditAction } from "@/lib/audit-logger";
import { type Instant, plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import {
	listPersonalDetailsDeciders,
	type PersonalDetailsDecider,
	resolvePersonalDetailsRight,
} from "./access";
import { loadBankAccountHistory, writeBankAccountEntry } from "./bank-account-store";
import { type PendingChangedEmail, recordPersonalDetailsChangedNotice } from "./changed-notice";
import {
	afterCommit,
	employmentEndingCancellations,
	lockedOpenRequest,
	openRequestScope,
	ownEmployee,
	PERSONAL_DETAILS_CHANGE_SOURCE_TYPE,
	PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
	type PersonalDetailsRequestDependencies,
	parseReason,
	pendingEmailOf,
	refuseUnlessOpen,
	type Runtime,
	type RuntimeContext,
	runtimeOf,
	type Transaction,
	txOf,
} from "./change-request-runtime";
import {
	type ChangeRequestValues,
	countLinkedChangeRequests,
	hasOpenChangeRequest,
	insertChangeRequest,
	linkChangeRequestWorkflow,
	loadChangeRequest,
	type StoredChangeRequest,
	settleChangeRequest,
} from "./change-request-store";
import {
	type HealthInsuranceValue,
	parseHealthInsurance,
	type StatutoryInsurerList,
} from "./health-insurance";
import {
	loadHealthInsuranceHistory,
	refuseUnlessHoldsHealthInsurance,
	writeHealthInsuranceEntry,
} from "./health-insurance-store";
import {
	type PersonalDetailsRefusalDetails,
	type PersonalDetailsRequestInput,
	type PersonalDetailsRequestStatus,
	PersonalDetailsRefusal,
} from "./types";
import {
	type BankAccountValue,
	ibanLastFour,
	parseBankAccount,
	parseValidFrom,
} from "./validation";
import { auditTrailOf, inPersonalDetailsWrite, lockPersonalDetailsPart } from "./write-transaction";

/*
 * Personal details change requests (#2072, spec #2068): an employee asks for a
 * change to their own personal details from today or later; one of the people
 * who may decide (`listPersonalDetailsDeciders`) approves it as asked or rejects
 * it with a reason, through the canonical-only approval kind
 * `personal_details_change`. The kind fixes its own route: one stage assigned to
 * every decider but the requester; the first decision settles it. Who decides
 * follows the rule at read and decide time, not those assignments: a decider
 * without one takes one over when deciding. When only the
 * requester may decide, the request is approved at once (self-approved); when
 * others may decide but none has an employee record, it is refused (`routeOf`).
 *
 * An approved request applies in the decision's transaction, under the part's
 * write lock, with the mandatory "personal details changed" notice, as any change.
 */

const STAGE_LABEL = "Personal details";

/** The request as the approval workflow carries it; never a value in its snapshots. */
export type PersonalDetailsChangeApprovalSource = StoredChangeRequest;

/** A request's parsed value, by part: what is stored and applied as asked. */
type ParsedRequestValue =
	| { part: "bank_account"; value: BankAccountValue }
	| { part: "health_insurance"; value: HealthInsuranceValue };

/**
 * The asked value, checked as strictly as a direct change: a health insurance
 * request picks only an insurer still on the list, and stores it with the name
 * and Betriebsnummer it had when picked, so approval applies what the employee saw.
 */
function parseRequestValue(
	input: PersonalDetailsRequestInput,
	statutoryInsurers: StatutoryInsurerList | undefined,
):
	| { ok: true; parsed: ParsedRequestValue }
	| { ok: false; errors: NonNullable<PersonalDetailsRefusalDetails["fields"]> } {
	if (input.part === "bank_account") {
		const value = parseBankAccount(input.value);
		return value.ok
			? { ok: true, parsed: { part: input.part, value: value.value } }
			: { ok: false, errors: value.errors };
	}
	const value = parseHealthInsurance(input.value, statutoryInsurers);
	return value.ok
		? { ok: true, parsed: { part: input.part, value: value.value } }
		: { ok: false, errors: value.errors };
}

function parseRequest(
	input: PersonalDetailsRequestInput,
	today: string,
	statutoryInsurers: StatutoryInsurerList | undefined,
): { validFrom: string; value: ParsedRequestValue; reason: string | null } {
	const validFrom = parseValidFrom(input.validFrom);
	const value = parseRequestValue(input, statutoryInsurers);
	const reason = parseReason(input.reason);
	const validFromError = !validFrom.ok
		? validFrom.code
		: validFrom.value.toString() < today
			? ("valid_from_past" as const)
			: null;
	if (!value.ok || validFromError) {
		throw new PersonalDetailsRefusal("invalid_input", "The request is not valid", {
			fields: {
				...(value.ok ? {} : value.errors),
				...(validFromError ? { validFrom: validFromError } : {}),
			},
		});
	}
	return { validFrom: input.validFrom, value: value.parsed, reason };
}

/**
 * Whom a request is assigned to: every decider but the requester. The requester
 * alone is named only when no one else may decide at all, which approves the
 * request at once. Deciders are found by membership, as the single-viewer rule
 * finds them, but an approval is assigned to an employee record: when others
 * may decide yet none of them has one, the request is refused rather than
 * approved by the requester.
 */
function routeOf(
	deciders: readonly PersonalDetailsDecider[],
	requester: { id: string; userId: string },
): string[] {
	const others = deciders.filter((decider) => decider.userId !== requester.userId);
	if (others.length === 0) {
		if (deciders.length === 0) {
			throw new PersonalDetailsRefusal("no_decider", "No one may decide this request");
		}
		return [requester.id];
	}
	const assignable = others.flatMap((decider) => (decider.employeeId ? [decider.employeeId] : []));
	if (assignable.length === 0) {
		throw new PersonalDetailsRefusal(
			"decider_without_employee_record",
			"No one who may decide this request has an employee record to assign it to",
		);
	}
	return assignable;
}

/** The asked value next to the value in force on its valid-from day, as the request stores them. */
async function requestValues(
	tx: Transaction,
	scope: { organizationId: string; employeeId: string },
	asked: ParsedRequestValue,
	validFrom: string,
): Promise<ChangeRequestValues> {
	const inForce = <Value>(history: { validFrom: string; value: Value | null }[]) =>
		history.find((entry) => entry.validFrom <= validFrom)?.value ?? null;
	if (asked.part === "health_insurance") {
		return {
			part: asked.part,
			original: inForce(await loadHealthInsuranceHistory(tx, scope)),
			proposed: asked.value,
		};
	}
	return {
		part: asked.part,
		original: inForce(await loadBankAccountHistory(tx, scope)),
		proposed: asked.value,
	};
}

/** What one settled request did, to finish after commit. */
type Settlement = { email: PendingChangedEmail | null };

/**
 * Settles an open request in the deciding transaction: an approval applies the
 * proposed value from its valid-from with the mandatory notice; every outcome is
 * audited without values. Called by the approval kind's adapter when its
 * workflow ends, and for a self-approved request when it starts.
 */
export async function settlePersonalDetailsChangeRequest(
	tx: Transaction,
	input: {
		request: StoredChangeRequest;
		status: Exclude<PersonalDetailsRequestStatus, "open">;
		/** The decider, the requester (withdrawn, self-approved), or null for the system. */
		actorUserId: string | null;
		decisionReason: string | null;
		at: Instant;
		selfApproved?: boolean;
	},
): Promise<Settlement> {
	const { request } = input;
	await lockPersonalDetailsPart(tx, {
		organizationId: request.organizationId,
		employeeId: request.employeeId,
		part: request.part,
	});
	const audit = auditTrailOf(tx);
	const settled = await settleChangeRequest(tx, {
		organizationId: request.organizationId,
		id: request.id,
		status: input.status,
		at: input.at,
		decidedBy: input.actorUserId,
		decisionReason: input.decisionReason,
		selfApproved: input.selfApproved,
	});
	if (!settled)
		throw new PersonalDetailsRefusal("request_not_open", "The request is no longer open");
	let email: PendingChangedEmail | null = null;
	let correction = false;
	if (input.status === "approved") {
		const scope = { organizationId: request.organizationId, employeeId: request.employeeId };
		const decider = input.actorUserId ?? request.submittedBy;
		if (request.part === "health_insurance") {
			// Applying it is a health insurance write: never for an External Contractor,
			// who may have become one while the request was open.
			await refuseUnlessHoldsHealthInsurance(tx, scope);
			({ replaced: correction } = await writeHealthInsuranceEntry(tx, {
				...scope,
				validFrom: request.validFrom,
				actorUserId: decider,
				value: request.proposed,
			}));
		} else {
			({ replaced: correction } = await writeBankAccountEntry(tx, {
				...scope,
				validFrom: request.validFrom,
				actorUserId: decider,
				value: request.proposed,
			}));
		}
		const [subject] = await tx
			.select({ userId: employee.userId })
			.from(employee)
			.where(
				and(
					eq(employee.id, request.employeeId),
					eq(employee.organizationId, request.organizationId),
				),
			)
			.limit(1);
		if (!subject) throw new PersonalDetailsRefusal("not_found", "Employee not found");
		email = await recordPersonalDetailsChangedNotice(
			tx,
			{
				...scope,
				employeeUserId: subject.userId,
				validFrom: request.validFrom,
				changeId: randomUUID(),
				...(request.part === "health_insurance"
					? { part: "health_insurance" as const, outcome: { kind: "changed" as const } }
					: {
							part: "bank_account" as const,
							outcome: {
								kind: "changed" as const,
								ibanLastFour: ibanLastFour(request.proposed.iban),
							},
						}),
			},
			input.at,
		);
	}
	// A cancellation by Employment ending is audited under the ending's actor and cause.
	const ending =
		input.status === "cancelled" && input.actorUserId === null
			? employmentEndingCancellations.get(tx)
			: undefined;
	await audit.record(tx, {
		organizationId: request.organizationId,
		action: SETTLED_ACTIONS[input.status],
		actorUserId: ending?.actorUserId ?? input.actorUserId ?? request.submittedBy,
		targetType: "employee",
		targetId: request.employeeId,
		employeeId: request.employeeId,
		// Never the values: the audit log must not hold another copy of them.
		metadata: {
			...ending?.auditMetadata,
			part: request.part,
			validFrom: request.validFrom,
			requestId: request.id,
			...(input.status === "approved"
				? { selfApproved: input.selfApproved === true, correction }
				: {}),
			...(input.actorUserId === null ? { bySystem: true } : {}),
		},
	});
	return { email };
}

const SETTLED_ACTIONS = {
	approved: AuditAction.PERSONAL_DETAILS_REQUEST_APPROVED,
	rejected: AuditAction.PERSONAL_DETAILS_REQUEST_REJECTED,
	withdrawn: AuditAction.PERSONAL_DETAILS_REQUEST_WITHDRAWN,
	cancelled: AuditAction.PERSONAL_DETAILS_REQUEST_CANCELLED,
} as const;

/** The request an approval workflow of the kind decides, or null. */
export function loadPersonalDetailsChangeApprovalSource(
	client: Pick<Transaction, "select">,
	input: { organizationId: string; id: string },
): Promise<PersonalDetailsChangeApprovalSource | null> {
	return loadChangeRequest(client, input);
}

/**
 * An employee requests a change to their own personal details from a valid-from
 * of today or later in the organization's timezone, validated as a direct
 * change is. At most one request per part is open. It goes to everyone who may
 * decide but the requester; when that is no one but the requester, it is
 * approved at once and audited as self-approved, and the employee is told as
 * for any change.
 */
export async function requestPersonalDetailsChange(
	input: { organizationId: string; actorUserId: string } & PersonalDetailsRequestInput,
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<{ requestId: string; status: "open" | "approved" }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	const today = plainDateAt(clock.nowInstant(), timezone).toString();
	const parsed = parseRequest(input, today, dependencies.statutoryInsurers);
	const requester = await ownEmployee(database, input);
	const runtime = runtimeOf(database, clock);
	const scope = { organizationId: input.organizationId, employeeId: requester.id };
	const result = await inPersonalDetailsWrite(
		{ ...scope, part: input.part },
		(body) => runtime.repository.withTransaction(body),
		txOf,
		async (context, audit) => {
			const tx = txOf(context);
			await ownEmployee(tx, input);
			if (await hasOpenChangeRequest(tx, { ...scope, part: input.part })) {
				throw new PersonalDetailsRefusal(
					"request_open",
					"An open request for this part waits for its decision",
				);
			}
			if (input.part === "health_insurance") {
				await refuseUnlessHoldsHealthInsurance(tx, scope);
			}
			const now = clock.nowInstant();
			const request = await insertChangeRequest(tx, {
				...scope,
				...(await requestValues(tx, scope, parsed.value, parsed.validFrom)),
				validFrom: parsed.validFrom,
				reason: parsed.reason,
				submittedBy: input.actorUserId,
				at: now,
			});
			const approverEmployeeIds = routeOf(await listPersonalDetailsDeciders(tx, scope), requester);
			const routingContext = {
				organizationId: input.organizationId,
				workflowType: PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
				source: { type: PERSONAL_DETAILS_CHANGE_SOURCE_TYPE, id: request.id },
				requesterEmployeeId: requester.id,
				teamIds: [],
				locationId: null,
				absenceCategoryId: null,
				travelExpenseAmount: null,
				overtimeRisk: null,
				employeeGroupIds: [],
			};
			const link = (workflowId: string, affectedRows: number) => ({
				organizationId: input.organizationId,
				sourceType: PERSONAL_DETAILS_CHANGE_SOURCE_TYPE,
				sourceId: request.id,
				workflowId,
				affectedRows,
			});
			const started = await startApprovalWorkflow({
				nowInstant: () => now,
				context,
				organizationId: input.organizationId,
				workflowType: PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
				sourceIdentity: {
					organizationId: input.organizationId,
					workflowType: PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
					sourceType: PERSONAL_DETAILS_CHANGE_SOURCE_TYPE,
					sourceId: request.id,
				},
				requesterEmployeeId: requester.id,
				actor: { kind: "employee", employeeId: requester.id, userId: input.actorUserId },
				submissionKey: `personal-details-change:${request.id}`,
				defaultApproverEmployeeId: null,
				namedRoute: {
					label: STAGE_LABEL,
					approverEmployeeIds,
				},
				routingContext,
				// The workflow's snapshots carry no value: only what the request is about.
				contextSnapshot: { ...routingContext },
				displayProjection: {
					displayPayload: { part: request.part, validFrom: request.validFrom },
					searchText: "personal details",
				},
				bindSourceWorkflow: async (workflowId) =>
					link(
						workflowId,
						await linkChangeRequestWorkflow(tx, {
							organizationId: input.organizationId,
							id: request.id,
							workflowId,
						}),
					),
				verifySourceWorkflow: async (workflowId) =>
					link(
						workflowId,
						await countLinkedChangeRequests(tx, {
							organizationId: input.organizationId,
							id: request.id,
							workflowId,
						}),
					),
			});
			await audit.record(tx, {
				organizationId: input.organizationId,
				action: AuditAction.PERSONAL_DETAILS_REQUEST_SUBMITTED,
				actorUserId: input.actorUserId,
				targetType: "employee",
				targetId: requester.id,
				employeeId: requester.id,
				metadata: { part: request.part, validFrom: request.validFrom, requestId: request.id },
			});
			if (!started.terminal) {
				return {
					requestId: request.id,
					workflowId: started.snapshot.id,
					status: "open" as const,
					email: null,
				};
			}
			if (started.status !== "approved") {
				throw new Error("A personal details change request ended at its start without approval");
			}
			const { email } = await settlePersonalDetailsChangeRequest(tx, {
				request,
				status: "approved",
				actorUserId: input.actorUserId,
				decisionReason: null,
				at: now,
				selfApproved: true,
			});
			return {
				requestId: request.id,
				workflowId: started.snapshot.id,
				status: "approved" as const,
				email,
			};
		},
	);
	await afterCommit(database, clock, {
		organizationId: input.organizationId,
		requestId: result.requestId,
		workflowId: result.workflowId,
		email: result.email,
	});
	return { requestId: result.requestId, status: result.status };
}

/** The employee withdraws their own open request; a decided one can no longer be withdrawn. */
export async function withdrawPersonalDetailsRequest(
	input: { organizationId: string; actorUserId: string; requestId: string },
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<{ status: "withdrawn" }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const scope = await openRequestScope(database, input);
	const runtime = runtimeOf(database, clock);
	const result = await inPersonalDetailsWrite(
		scope,
		(body) => runtime.repository.withTransaction(body),
		txOf,
		async (context) => {
			const tx = txOf(context);
			const requester = await ownEmployee(tx, input);
			const request = await lockedOpenRequest(tx, input);
			if (request.employeeId !== requester.id) {
				throw new PersonalDetailsRefusal("not_found", "Request not found");
			}
			refuseUnlessOpen(request);
			const snapshot = await context.repository.loadSnapshot({
				organizationId: input.organizationId,
				workflowId: request.approvalWorkflowId,
			});
			await runtime.transitionEngine.executeInTransactionWithDisposition(context, {
				organizationId: input.organizationId,
				workflowId: snapshot.id,
				expectedVersion: snapshot.version,
				idempotencyKey: `personal-details-change-withdraw:${request.id}`,
				principal: { kind: "employee", userId: input.actorUserId },
				command: { type: "cancel", reason: "Withdrawn by the employee" },
			});
			return { workflowId: snapshot.id, requestId: request.id };
		},
	);
	await afterCommit(database, clock, {
		organizationId: input.organizationId,
		...result,
		email: null,
	});
	return { status: "withdrawn" };
}

/**
 * The decider's own pending assignment of an open request, made theirs first
 * when they hold none. Who decides follows the decider rule now, not who was
 * assigned at submission: assignees may since have lost the right (an org admin
 * demoted, a grant revoked or narrowed) and others gained it. So a decider
 * without an assignment takes one over through the owner re-route
 * (`APPROVAL_OWNER_REROUTE_SYSTEM_ID`), preferring one whose holder no longer
 * decides, and decides on it in the same transaction, under the part's lock.
 * The caller has checked the actor's right; an assignment needs an employee
 * record, so a decider without one cannot decide.
 */
async function assignmentOfDecider(
	context: RuntimeContext,
	runtime: Runtime,
	input: {
		organizationId: string;
		actorUserId: string;
		request: StoredChangeRequest & { approvalWorkflowId: string };
	},
) {
	const tx = txOf(context);
	const { organizationId, request } = input;
	const load = () =>
		context.repository.loadSnapshot({ organizationId, workflowId: request.approvalWorkflowId });
	const pendingOf = (snapshot: Awaited<ReturnType<typeof load>>) => {
		const stage =
			snapshot.status === "pending"
				? snapshot.stages.find((candidate) => candidate.status === "pending")
				: undefined;
		const pending = stage?.assignments.filter((assignment) => assignment.status === "pending");
		if (!stage || !pending?.length) {
			throw new PersonalDetailsRefusal("request_not_open", "The request is no longer open");
		}
		return { stageId: stage.id, pending };
	};
	const [actor] = await tx
		.select({ id: employee.id })
		.from(employee)
		.where(and(eq(employee.organizationId, organizationId), eq(employee.userId, input.actorUserId)))
		.limit(1);
	if (!actor) {
		throw new PersonalDetailsRefusal(
			"not_allowed",
			"Deciding a request needs an employee record to assign it to",
		);
	}
	const snapshot = await load();
	const { stageId, pending } = pendingOf(snapshot);
	const own = pending.find((assignment) => assignment.approverEmployeeId === actor.id);
	if (own) return { snapshot, assignment: { id: own.id, stageId } };

	let source = pending[0];
	for (const assignment of pending) {
		const [holder] = await tx
			.select({ userId: employee.userId })
			.from(employee)
			.where(
				and(
					eq(employee.organizationId, organizationId),
					eq(employee.id, assignment.approverEmployeeId),
				),
			)
			.limit(1);
		const right = holder
			? await resolvePersonalDetailsRight(tx, {
					organizationId,
					actorUserId: holder.userId,
					employeeId: request.employeeId,
				})
			: null;
		if (right?.kind !== "decider") {
			source = assignment;
			break;
		}
	}
	if (!source)
		throw new PersonalDetailsRefusal("request_not_open", "The request is no longer open");
	await runtime.transitionEngine.executeInTransactionWithDisposition(context, {
		organizationId,
		workflowId: snapshot.id,
		expectedVersion: snapshot.version,
		idempotencyKey: `personal-details-change-decider:${source.id}:${actor.id}`,
		principal: { kind: "system", systemId: APPROVAL_OWNER_REROUTE_SYSTEM_ID },
		command: {
			type: "reassign",
			stageId,
			fromEmployeeId: source.approverEmployeeId,
			toEmployeeId: actor.id,
		},
	});
	const moved = await load();
	const taken = pendingOf(moved).pending.find(
		(assignment) => assignment.approverEmployeeId === actor.id,
	);
	if (!taken) throw new Error("A re-routed personal details assignment was not found");
	return { snapshot: moved, assignment: { id: taken.id, stageId } };
}

/**
 * Someone who may decide now approves the request as asked, or rejects it with
 * a reason for the employee, whether or not they were assigned it at submission
 * (`assignmentOfDecider`); an assignee who no longer decides cannot. Deciders
 * cannot amend it. The first decision settles it: anyone else's assignment ends
 * with it.
 */
export async function decidePersonalDetailsRequest(
	input: {
		organizationId: string;
		actorUserId: string;
		requestId: string;
		decision: "approve" | "reject";
		reason?: string | null;
	},
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<{ status: "approved" | "rejected" }> {
	const reason = parseReason(input.reason);
	if (input.decision === "reject" && reason === null) {
		throw new PersonalDetailsRefusal("reason_required", "Rejecting a request needs a reason");
	}
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const scope = await openRequestScope(database, input);
	const runtime = runtimeOf(database, clock);
	const result = await inPersonalDetailsWrite(
		scope,
		(body) => runtime.repository.withTransaction(body),
		txOf,
		async (context) => {
			const tx = txOf(context);
			const request = await lockedOpenRequest(tx, input);
			const right = await resolvePersonalDetailsRight(tx, {
				organizationId: input.organizationId,
				actorUserId: input.actorUserId,
				employeeId: request.employeeId,
			});
			if (right.kind === "none") throw new PersonalDetailsRefusal("not_found", "Request not found");
			if (right.kind === "own") {
				throw new PersonalDetailsRefusal(
					"own_details",
					"No one decides a request for their own personal details",
				);
			}
			refuseUnlessOpen(request);
			const { assignment, snapshot } = await assignmentOfDecider(context, runtime, {
				organizationId: input.organizationId,
				actorUserId: input.actorUserId,
				request,
			});
			const command: Extract<ApprovalWorkflowCommand, { type: "approve" | "reject" }> =
				input.decision === "approve"
					? { type: "approve", stageId: assignment.stageId, assignmentId: assignment.id }
					: {
							type: "reject",
							stageId: assignment.stageId,
							assignmentId: assignment.id,
							reason: reason ?? "",
						};
			const execution = await runtime.transitionEngine.executeInTransactionWithDisposition(
				context,
				{
					organizationId: input.organizationId,
					workflowId: snapshot.id,
					expectedVersion: snapshot.version,
					idempotencyKey: `personal-details-change-decision:${assignment.id}:${input.decision}`,
					principal: { kind: "employee", userId: input.actorUserId },
					command,
				},
			);
			const email = pendingEmailOf(execution.finalization?.workOutcome);
			return {
				requestId: request.id,
				workflowId: snapshot.id,
				status: input.decision === "approve" ? ("approved" as const) : ("rejected" as const),
				email,
			};
		},
	);
	await afterCommit(database, clock, {
		organizationId: input.organizationId,
		requestId: result.requestId,
		workflowId: result.workflowId,
		email: result.email,
	});
	return { status: result.status };
}

/** The work outcome an approved request's finalization reports: the notice's pending email. */
export function changedEmailOutcome(email: PendingChangedEmail | null): JsonObject {
	return email ? { changedEmail: { organizationId: email.organizationId, id: email.id } } : {};
}

export {
	PERSONAL_DETAILS_CHANGE_SOURCE_TYPE,
	PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
	type PersonalDetailsRequestDependencies,
} from "./change-request-runtime";
export {
	listOwnPersonalDetailsRequests,
	loadPersonalDetailsRequestCards,
} from "./change-request-reads";
export { releaseLeavingPersonalDetailsDecider } from "./decider-leaving";
