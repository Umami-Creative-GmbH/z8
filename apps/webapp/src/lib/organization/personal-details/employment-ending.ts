import "server-only";

import { kickApprovalDelivery } from "@/lib/approvals/delivery/kick";
import {
	PERSONAL_DETAILS_EMPLOYMENT_ENDED_REASON,
	PERSONAL_DETAILS_EMPLOYMENT_ENDING_SYSTEM_ID,
} from "@/lib/approvals/workflow/ports";
import type { AuditTrail } from "@/lib/audit-trail";
import type { Instant } from "@/lib/datetime/temporal-core";
import { employmentEndingAuditMetadata } from "@/lib/employee-lifecycle/employment-ending/cause";
import type { EmploymentEndingParticipant } from "@/lib/employee-lifecycle/employment-ending/types";
import { countedChecklistItems } from "@/lib/employee-lifecycle/reactivation-checklist";
import {
	type Database,
	employmentEndingCancellations,
	lockedOpenRequest,
	refuseUnlessOpen,
	runtimeOf,
	type Transaction,
	txOf,
} from "./change-request-runtime";
import { openChangeRequestsOfEmployee } from "./change-request-store";
import { PERSONAL_DETAILS_REQUEST_PARTS, type PersonalDetailsRequestPart } from "./types";
import { inPersonalDetailsWriteWithin } from "./write-transaction";

/** One of an employee's personal details change requests, by its part; never a value. */
export type PersonalDetailsRequestReference = {
	requestId: string;
	part: PersonalDetailsRequestPart;
};

/**
 * The employee's open personal details change requests: at most one per dated
 * part, any number of child requests (#2109). What Employment ending would
 * cancel now (#2075).
 */
export function openPersonalDetailsRequestsOfEmployee(
	reader: Pick<Transaction, "select">,
	scope: { organizationId: string; employeeId: string },
): Promise<PersonalDetailsRequestReference[]> {
	return openChangeRequestsOfEmployee(reader, scope);
}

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
	for (const part of PERSONAL_DETAILS_REQUEST_PARTS) {
		const scope = { organizationId: input.organizationId, employeeId: input.employeeId, part };
		const ended = await inPersonalDetailsWriteWithin(
			input.audit,
			scope,
			(body) => runtime.repository.withTransaction(body),
			txOf,
			async (context) => {
				const client = txOf(context);
				const results: { request: PersonalDetailsRequestReference; workflowId: string }[] = [];
				// Every open request of the part: one per dated part, any number of a child.
				for (const open of await openChangeRequestsOfEmployee(client, scope)) {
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
					results.push({ request: { requestId: request.id, part }, workflowId: snapshot.id });
				}
				return results;
			},
		);
		for (const { request, workflowId } of ended) {
			cancelled.push(request);
			workflowIds.push(workflowId);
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

export type PersonalDetailsRequestsEndingPlan = { requests: PersonalDetailsRequestReference[] };
export type PersonalDetailsRequestsEndingApplied = {
	cancelledRequests: PersonalDetailsRequestReference[];
};

/**
 * The employee's open personal details change requests (every part, children's
 * included) end with
 * the employment (#2075, spec #2068), for every cause, through their approval
 * workflows, so they leave the deciders' inboxes. The personal details
 * themselves stay as they are. Nobody is told: like cancelled document
 * requests and a deactivation's absence cancellations, it is silent; the
 * former employee no longer reaches Z8, and nothing about their personal
 * details changed, so the mandatory "personal details changed" notice does not
 * apply. Nothing reopens them; after a reactivation the checklist says so, and
 * the employee asks again.
 */
export const personalDetailsRequestsEndingParticipant: EmploymentEndingParticipant<
	PersonalDetailsRequestsEndingPlan,
	PersonalDetailsRequestsEndingApplied,
	"personalDetailsRequests"
> = {
	key: "personalDetailsRequests",
	async plan(reader, ctx) {
		return {
			requests: await openPersonalDetailsRequestsOfEmployee(reader as Transaction, ctx),
		};
	},
	async apply(tx, _plan, ctx) {
		const { cancelled, workflowIds } = await cancelPersonalDetailsRequestsAtEmploymentEnd(
			tx as Transaction,
			{
				organizationId: ctx.organizationId,
				employeeId: ctx.employeeId,
				actorUserId: ctx.actorUserId,
				auditMetadata: employmentEndingAuditMetadata(ctx),
				audit: ctx.audit,
				now: ctx.now,
			},
		);
		const applied = { cancelledRequests: cancelled };
		// A departure has no after-commit step: the scheduled delivery pass picks
		// the cancelled workflows up.
		if (ctx.cause.kind === "departure" || workflowIds.length === 0) return { applied };
		return {
			applied,
			afterCommit: [
				async () =>
					afterPersonalDetailsRequestsCancelled({
						organizationId: ctx.organizationId,
						workflowIds,
					}),
			],
		};
	},
	reactivationItems: (applied, subject) =>
		countedChecklistItems({
			group: "personalDetailsRequests",
			kind: "personal_details_requests",
			count: applied.cancelledRequests.length,
			href: `/settings/employees/${subject.employeeId}`,
		}),
};
