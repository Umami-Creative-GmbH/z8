import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { approvalWorkflow, employee } from "@/db/schema";
import { createCanonicalSourceApprovalRuntime } from "@/lib/approvals/server/period-submission-runtime";
import { startApprovalWorkflow } from "@/lib/approvals/workflow/start-workflow";
import type {
	ApprovalReleaseInput,
	ApprovalReleaseOutcome,
} from "@/lib/approvals/workflow/owner-routed-kinds";
import { kickApprovalDelivery } from "@/lib/approvals/delivery/kick";
import {
	APPROVAL_OWNER_REROUTE_SYSTEM_ID,
	type JsonObject,
	PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON,
	PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID,
} from "@/lib/approvals/workflow/ports";
import type { ApprovalWorkflowCommand } from "@/lib/approvals/workflow/state-machine";
import { AuditAction } from "@/lib/audit-logger";
import type { AuditTrail } from "@/lib/audit-trail";
import {
	type Clock,
	type Instant,
	instantFromDate,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isUuid } from "@/lib/validations/uuid";
import {
	listPersonalDetailsDeciders,
	type PersonalDetailsDecider,
	resolvePersonalDetailsRight,
} from "./access";
import { loadBankAccountHistory, writeBankAccountEntry } from "./bank-account-store";
import {
	deliverPersonalDetailsChangedEmail,
	type PendingChangedEmail,
	recordPersonalDetailsChangedNotice,
} from "./changed-notice";
import {
	type ChangeRequestValues,
	hasOpenChangeRequest,
	insertChangeRequest,
	linkChangeRequestWorkflow,
	countLinkedChangeRequests,
	loadChangeRequest,
	loadEmployeeChangeRequests,
	openChangeRequestsOfEmployee,
	type StoredChangeRequest,
	settleChangeRequest,
} from "./change-request-store";
import { publishPersonalDetailsRequest } from "./change-request-notifications";
import {
	type HealthInsuranceValue,
	parseHealthInsurance,
	type StatutoryInsurerList,
} from "./health-insurance";
import {
	holdsHealthInsurance,
	loadHealthInsuranceHistory,
	refuseUnlessHoldsHealthInsurance,
	writeHealthInsuranceEntry,
} from "./health-insurance-store";
import {
	type BankAccountView,
	type OwnPersonalDetailsRequest,
	PERSONAL_DETAILS_PARTS,
	type PersonalDetailsPart,
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
	type PersonalDetailsRequestCard,
	PersonalDetailsRefusal,
	type PersonalDetailsRefusalDetails,
	type PersonalDetailsRequestInput,
	type PersonalDetailsRequestStatus,
} from "./types";
import {
	type BankAccountValue,
	ibanLastFour,
	parseBankAccount,
	parseValidFrom,
} from "./validation";
import {
	auditTrailOf,
	inPersonalDetailsWrite,
	inPersonalDetailsWriteWithin,
	lockPersonalDetailsPart,
} from "./write-transaction";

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

const logger = createLogger("PersonalDetailsRequests");

export const PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE = "personal_details_change" as const;
export const PERSONAL_DETAILS_CHANGE_SOURCE_TYPE = "personal_details_change_request" as const;
const STAGE_LABEL = "Personal details";
const OWN_REQUESTS_LIMIT = 50;

type Database = typeof applicationDatabase;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Runtime = ReturnType<typeof createCanonicalSourceApprovalRuntime>;
type RuntimeContext = Parameters<Parameters<Runtime["repository"]["withTransaction"]>[0]>[0];

export type PersonalDetailsRequestDependencies = {
	database?: Database;
	clock?: Clock;
	/** The statutory insurer list a health insurance request picks from; the bundled one by default. */
	statutoryInsurers?: StatutoryInsurerList;
};

function runtimeOf(database: Database, clock: Clock): Runtime {
	return createCanonicalSourceApprovalRuntime(database, {
		clock,
		workflowType: PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
	});
}

function txOf(context: RuntimeContext): Transaction {
	return context.dbService.db as unknown as Transaction;
}

/** The request as the approval workflow carries it; never a value in its snapshots. */
export type PersonalDetailsChangeApprovalSource = StoredChangeRequest;

