import { describe, expect, it } from "vitest";
import {
	APPROVAL_OWNER_REROUTE_SYSTEM_ID,
	type ApprovalWorkflowPrincipal,
	EMPLOYEE_OFFBOARDING_SYSTEM_ID,
} from "../workflow/ports";
import { createPersonalDetailsChangeApprovalAdapter } from "./personal-details-change.adapter";
import type { ApprovalDomainReassignment } from "./types";

const ORGANIZATION = "org-1";
const REQUESTER = "00000000-0000-4000-8000-000000000001";
const LEAVER = "00000000-0000-4000-8000-000000000002";
const DECIDER = "00000000-0000-4000-8000-000000000003";
const REQUEST = "00000000-0000-4000-8000-000000000004";
const WORKFLOW = "00000000-0000-4000-8000-000000000005";
const STAGE = "00000000-0000-4000-8000-000000000006";

/** A personal details change request open for decision, as the engine hands it to the adapter. */
function gateInput(principal: ApprovalWorkflowPrincipal, command: ApprovalDomainReassignment) {
	return {
		organizationId: ORGANIZATION,
		workflow: {
			id: WORKFLOW,
			organizationId: ORGANIZATION,
			workflowType: "personal_details_change",
			sourceType: "personal_details_change_request",
			sourceId: REQUEST,
			requesterEmployeeId: REQUESTER,
			status: "pending",
		},
		source: {
			id: REQUEST,
			organizationId: ORGANIZATION,
			employeeId: REQUESTER,
			approvalWorkflowId: WORKFLOW,
			status: "open",
		},
		command,
		principal,
	} as unknown as Parameters<
		NonNullable<
			ReturnType<typeof createPersonalDetailsChangeApprovalAdapter>["preflightReassignment"]
		>
	>[0];
}

const move = (toEmployeeId: string, kind: "reassign" | "escalate" = "reassign") => ({
	kind,
	stageId: STAGE,
	fromEmployeeId: LEAVER,
	toEmployeeId,
});

describe("personal details change adapter: moving an assignment", () => {
	const adapter = createPersonalDetailsChangeApprovalAdapter();
	const gate = (input: ReturnType<typeof gateInput>) => adapter.preflightReassignment?.(input);
	const reroute = { kind: "system", systemId: APPROVAL_OWNER_REROUTE_SYSTEM_ID } as const;

	it("lets only the module's re-route move a leaver's assignment to another decider", async () => {
		await expect(gate(gateInput(reroute, move(DECIDER)))).resolves.toBeUndefined();
	});

	it("refuses a departure handover, an escalation and a move by an employee", async () => {
		const handover = {
			kind: "system",
			systemId: EMPLOYEE_OFFBOARDING_SYSTEM_ID,
			departureId: WORKFLOW,
			employmentPeriodId: WORKFLOW,
			assignmentId: WORKFLOW,
			handoverTaskId: WORKFLOW,
			claimToken: WORKFLOW,
		} as const;
		await expect(gate(gateInput(handover, move(DECIDER)))).rejects.toThrow("never handed over");
		await expect(gate(gateInput(reroute, move(DECIDER, "escalate")))).rejects.toThrow();
		await expect(
			gate(gateInput({ kind: "employee", userId: "admin" }, move(DECIDER))),
		).rejects.toThrow();
	});

	it("never moves the request to its requester", async () => {
		await expect(gate(gateInput(reroute, move(REQUESTER)))).rejects.toThrow();
	});
});
