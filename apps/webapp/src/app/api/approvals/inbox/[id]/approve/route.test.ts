import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isDeputyDecisionEntityType } from "@/lib/approvals/deputy/deputy-decision";
import {
	createEmptyAbility,
	defineAbilityFor,
	type PrincipalContext,
} from "@/lib/authorization/ability";
import {
	AuthorizationError,
	ConflictError,
	NotFoundError,
	ValidationError,
} from "@/lib/effect/errors";

const mockState = vi.hoisted(() => ({
	headers: vi.fn(),
	getSession: vi.fn(),
	getAbility: vi.fn(),
	findEmployee: vi.fn(),
	findApprovalRequest: vi.fn(),
	isEligibleManagerForApprovalRequest: vi.fn(async () => false),
	approveApprovalInboxItem: vi.fn(),
	coversCurrentApprover: vi.fn(async () => false),
	findComplianceExceptionDecisionTarget: vi.fn(async (): Promise<unknown> => null),
	decideComplianceExceptionForActor: vi.fn(),
	decidesByCurrentRight: vi.fn((_request: unknown) => false),
	decidesAnyPersonalDetails: vi.fn(async () => false),
	logger: {
		info: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("@/lib/organization/personal-details/access", () => ({
	decidesAnyPersonalDetails: mockState.decidesAnyPersonalDetails,
}));

vi.mock("@/lib/approvals/inbox/compliance-exception-inbox", () => ({
	findComplianceExceptionDecisionTarget: mockState.findComplianceExceptionDecisionTarget,
	decideComplianceExceptionForActor: mockState.decideComplianceExceptionForActor,
}));

vi.mock("@/lib/approvals/deputy/deputy-decision-store", () => ({
	coversCurrentApprover: mockState.coversCurrentApprover,
}));

vi.mock("drizzle-orm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("drizzle-orm")>();
	return {
		...actual,
		and: vi.fn((...args: unknown[]) => ({ and: args })),
		eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
	};
});

vi.mock("next/headers", () => ({
	headers: mockState.headers,
}));

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: mockState.getSession,
		},
	},
}));

vi.mock("@/lib/auth-helpers", () => ({
	getAbility: mockState.getAbility,
}));

vi.mock("@/lib/approvals/policies/manager-eligibility-db", () => ({
	isEligibleManagerForApprovalRequest:
		mockState.isEligibleManagerForApprovalRequest,
}));

vi.mock("@/db", () => ({
	db: {
		query: {
			employee: {
				findFirst: mockState.findEmployee,
			},
			approvalRequest: {
				findFirst: mockState.findApprovalRequest,
			},
		},
	},
}));

vi.mock("@/db/schema", () => ({
	approvalRequest: {
		id: "approvalId",
	},
	employee: {
		userId: "userId",
		organizationId: "organizationId",
		isActive: "isActive",
	},
}));

vi.mock("@/lib/approvals/inbox/decision-service", () => ({
	approveApprovalInboxItem: mockState.approveApprovalInboxItem,
	decidesByCurrentRight: mockState.decidesByCurrentRight,
	loadApprovalInboxDecisionTarget: mockState.findApprovalRequest,
	canAttemptApprovalInboxDecisionTarget: ({
		status,
		workflowKind,
	}: Record<string, string>) =>
		status === "pending" ||
		workflowKind === "manual_time_submission" ||
		workflowKind === "policy_clock_out",
}));

vi.mock("@/lib/approvals/inbox/source-adapters", () => ({
	isSupportedInboxType: (type: string) =>
		[
			"absence_entry",
			"time_entry",
			"travel_expense_claim",
			"personal_details_change_request",
		].includes(type),
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => mockState.logger,
}));

const { POST } = await import("./route");

const pendingException = {
	entityType: "compliance_exception",
	targetType: "compliance_exception",
	status: "pending",
	workflowKind: null,
};

function createRequest(): NextRequest {
	return {
		headers: new Headers(),
	} as NextRequest;
}