function parseReason(reason: string | null | undefined): string | null {
	const trimmed = reason?.trim() ?? "";
	if (trimmed.length > PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH) {
		throw new PersonalDetailsRefusal("invalid_input", "The reason is too long", {
			fields: { reason: "reason_too_long" },
		});
	}
	return trimmed.length > 0 ? trimmed : null;
}

/** The actor's own employee record in the organization; refused unless they see their own details. */
async function ownEmployee(
	client: Pick<Transaction, "select" | "execute">,
	input: { organizationId: string; actorUserId: string },
): Promise<{ id: string; userId: string }> {
	const [record] = await client
		.select({ id: employee.id, userId: employee.userId })
		.from(employee)
		.where(
			and(
				eq(employee.organizationId, input.organizationId),
				eq(employee.userId, input.actorUserId),
			),
		)
		.limit(1);
	const right = record
		? await resolvePersonalDetailsRight(client, { ...input, employeeId: record.id })
		: null;
	if (!record || right?.kind !== "own") {
		throw new PersonalDetailsRefusal("not_found", "Employee not found");
	}
	return record;
}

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

/** The open request, loaded to learn its part before the part's write lock is taken. */
async function openRequestScope(
	database: Database,
	input: { organizationId: string; requestId: string },
) {
	if (!isUuid(input.requestId)) throw new PersonalDetailsRefusal("not_found", "Request not found");
	const request = await loadChangeRequest(database, {
		organizationId: input.organizationId,
		id: input.requestId,
	});
	if (!request) throw new PersonalDetailsRefusal("not_found", "Request not found");
	return {
		organizationId: request.organizationId,
		employeeId: request.employeeId,
		part: request.part,
	};
}

/** Loads the request again under the lock and refuses unless it is still open. */
async function lockedOpenRequest(
	tx: Transaction,
	input: { organizationId: string; requestId: string },
) {
	const request = await loadChangeRequest(tx, {
		organizationId: input.organizationId,
		id: input.requestId,
		lock: true,
	});
	if (!request?.approvalWorkflowId)
		throw new PersonalDetailsRefusal("not_found", "Request not found");
	return request as StoredChangeRequest & { approvalWorkflowId: string };
}

