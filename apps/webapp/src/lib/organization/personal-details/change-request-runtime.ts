import "server-only";

import { and, eq } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { employee } from "@/db/schema";
import { createCanonicalSourceApprovalRuntime } from "@/lib/approvals/server/period-submission-runtime";
import type { Clock } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { isUuid } from "@/lib/validations/uuid";
import { resolvePersonalDetailsRight } from "./access";
import { deliverPersonalDetailsChangedEmail, type PendingChangedEmail } from "./changed-notice";
import { loadChangeRequest, type StoredChangeRequest } from "./change-request-store";
import { publishPersonalDetailsRequest } from "./change-request-notifications";
import type { StatutoryInsurerList } from "./health-insurance";
import { PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH, PersonalDetailsRefusal } from "./types";

/*
 * What every personal details change request operation shares (#2072, spec
 * #2068): the approval kind's runtime over the module's database, the
 * requester and open-request lookups and their refusals, and what follows a
 * commit. Internal to the module: callers use `change-requests.ts`.
 */

const logger = createLogger("PersonalDetailsRequests");

export const PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE = "personal_details_change" as const;
export const PERSONAL_DETAILS_CHANGE_SOURCE_TYPE = "personal_details_change_request" as const;

export type Database = typeof applicationDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Runtime = ReturnType<typeof createCanonicalSourceApprovalRuntime>;
export type RuntimeContext = Parameters<Parameters<Runtime["repository"]["withTransaction"]>[0]>[0];

export type PersonalDetailsRequestDependencies = {
	database?: Database;
	clock?: Clock;
	/** The statutory insurer list a health insurance request picks from; the bundled one by default. */
	statutoryInsurers?: StatutoryInsurerList;
};

export function runtimeOf(database: Database, clock: Clock): Runtime {
	return createCanonicalSourceApprovalRuntime(database, {
		clock,
		workflowType: PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
	});
}

export function txOf(context: RuntimeContext): Transaction {
	return context.dbService.db as unknown as Transaction;
}

export function parseReason(reason: string | null | undefined): string | null {
	const trimmed = reason?.trim() ?? "";
	if (trimmed.length > PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH) {
		throw new PersonalDetailsRefusal("invalid_input", "The reason is too long", {
			fields: { reason: "reason_too_long" },
		});
	}
	return trimmed.length > 0 ? trimmed : null;
}

/** The actor's own employee record in the organization; refused unless they see their own details. */
export async function ownEmployee(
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

/** The open request, loaded to learn its part before the part's write lock is taken. */
export async function openRequestScope(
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
export async function lockedOpenRequest(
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

export function refuseUnlessOpen(request: StoredChangeRequest) {
	if (request.status !== "open") {
		throw new PersonalDetailsRefusal("request_not_open", "The request is no longer open");
	}
}

/** Who and what an Employment ending cancellation is audited under, by its transaction. */
export const employmentEndingCancellations = new WeakMap<
	object,
	{ actorUserId: string; auditMetadata: Readonly<Record<string, unknown>> }
>();

export function pendingEmailOf(outcome: unknown): PendingChangedEmail | null {
	if (typeof outcome !== "object" || outcome === null) return null;
	const email = (outcome as { changedEmail?: unknown }).changedEmail;
	if (typeof email !== "object" || email === null) return null;
	const { organizationId, id } = email as Record<string, unknown>;
	return typeof organizationId === "string" && typeof id === "string"
		? { organizationId, id }
		: null;
}

/** Emails the notice of an applied request and tells deciders or the employee; never fails the request. */
export async function afterCommit(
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
