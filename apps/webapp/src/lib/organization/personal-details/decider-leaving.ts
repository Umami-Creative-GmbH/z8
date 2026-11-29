import "server-only";

import { and, eq } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { approvalWorkflow, employee } from "@/db/schema";
import type {
	ApprovalReleaseInput,
	ApprovalReleaseOutcome,
} from "@/lib/approvals/workflow/owner-routed-kinds";
import { APPROVAL_OWNER_REROUTE_SYSTEM_ID } from "@/lib/approvals/workflow/ports";
import { systemClock } from "@/lib/datetime/temporal-core";
import { listPersonalDetailsDeciders, resolvePersonalDetailsRight } from "./access";
import {
	afterCommit,
	openRequestScope,
	PERSONAL_DETAILS_CHANGE_SOURCE_TYPE,
	PERSONAL_DETAILS_CHANGE_WORKFLOW_TYPE,
	type PersonalDetailsRequestDependencies,
	runtimeOf,
	txOf,
} from "./change-request-runtime";
import { loadChangeRequest } from "./change-request-store";
import { PersonalDetailsRefusal } from "./types";
import { inPersonalDetailsWrite } from "./write-transaction";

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