function refuseUnlessOpen(request: StoredChangeRequest) {
	if (request.status !== "open") {
		throw new PersonalDetailsRefusal("request_not_open", "The request is no longer open");
	}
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

/** One of an employee's personal details change requests, by its part; never a value. */
export type PersonalDetailsRequestReference = { requestId: string; part: PersonalDetailsPart };

/**
 * The employee's open personal details change requests, at most one per part:
 * what Employment ending would cancel now (#2075).
 */
export function openPersonalDetailsRequestsOfEmployee(
	reader: Pick<Transaction, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<PersonalDetailsRequestReference[]> {
	return openChangeRequestsOfEmployee(reader, scope);
}

/** Who and what an Employment ending cancellation is audited under, by its transaction. */
const employmentEndingCancellations = new WeakMap<
	object,
	{ actorUserId: string; auditMetadata: Readonly<Record<string, unknown>> }
>();

/**
 * Employment ending (#2075): the employee's open personal details change
 * requests of every part are cancelled, inside the cause's transaction (`tx`),
 * which holds the organization and employee rows. Each part is cancelled under
 * its write lock, through its approval workflow (the narrow capability
 * `PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID`), so it leaves the deciders'
 * inboxes; the request settles as `cancelled` and is audited without values
 * under the ending's actor, with `auditMetadata` naming the cause. The open
 * requests are read again under the lock, so a request submitted while the
 * ending ran is either cancelled too or, waiting for the lock, refused once the
 * employee has left. Personal details stay as they are; nobody is notified.
 * A second run finds nothing open and cancels nothing.
 */
export async function cancelPersonalDetailsRequestsAtEmploymentEnd(
	tx: Transaction,
	input: {
		organizationId: string;
		employeeId: string;
		actorUserId: string;
		auditMetadata: Readonly<Record<string, unknown>>;
		audit: AuditTrail;
		now: Instant;
	},
): Promise<{ cancelled: PersonalDetailsRequestReference[]; workflowIds: string[] }> {
	// The approval runtime's database type is the root client; the transaction serves it.
	const runtime = runtimeOf(tx as unknown as Database, { nowInstant: () => input.now });
	const cancelled: PersonalDetailsRequestReference[] = [];
	const workflowIds: string[] = [];
	// One part after another: the transaction is one connection.
	for (const part of PERSONAL_DETAILS_PARTS) {
		const scope = { organizationId: input.organizationId, employeeId: input.employeeId, part };
		const ended = await inPersonalDetailsWriteWithin(
			input.audit,
			scope,
			(body) => runtime.repository.withTransaction(body),
			txOf,
			async (context) => {
				const client = txOf(context);
				const [open] = await openChangeRequestsOfEmployee(client, scope);
				if (!open) return null;
				const request = await lockedOpenRequest(client, {
					organizationId: input.organizationId,
					requestId: open.requestId,
				});
				refuseUnlessOpen(request);
				const snapshot = await context.repository.loadSnapshot({
					organizationId: input.organizationId,
					workflowId: request.approvalWorkflowId,
				});
				employmentEndingCancellations.set(client, {
					actorUserId: input.actorUserId,
					auditMetadata: input.auditMetadata,
				});
				await runtime.transitionEngine.executeInTransactionWithDisposition(context, {
					organizationId: input.organizationId,
					workflowId: snapshot.id,
					expectedVersion: snapshot.version,
					idempotencyKey: `personal-details-change-employment-ending:${request.id}`,
					principal: { kind: "system", systemId: PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID },
					command: { type: "cancel", reason: PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON },
				});
				return { request: { requestId: request.id, part }, workflowId: snapshot.id };
			},
		);
		if (ended) {
			cancelled.push(ended.request);
			workflowIds.push(ended.workflowId);
		}
	}
	return { cancelled, workflowIds };
}

/**
 * After the commit of an Employment ending that cancelled requests: the fast
 * path of the approval delivery for their workflows (the scheduled pass
 * recovers it). Nobody is notified of the cancellation.
 */
export function afterPersonalDetailsRequestsCancelled(input: {
	organizationId: string;
	workflowIds: readonly string[];
}): void {
	for (const workflowId of input.workflowIds) {
		kickApprovalDelivery({ organizationId: input.organizationId, workflowId });
	}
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

/**
 * Releases a decider who left (a departure or deactivation took effect) from
 * one pending assignment of a request (#2072). The kind fixes its own route, so
 * the assignment is never handed over to the departure's replacement: it moves
 * to someone the decider rule names now (`listPersonalDetailsDeciders`, never
 * the requester) who does not decide it yet. With no one new, it stays while
 * others still decide the request; when none is left, `no_reviewer` asks an
 * admin to make someone a decider (the offboarding review). A person who may
 * decide again (rehired) keeps it. Serialized with deciding and withdrawing by
 * the part's write lock; the engine's re-route capability is the only grant.
 */
export async function releaseLeavingPersonalDetailsDecider(
	input: ApprovalReleaseInput,
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<ApprovalReleaseOutcome> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const [workflow] = await database
		.select({ requestId: approvalWorkflow.sourceId })
		.from(approvalWorkflow)
		.where(
			and(
				eq(approvalWorkflow.organizationId, input.organizationId),
				eq(approvalWorkflow.id, input.workflowId),
				eq(approvalWorkflow.workflowType, PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE),
				eq(approvalWorkflow.sourceType, PERSONAL_DETAILS_CHANGE_SOURCE_TYPE),
			),
		)
		.limit(1);
	if (!workflow) return "source_resolved";
	const request = { organizationId: input.organizationId, requestId: workflow.requestId };
	let scope: Awaited<ReturnType<typeof openRequestScope>>;
	try {
		scope = await openRequestScope(database, request);
	} catch (error) {
		if (error instanceof PersonalDetailsRefusal) return "source_resolved";
		throw error;
	}
	const runtime = runtimeOf(database, clock);
	const result = await inPersonalDetailsWrite(
		scope,
		(body) => runtime.repository.withTransaction(body),
		txOf,
		async (context): Promise<{ outcome: ApprovalReleaseOutcome; requestId: string }> => {
			const tx = txOf(context);
			const locked = await loadChangeRequest(tx, {
				organizationId: input.organizationId,
				id: request.requestId,
				lock: true,
			});
			const unchanged = { outcome: "source_resolved" as const, requestId: request.requestId };
			if (locked?.status !== "open" || locked.approvalWorkflowId !== input.workflowId) {
				return unchanged;
			}
			const snapshot = await context.repository.loadSnapshot({
				organizationId: input.organizationId,
				workflowId: input.workflowId,
			});
			const stage = snapshot.stages.find(
				(candidate) => candidate.id === input.stageId && candidate.status === "pending",
			);
			const pending = stage?.assignments.filter((assignment) => assignment.status === "pending");
			const leaving = pending?.find((assignment) => assignment.id === input.assignmentId);
			if (snapshot.status !== "pending" || !stage || !pending || !leaving) return unchanged;

			const [leaver] = await tx
				.select({ userId: employee.userId })
				.from(employee)
				.where(
					and(
						eq(employee.organizationId, input.organizationId),
						eq(employee.id, leaving.approverEmployeeId),
					),
				)
				.limit(1);
			const leaverRight = leaver
				? await resolvePersonalDetailsRight(tx, {
						organizationId: input.organizationId,
						actorUserId: leaver.userId,
						employeeId: locked.employeeId,
					})
				: null;
			if (leaverRight?.kind === "decider") {
				return { outcome: "still_reviews", requestId: locked.id };
			}

			const assigned = new Set(pending.map((assignment) => assignment.approverEmployeeId));
			const deciders = await listPersonalDetailsDeciders(tx, {
				organizationId: input.organizationId,
				employeeId: locked.employeeId,
			});
			const target = deciders.find(
				(decider) =>
					decider.employeeId !== null &&
					decider.employeeId !== locked.employeeId &&
					!assigned.has(decider.employeeId),
			)?.employeeId;
			if (!target) {
				// Only an assignee who may still decide keeps the request reachable: earlier
				// leavers' assignments stay pending, and a demoted assignee no longer decides.
				const deciderEmployeeIds = new Set(
					deciders.flatMap((decider) =>
						decider.employeeId !== null && decider.employeeId !== locked.employeeId
							? [decider.employeeId]
							: [],
					),
				);
				const keptByOthers = pending.some(
					(assignment) =>
						assignment.id !== leaving.id && deciderEmployeeIds.has(assignment.approverEmployeeId),
				);
				return {
					outcome: keptByOthers ? "kept_by_others" : "no_reviewer",
					requestId: locked.id,
				};
			}
			await runtime.transitionEngine.executeInTransactionWithDisposition(context, {
				organizationId: input.organizationId,
				workflowId: input.workflowId,
				expectedVersion: snapshot.version,
				idempotencyKey: `personal-details-change-release:${leaving.id}:${target}`,
				principal: { kind: "system", systemId: APPROVAL_OWNER_REROUTE_SYSTEM_ID },
				command: {
					type: "reassign",
					stageId: stage.id,
					fromEmployeeId: leaving.approverEmployeeId,
					toEmployeeId: target,
				},
			});
			return { outcome: "rerouted", requestId: locked.id };
		},
	);
	if (result.outcome === "rerouted") {
		// The new decider hears of the request as every decider did at submission.
		await afterCommit(database, clock, {
			organizationId: input.organizationId,
			requestId: result.requestId,
			workflowId: input.workflowId,
			email: null,
		});
	}
	return result.outcome;
}

/** The work outcome an approved request's finalization reports: the notice's pending email. */
export function changedEmailOutcome(email: PendingChangedEmail | null): JsonObject {
	return email ? { changedEmail: { organizationId: email.organizationId, id: email.id } } : {};
}

function pendingEmailOf(outcome: unknown): PendingChangedEmail | null {
	if (typeof outcome !== "object" || outcome === null) return null;
	const email = (outcome as { changedEmail?: unknown }).changedEmail;
	if (typeof email !== "object" || email === null) return null;
	const { organizationId, id } = email as Record<string, unknown>;
	return typeof organizationId === "string" && typeof id === "string"
		? { organizationId, id }
		: null;
}

/** Emails the notice of an applied request and tells deciders or the employee; never fails the request. */
async function afterCommit(
	database: Database,
	clock: Clock,
	input: {
		organizationId: string;
		requestId: string;
		workflowId: string;
		email: PendingChangedEmail | null;
	},
) {
	if (input.email) {
		try {
			await deliverPersonalDetailsChangedEmail(database, input.email, clock);
		} catch (error) {
			logger.error(
				{ error, organizationId: input.organizationId, deliveryId: input.email.id },
				"Failed to attempt the personal details changed email",
			);
		}
	}
	await publishPersonalDetailsRequest(database, input);
}

function ownView(value: BankAccountValue): BankAccountView {
	return { ...value, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The employee's own requests, latest first, with the asked values in full;
 * health insurance values hidden while they are an External Contractor.
 */
export async function listOwnPersonalDetailsRequests(
	input: { organizationId: string; actorUserId: string },
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<OwnPersonalDetailsRequest[]> {
	const database = dependencies.database ?? applicationDatabase;
	const requester = await ownEmployee(database, input);
	const requests = await loadEmployeeChangeRequests(database, {
		organizationId: input.organizationId,
		employeeId: requester.id,
		limit: OWN_REQUESTS_LIMIT,
	});
	const holdsInsurance =
		requests.some((request) => request.part === "health_insurance") &&
		(await holdsHealthInsurance(database, {
			organizationId: input.organizationId,
			employeeId: requester.id,
		}));
	return requests.map((request) => {
		const fields = {
			id: request.id,
			status: request.status,
			validFrom: request.validFrom,
			reason: request.reason,
			decisionReason: request.decisionReason,
			selfApproved: request.selfApproved,
			submittedAt: instantFromDate(request.createdAt).toString(),
			decidedAt: request.decidedAt ? instantFromDate(request.decidedAt).toString() : null,
		};
		return request.part === "health_insurance"
			? { ...fields, part: request.part, proposed: holdsInsurance ? request.proposed : null }
			: { ...fields, part: request.part, proposed: ownView(request.proposed) };
	});
}

function maskedView(value: BankAccountValue): BankAccountView {
	return { ...value, iban: null, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The open requests among `requestIds` the viewer may decide, as the approval
 * inbox shows them: the part's value in force today in the organization's
 * timezone next to the asked one, both IBANs masked; health insurance in full,
 * but neither value while the employee is an External Contractor (whose request
 * can then only be rejected). A request the viewer may
 * not decide now (their payroll access no longer covers the employee) is left
 * out, even while an assignment of theirs is still pending. A null viewer is the
 * inbox's decision discovery, which finds an assignment's target and shows its
 * card to no one: the decision checks the actor's right itself.
 */
export async function loadPersonalDetailsRequestCards(
	input: { organizationId: string; viewerUserId: string | null; requestIds: readonly string[] },
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<PersonalDetailsRequestCard[]> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const ids = [...new Set(input.requestIds)].filter(isUuid);
	if (ids.length === 0) return [];
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	const today = plainDateAt(clock.nowInstant(), timezone).toString();
	const cards: PersonalDetailsRequestCard[] = [];
	for (const id of ids) {
		const request = await loadChangeRequest(database, { organizationId: input.organizationId, id });
		if (request?.status !== "open") continue;
		if (input.viewerUserId !== null) {
			const right = await resolvePersonalDetailsRight(database, {
				organizationId: input.organizationId,
				actorUserId: input.viewerUserId,
				employeeId: request.employeeId,
			});
			if (right.kind !== "decider") continue;
		}
		const scope = { organizationId: input.organizationId, employeeId: request.employeeId };
		const inForce = <Value>(history: { validFrom: string; value: Value | null }[]) =>
			history.find((entry) => entry.validFrom <= today)?.value ?? null;
		const fields = {
			id: request.id,
			employeeId: request.employeeId,
			validFrom: request.validFrom,
			reason: request.reason,
		};
		if (request.part === "health_insurance") {
			cards.push(
				(await holdsHealthInsurance(database, scope))
					? {
							...fields,
							part: request.part,
							externalContractor: false,
							current: inForce(await loadHealthInsuranceHistory(database, scope)),
							proposed: request.proposed,
						}
					: {
							...fields,
							part: request.part,
							externalContractor: true,
							current: null,
							proposed: null,
						},
			);
			continue;
		}
		const current = inForce(await loadBankAccountHistory(database, scope));
		cards.push({
			...fields,
			part: request.part,
			current: current ? maskedView(current) : null,
			proposed: maskedView(request.proposed),
		});
	}
	return cards;
}