function createManagerAbility() {
	return defineAbilityFor({
		userId: "user-1",
		isPlatformAdmin: false,
		activeOrganizationId: "org-1",
		orgMembership: {
			organizationId: "org-1",
			role: "member",
			status: "active",
		},
		employee: {
			id: "employee-1",
			organizationId: "org-1",
			role: "manager",
			teamId: null,
		},
		permissions: { orgWide: null, byTeamId: new Map() },
		managedEmployeeIds: [],
		customRoles: [],
	} satisfies PrincipalContext);
}

describe("POST /api/approvals/inbox/[id]/approve", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.decidesByCurrentRight.mockReturnValue(false);
		mockState.decidesAnyPersonalDetails.mockResolvedValue(false);
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(false);
		mockState.coversCurrentApprover.mockResolvedValue(false);
		mockState.headers.mockResolvedValue(new Headers());
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1" },
			session: { activeOrganizationId: "org-1" },
		});
		mockState.getAbility.mockResolvedValue({
			cannot: vi.fn(() => false),
		});
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "manager",
		});
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-1",
			organizationId: "org-1",
			status: "pending",
		});
		mockState.approveApprovalInboxItem.mockResolvedValue({
			id: "approval-1",
			type: "absence_entry",
			status: "approved",
		});
		mockState.findComplianceExceptionDecisionTarget.mockResolvedValue(null);
	});

	describe("compliance exceptions (#1977)", () => {
		function complianceManagerAbility() {
			return defineAbilityFor({
				userId: "user-1",
				isPlatformAdmin: false,
				activeOrganizationId: "org-1",
				orgMembership: { organizationId: "org-1", role: "admin", status: "active" },
				employee: { id: "employee-1", organizationId: "org-1", role: "employee", teamId: null },
				permissions: { orgWide: null, byTeamId: new Map() },
				managedEmployeeIds: [],
				customRoles: [],
			} satisfies PrincipalContext);
		}

		beforeEach(() => {
			mockState.getAbility.mockResolvedValue(complianceManagerAbility());
			mockState.findEmployee.mockResolvedValue({
				id: "employee-1",
				organizationId: "org-1",
				role: "employee",
			});
			mockState.findComplianceExceptionDecisionTarget.mockResolvedValue(pendingException);
		});

		it("approves through the compliance exception adapter, never an approval request", async () => {
			mockState.decideComplianceExceptionForActor.mockResolvedValue({
				id: "exception-1",
				type: "compliance_exception",
				status: "approved",
			});

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "exception-1" }),
			});

			expect(response.status).toBe(200);
			await expect(response.json()).resolves.toEqual({
				success: true,
				result: { id: "exception-1", type: "compliance_exception", status: "approved" },
			});
			expect(mockState.findComplianceExceptionDecisionTarget).toHaveBeenCalledWith({
				organizationId: "org-1",
				id: "exception-1",
			});
			expect(mockState.decideComplianceExceptionForActor).toHaveBeenCalledWith({
				organizationId: "org-1",
				exceptionId: "exception-1",
				actorEmployeeId: "employee-1",
				canManageCompliance: true,
				action: "approve",
			});
			expect(mockState.findApprovalRequest).not.toHaveBeenCalled();
			expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
		});

		it.each([
			[new AuthorizationError({ message: "You cannot decide your own compliance exception", resource: "compliance_exception", action: "approve" }), 403],
			[new NotFoundError({ message: "Approval not found", entityType: "compliance_exception" }), 404],
			[new ConflictError({ message: "Request is already expired", conflictType: "approval_decision" }), 409],
		])("maps the adapter's refusal %s to its status", async (error, status) => {
			mockState.decideComplianceExceptionForActor.mockRejectedValue(error);

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "exception-1" }),
			});

			expect(response.status).toBe(status);
			await expect(response.json()).resolves.toEqual({ error: error.message });
		});

		it("logs the approval with the approver and the exception", async () => {
			mockState.decideComplianceExceptionForActor.mockResolvedValue({
				id: "exception-1",
				type: "compliance_exception",
				status: "approved",
			});

			await POST(createRequest(), { params: Promise.resolve({ id: "exception-1" }) });

			expect(mockState.logger.info).toHaveBeenCalledWith(
				{
					approvalId: "exception-1",
					entityType: "compliance_exception",
					entityId: "exception-1",
					approverId: "employee-1",
				},
				"Compliance exception approved via unified inbox",
			);
		});

		it("logs a failed decision with its compliance exception target", async () => {
			const error = new Error("connection reset");
			mockState.decideComplianceExceptionForActor.mockRejectedValue(error);

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "exception-1" }),
			});

			expect(response.status).toBe(500);
			expect(mockState.logger.error).toHaveBeenCalledWith(
				{
					err: error,
					action: "approve",
					approvalId: "exception-1",
					decisionStage: "decision",
					entityType: "compliance_exception",
					targetType: "compliance_exception",
					requestStatus: "pending",
				},
				"Failed to approve",
			);
		});

		it("never lets a deputy covering for the exception's manager approve it", async () => {
			mockState.getAbility.mockResolvedValue(createManagerAbility());
			mockState.findEmployee.mockResolvedValue({
				id: "employee-1",
				organizationId: "org-1",
				role: "manager",
			});
			mockState.coversCurrentApprover.mockResolvedValue(true);
			mockState.decideComplianceExceptionForActor.mockRejectedValue(
				new NotFoundError({
					message: "Approval not found",
					entityType: "compliance_exception",
					entityId: "exception-1",
				}),
			);

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "exception-1" }),
			});

			expect(response.status).toBe(404);
			// The exception's own scope decides; a cover grants nothing here.
			expect(mockState.coversCurrentApprover).not.toHaveBeenCalled();
			expect(mockState.decideComplianceExceptionForActor).toHaveBeenCalledWith({
				organizationId: "org-1",
				exceptionId: "exception-1",
				actorEmployeeId: "employee-1",
				canManageCompliance: false,
				action: "approve",
			});
			expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
		});

		it("refuses an ordinary request to an employee who only manages Compliance", async () => {
			mockState.findComplianceExceptionDecisionTarget.mockResolvedValue(null);
			// A leftover assignment: managing Compliance never makes them an approver.
			mockState.findApprovalRequest.mockResolvedValue({
				id: "approval-1",
				targetType: "compatibility_request",
				entityId: "entity-1",
				entityType: "absence_entry",
				approverId: "employee-1",
				organizationId: "org-1",
				status: "pending",
			});

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "approval-1" }),
			});

			expect(response.status).toBe(403);
			expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
			expect(mockState.coversCurrentApprover).not.toHaveBeenCalled();
		});
	});

	describe("personal details deciders (#2072)", () => {
		const personalDetailsTarget = {
			id: "assignment-1",
			targetType: "canonical_assignment",
			entityId: "request-1",
			entityType: "personal_details_change_request",
			workflowKind: "personal_details_change",
			approverId: "employee-2",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "pending",
		};

		function employeeAbility() {
			return defineAbilityFor({
				userId: "user-1",
				isPlatformAdmin: false,
				activeOrganizationId: "org-1",
				orgMembership: { organizationId: "org-1", role: "member", status: "active" },
				employee: { id: "employee-1", organizationId: "org-1", role: "employee", teamId: null },
				permissions: { orgWide: null, byTeamId: new Map() },
				managedEmployeeIds: [],
				customRoles: [],
			} satisfies PrincipalContext);
		}

		beforeEach(() => {
			mockState.decidesByCurrentRight.mockImplementation(
				(request) =>
					(request as { workflowKind?: string }).workflowKind === "personal_details_change",
			);
			mockState.findApprovalRequest.mockResolvedValue(personalDetailsTarget);
		});

		it("lets a manager without the listed assignment attempt it, the kind judging their right", async () => {
			mockState.getAbility.mockResolvedValue(createManagerAbility());

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "assignment-1" }),
			});

			expect(response.status).toBe(200);
			expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
				approvalId: "assignment-1",
				actorEmployeeId: "employee-1",
				organizationId: "org-1",
				eligibleApprovalScopes: [],
			});
			expect(mockState.isEligibleManagerForApprovalRequest).not.toHaveBeenCalled();
			expect(mockState.coversCurrentApprover).not.toHaveBeenCalled();
		});

		it("lets an employee-role decider attempt it as that kind alone", async () => {
			mockState.getAbility.mockResolvedValue(employeeAbility());
			mockState.findEmployee.mockResolvedValue({
				id: "employee-1",
				userId: "user-1",
				organizationId: "org-1",
				role: "employee",
			});
			mockState.decidesAnyPersonalDetails.mockResolvedValue(true);

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "assignment-1" }),
			});

			expect(response.status).toBe(200);
			expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
				approvalId: "assignment-1",
				actorEmployeeId: "employee-1",
				organizationId: "org-1",
				eligibleApprovalScopes: [],
				currentRightKindsOnly: true,
			});
		});

		it("answers any other kind to an employee-role decider as unknown, even their own assignment", async () => {
			mockState.getAbility.mockResolvedValue(employeeAbility());
			mockState.findEmployee.mockResolvedValue({
				id: "employee-1",
				userId: "user-1",
				organizationId: "org-1",
				role: "employee",
			});
			mockState.decidesAnyPersonalDetails.mockResolvedValue(true);
			mockState.findApprovalRequest.mockResolvedValue({
				id: "approval-1",
				targetType: "compatibility_request",
				entityId: "entity-1",
				entityType: "absence_entry",
				approverId: "employee-1",
				organizationId: "org-1",
				status: "pending",
			});

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "approval-1" }),
			});

			expect(response.status).toBe(404);
			expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
		});

		it("refuses an employee who decides no one's personal details", async () => {
			mockState.getAbility.mockResolvedValue(employeeAbility());
			mockState.findEmployee.mockResolvedValue({
				id: "employee-1",
				userId: "user-1",
				organizationId: "org-1",
				role: "employee",
			});

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "assignment-1" }),
			});

			expect(response.status).toBe(403);
			expect(mockState.findApprovalRequest).not.toHaveBeenCalled();
		});
	});

	it("allows an eligible fallback team manager to approve a request assigned to another manager", async () => {
		mockState.getAbility.mockResolvedValue(createManagerAbility());
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(true);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			requestedBy: "requester-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.findApprovalRequest).toHaveBeenCalledWith({
			approvalId: "approval-1",
			organizationId: "org-1",
		});
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
			approvalId: "approval-1",
			actorEmployeeId: "employee-1",
			organizationId: "org-1",
			includeAllApprovers: undefined,
			eligibleApprovalScopes: [
				{
					requesterEmployeeId: "requester-1",
					eligibleApproverIds: ["employee-2", "employee-1"],
				},
			],
		});
	});

	it("lets the covering deputy of the absent approver approve (#1016)", async () => {
		mockState.getAbility.mockResolvedValue(createManagerAbility());
		mockState.coversCurrentApprover.mockResolvedValueOnce(true);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "entity-1",
			entityType: "time_entry",
			approverId: "absent-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.coversCurrentApprover).toHaveBeenCalledWith(
			expect.anything(),
			{
				organizationId: "org-1",
				entityType: "time_entry",
				approverEmployeeId: "absent-1",
				actorEmployeeId: "employee-1",
				at: expect.anything(),
			},
		);
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith(
			expect.objectContaining({ coveredApproverIds: ["absent-1"] }),
		);
	});

	it("never opens an expense claim to a covering deputy", async () => {
		mockState.getAbility.mockResolvedValue(createManagerAbility());
		// The store's contract: only deputy kinds are ever covered.
		mockState.coversCurrentApprover.mockImplementation(
			async (_db: unknown, input: { entityType: string }) =>
				isDeputyDecisionEntityType(input.entityType),
		);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "entity-1",
			entityType: "travel_expense_claim",
			approverId: "absent-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
		mockState.coversCurrentApprover.mockResolvedValue(false);
	});

	it("rejects an active manager when approved membership is absent from the ability", async () => {
		mockState.getAbility.mockResolvedValue(createEmptyAbility());

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(
			mockState.isEligibleManagerForApprovalRequest,
		).not.toHaveBeenCalled();
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 403 when an assigned approver lacks approve or manage permission", async () => {
		mockState.getAbility.mockResolvedValue({ cannot: vi.fn(() => true) });
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "employee",
		});
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 403 instead of unsupported type when an assigned approver lacks approval permission", async () => {
		mockState.getAbility.mockResolvedValue({ cannot: vi.fn(() => true) });
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "employee",
		});
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "shift_request",
			approverId: "employee-1",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 403 when an ordinary employee is reported as manager-eligible", async () => {
		mockState.getAbility.mockResolvedValue({ cannot: vi.fn(() => true) });
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "employee",
		});
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(true);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 404 when a requester manager tries to approve a request assigned to a non-manager policy approver", async () => {
		mockState.getAbility.mockResolvedValue({
			cannot: vi.fn((action) => action === "manage"),
		});
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(false);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "org-admin-1",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Approval not found",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("rejects requests when ability cannot be resolved before employee lookup or mutation", async () => {
		mockState.getAbility.mockResolvedValue(null);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.findEmployee).not.toHaveBeenCalled();
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("does not delegate when no active employee is found in the active organization", async () => {
		mockState.findEmployee.mockResolvedValue(null);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		expect(eq).toHaveBeenCalledWith("isActive", true);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("delegates approved decisions to the DB-backed inbox decision service", async () => {
		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
			approvalId: "approval-1",
			actorEmployeeId: "employee-1",
			organizationId: "org-1",
			includeAllApprovers: true,
			eligibleApprovalScopes: [],
		});
		await expect(response.json()).resolves.toEqual({
			success: true,
			result: { id: "approval-1", type: "absence_entry", status: "approved" },
		});
	});

	it("returns 400 for unsupported approval types before delegating approval decisions", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "shift_request",
			approverId: "employee-1",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "Unsupported approval type",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("allows manage-Approval users to approve requests assigned to another employee in the same organization", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
			approvalId: "approval-1",
			actorEmployeeId: "employee-1",
			organizationId: "org-1",
			includeAllApprovers: true,
			eligibleApprovalScopes: [],
		});
	});

	it("returns 404 when a non-manage user approves a request assigned to another employee", async () => {
		mockState.getAbility.mockResolvedValue({
			cannot: vi.fn((action) => action === "manage"),
		});
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Approval not found",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 404 instead of unsupported type when approval scope does not include the request", async () => {
		mockState.getAbility.mockResolvedValue({
			cannot: vi.fn((action) => action === "manage"),
		});
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(false);
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "shift_request",
			approverId: "employee-2",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Approval not found",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns the same 404 response when the approval ID is missing", async () => {
		mockState.getAbility.mockResolvedValue({
			cannot: vi.fn((action) => action === "manage"),
		});
		mockState.findApprovalRequest.mockResolvedValue(null);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-missing" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Approval not found",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns 404 before approver authorization when the approval belongs to another organization", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			organizationId: "org-2",
			status: "pending",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("returns wrapper success responses", async () => {
		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
	});

	it("returns occupied work ranges for correction review without exposing arbitrary error details", async () => {
		const overlaps = [
			{
				kind: "work_period",
				id: "period-other",
				startAt: "2026-11-02T12:00:00Z",
				endAt: "2026-11-02T13:30:00Z",
			},
		];
		mockState.approveApprovalInboxItem.mockRejectedValue(
			new ConflictError({
				message: "The time range overlaps other recorded work",
				conflictType: "work_interval_occupied",
				details: { overlaps, privateDetails: "not returned" },
			}),
		);
		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});
		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "The time range overlaps other recorded work",
			overlaps,
		});
	});

	it("returns decision service conflict errors as 409 responses", async () => {
		mockState.approveApprovalInboxItem.mockRejectedValue(
			new ConflictError({
				message: "Approval request is already approved",
				conflictType: "approval_status",
			}),
		);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "Approval request is already approved",
		});
	});

	it("returns decision service authorization errors as 403 responses", async () => {
		mockState.approveApprovalInboxItem.mockRejectedValue(
			new AuthorizationError({
				message: "You are not allowed to approve this request",
			}),
		);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({
			error: "You are not allowed to approve this request",
		});
	});

	it("returns decision service not-found errors as 404 responses", async () => {
		mockState.approveApprovalInboxItem.mockRejectedValue(
			new NotFoundError({
				message: "Absence request not found",
				entityType: "absence_request",
				entityId: "entity-1",
			}),
		);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Absence request not found",
		});
	});

	it("returns decision service validation errors as 400 responses", async () => {
		mockState.approveApprovalInboxItem.mockRejectedValue(
			new ValidationError({ message: "Invalid approval decision" }),
		);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "Invalid approval decision",
		});
	});

	it("logs actionable context for an unhandled decision failure", async () => {
		const error = Object.assign(
			new Error("Canonical approval invariant failed"),
			{
				_tag: "ApprovalTransitionEngineError",
				code: "invariant",
			},
		);
		mockState.approveApprovalInboxItem.mockRejectedValue(error);

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(500);
		expect(mockState.logger.error).toHaveBeenCalledWith(
			{
				err: error,
				action: "approve",
				approvalId: "approval-1",
				decisionStage: "decision",
				entityType: "absence_entry",
				targetType: "compatibility_request",
				requestStatus: "pending",
				errorTag: "ApprovalTransitionEngineError",
				errorCode: "invariant",
			},
			"Failed to approve",
		);
	});

	it.each([
		{
			code: "forbidden",
			error: new AuthorizationError({
				message: "You are not authorized to decide this request",
			}),
			status: 403,
		},
		{
			code: "version_conflict",
			error: new ConflictError({
				message: "Approval workflow decision conflicts with the current state",
				conflictType: "approval_transition",
			}),
			status: 409,
		},
		{
			code: "idempotency_mismatch",
			error: new ConflictError({
				message: "Approval workflow decision conflicts with the current state",
				conflictType: "approval_transition",
			}),
			status: 409,
		},
		{
			code: "malformed_command",
			error: new ValidationError({
				message: "Approval workflow decision is invalid",
			}),
			status: 400,
		},
	])(
		"returns translated canonical $code errors without a 500",
		async ({ error, status }) => {
			mockState.approveApprovalInboxItem.mockRejectedValue(error);

			const response = await POST(createRequest(), {
				params: Promise.resolve({ id: "approval-1" }),
			});

			expect(response.status).toBe(status);
			await expect(response.json()).resolves.toEqual({ error: error.message });
		},
	);

	it("delegates an exact terminal ordinary request for owner replay", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "period-1",
			entityType: "time_entry",
			approverId: "employee-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "approved",
			workflowKind: "manual_time_submission",
		});
		mockState.approveApprovalInboxItem.mockResolvedValue({
			id: "approval-1",
			type: "time_entry",
			status: "approved",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith({
			approvalId: "approval-1",
			actorEmployeeId: "employee-1",
			organizationId: "org-1",
			includeAllApprovers: true,
			eligibleApprovalScopes: [],
		});
	});

	it("returns the previous conflict response for a terminal time correction", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			targetType: "compatibility_request",
			entityId: "period-1",
			entityType: "time_entry",
			approverId: "employee-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "approved",
			workflowKind: "time_correction",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "Request is already approved",
		});
		expect(mockState.approveApprovalInboxItem).not.toHaveBeenCalled();
	});

	it("delegates a complete canonical assignment to the ordinary owner", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "assignment-1",
			targetType: "canonical_assignment",
			entityId: "period-1",
			entityType: "time_entry",
			approverId: "employee-1",
			requesterEmployeeId: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});
		mockState.approveApprovalInboxItem.mockResolvedValue({
			id: "assignment-1",
			type: "time_entry",
			status: "approved",
		});

		const response = await POST(createRequest(), {
			params: Promise.resolve({ id: "assignment-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.findApprovalRequest).toHaveBeenCalledWith({
			approvalId: "assignment-1",
			organizationId: "org-1",
		});
		expect(mockState.approveApprovalInboxItem).toHaveBeenCalledWith(
			expect.objectContaining({ approvalId: "assignment-1" }),
		);
	});
});
