import type {
	PersonalDetailsChangeApprovalSource,
	settlePersonalDetailsChangeRequest,
} from "@/lib/organization/personal-details/change-requests";
import { APPROVAL_OWNER_REROUTE_SYSTEM_ID } from "../workflow/ports";
import type { ApprovalDomainAdapter, ApprovalDomainAdapterContext } from "./types";

export type { PersonalDetailsChangeApprovalSource };

/*
 * The approval kind `personal_details_change` (#2072): a thin adapter over the
 * personal details module, which owns the request, who may decide it and what
 * an approval applies. It loads the request and hands every terminal
 * transition to the module's settlement, in the deciding transaction.
 */

type Transaction = Parameters<typeof settlePersonalDetailsChangeRequest>[0];

async function personalDetailsRequests() {
	return import("@/lib/organization/personal-details/change-requests");
}

function validate(input: ApprovalDomainAdapterContext<PersonalDetailsChangeApprovalSource>) {
	if (
		input.workflow.workflowType !== "personal_details_change" ||
		input.workflow.sourceType !== "personal_details_change_request" ||
		input.organizationId !== input.source.organizationId ||
		input.workflow.sourceId !== input.source.id ||
		input.workflow.id !== input.source.approvalWorkflowId ||
		input.workflow.requesterEmployeeId !== input.source.employeeId
	)
		throw new Error("Personal details change approval scope mismatch");
}

export function createPersonalDetailsChangeApprovalAdapter(): ApprovalDomainAdapter<PersonalDetailsChangeApprovalSource> {
	return {
		workflowType: "personal_details_change",
		sourceType: "personal_details_change_request",
		async loadSource(input) {
			const source = await (
				await personalDetailsRequests()
			).loadPersonalDetailsChangeApprovalSource(input.dbService.db as unknown as Transaction, {
				organizationId: input.organizationId,
				id: input.sourceIdentity.sourceId,
			});
			if (!source) throw new Error("Personal details change request not found");
			validate({ ...input, source });
			return source;
		},
		async getTrustedCapabilities(input) {
			validate(input);
			return { canCancelAfterApproval: false };
		},
		async produceRoutingContext(input) {
			validate(input);
			return input.workflow.contextSnapshot;
		},
		async preflightCommand(input) {
			validate(input);
			if (
				input.source.status !== "open" ||
				input.workflow.status !== "pending" ||
				input.command.kind === "submit"
			)
				throw new Error("Personal details change request is not open");
		},
		async preflightReassignment(input) {
			// The kind fixes its reviewers: no departure handover, escalation or
			// manager moves an assignment. Only the module re-routes the assignment of
			// a reviewer who left (`releaseLeavingPersonalDetailsDecider`), and never
			// to the requester.
			validate(input);
			if (
				input.principal.kind !== "system" ||
				input.principal.systemId !== APPROVAL_OWNER_REROUTE_SYSTEM_ID ||
				input.command.kind !== "reassign" ||
				input.command.toEmployeeId === input.source.employeeId ||
				input.source.status !== "open" ||
				input.workflow.status !== "pending"
			)
				throw new Error("Personal details change requests are never handed over");
		},
		async preflightTerminal(input) {
			validate(input);
			if (input.source.status !== "open" || input.transition.from !== "pending")
				throw new Error("Personal details change transition is invalid");
			if (
				input.transition.kind === "approve" &&
				(input.actor.kind !== "employee" || input.actor.employeeId === input.source.employeeId)
			)
				throw new Error("Another employee must approve personal details changes");
		},
		async finalizeTerminal(input) {
			await this.preflightTerminal(input);
			const requests = await personalDetailsRequests();
			const status =
				input.transition.kind === "approve"
					? "approved"
					: input.transition.kind === "reject"
						? "rejected"
						: input.transition.kind === "cancel_pending" &&
							  input.actor.kind === "employee" &&
							  input.actor.employeeId === input.source.employeeId
							? "withdrawn"
							: "cancelled";
			const { email } = await requests.settlePersonalDetailsChangeRequest(
				input.dbService.db as unknown as Transaction,
				{
					request: input.source,
					status,
					actorUserId: input.actor.kind === "employee" ? input.actor.userId : null,
					decisionReason: input.transition.reason,
					at: input.finalizedAt,
				},
			);
			return {
				organizationId: input.organizationId,
				workflowId: input.workflow.id,
				sourceIdentity: input.sourceIdentity,
				transitionKind: input.transition.kind,
				terminalStatus: input.transition.to,
				sourceSnapshot: { id: input.source.id, status },
				eventPayload: { part: input.source.part, status },
				compatibilityPayload: {},
				finalizedAt: input.finalizedAt,
				workOutcome: requests.changedEmailOutcome(email),
			};
		},
		async projectDisplay(input) {
			validate(input);
			return {
				displayPayload: input.workflow.displaySnapshot,
				searchText: "personal details",
			};
		},
	};
}
