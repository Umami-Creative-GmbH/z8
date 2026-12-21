import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalInboxBadRequestError } from "@/lib/approvals/inbox/current-actor";
import {
	createEmptyAbility,
	defineAbilityFor,
	type PrincipalContext,
} from "@/lib/authorization/ability";

vi.mock("drizzle-orm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("drizzle-orm")>();
	return {
		...actual,
		and: vi.fn((...args: unknown[]) => ({ and: args })),
		eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
	};
});

const mockState = vi.hoisted(() => ({
	headers: vi.fn(),
	getSession: vi.fn(),
	getAbility: vi.fn(),
	findEmployee: vi.fn(),
	findApprovalRequest: vi.fn(),
	isEligibleManagerForApprovalRequest: vi.fn(async () => false),
	getEligibleApprovalScopesForManager: vi.fn(async () => []),
	getApprovalInboxDetail: vi.fn(),
	logger: {
		error: vi.fn(),
	},
}));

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
	getEligibleApprovalScopesForManager:
		mockState.getEligibleApprovalScopesForManager,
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

vi.mock("@/lib/approvals/inbox/read-service", () => ({
	getApprovalInboxDetail: mockState.getApprovalInboxDetail,
}));

// Compliance exception scopes are verified in authorized-detail.test.ts (#1977).
vi.mock("@/lib/approvals/inbox/compliance-exception-inbox", () => ({
	resolveComplianceExceptionInboxScope: async () => null,
}));

// Covering deputies' detail access is verified in authorized-detail.test.ts (#1016).
vi.mock("@/lib/approvals/deputy/deputy-decision-store", () => ({
	loadDeputyDetailAccess: async () => null,
	loadInboxCovers: async () => [],
}));

vi.mock("@/lib/approvals/inbox/source-adapters", () => ({
	isSupportedInboxType: (type: string) =>
		["absence_entry", "time_entry", "travel_expense_claim"].includes(type),
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => mockState.logger,
}));

const { GET } = await import("./route");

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

describe("GET /api/approvals/inbox/[id]", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.isEligibleManagerForApprovalRequest.mockResolvedValue(false);
		mockState.getEligibleApprovalScopesForManager.mockResolvedValue([]);
		mockState.headers.mockResolvedValue(new Headers());
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1" },
			session: { activeOrganizationId: "org-1" },
		});
		mockState.getAbility.mockResolvedValue({
			can: vi.fn(() => false),
			cannot: vi.fn((action) => action === "manage"),
		});
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "manager",
		});
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-1",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});
		mockState.getApprovalInboxDetail.mockResolvedValue({
			item: { id: "approval-1", requester: { id: "requester-1" }, triage: {} },
			sections: [],
			actions: {},
		});
	});

	it("does not delegate when no active employee is found in the active organization", async () => {
		mockState.findEmployee.mockResolvedValue(null);

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		expect(eq).toHaveBeenCalledWith("isActive", true);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("rejects an active manager when approved membership is absent from the ability", async () => {
		mockState.getAbility.mockResolvedValue(createEmptyAbility());

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(
			mockState.isEligibleManagerForApprovalRequest,
		).not.toHaveBeenCalled();
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("delegates detail reads to the serializable inbox detail service", async () => {
		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.getApprovalInboxDetail).toHaveBeenCalledWith({
			approvalId: "approval-1",
			organizationId: "org-1",
		});
	});

	it("delegates canonical-only assignment detail with exact actor visibility", async () => {
		mockState.findApprovalRequest.mockResolvedValue(null);

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "assignment-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.getApprovalInboxDetail).toHaveBeenCalledWith({
			approvalId: "assignment-1",
			organizationId: "org-1",
			approverId: "employee-1",
			includeAllApprovers: undefined,
			eligibleApprovalScopes: [],
			covering: [],
		});
	});

	it("returns not found for an invisible or malformed canonical assignment", async () => {
		mockState.findApprovalRequest.mockResolvedValue(null);
		mockState.getApprovalInboxDetail.mockRejectedValueOnce(
			new ApprovalInboxBadRequestError("Approval not found"),
		);

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "assignment-1" }),
		});

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Approval not found",
		});
	});

	it("returns 400 for unsupported approval types before delegating detail reads", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "shift_request",
			approverId: "employee-1",
			requestedBy: "requester-1",
			organizationId: "org-1",
			status: "pending",
		});

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "Unsupported approval type",
		});
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("returns 403 when an assigned approver lacks approve or manage permission", async () => {
		mockState.getAbility.mockResolvedValue({
			can: vi.fn(() => false),
			cannot: vi.fn(() => true),
		});
		mockState.findEmployee.mockResolvedValue({
			id: "employee-1",
			organizationId: "org-1",
			role: "employee",
		});

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("returns 403 instead of unsupported type when an assigned approver lacks approval permission", async () => {
		mockState.getAbility.mockResolvedValue({
			can: vi.fn(() => false),
			cannot: vi.fn(() => true),
		});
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

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("allows an eligible team-primary manager with no direct reports to read a request", async () => {
		mockState.getAbility.mockResolvedValue(createManagerAbility());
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

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(200);
		expect(mockState.getApprovalInboxDetail).toHaveBeenCalledWith({
			approvalId: "approval-1",
			organizationId: "org-1",
		});
	});

	it("returns 403 when an ordinary employee is reported as manager-eligible", async () => {
		mockState.getAbility.mockResolvedValue({
			can: vi.fn(() => false),
			cannot: vi.fn(() => true),
		});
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

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("returns 403 instead of unsupported type when approval scope does not include the request", async () => {
		mockState.getAbility.mockResolvedValue({
			can: vi.fn(() => false),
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

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(403);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});

	it("returns 404 before detail authorization when the approval belongs to another organization", async () => {
		mockState.findApprovalRequest.mockResolvedValue({
			id: "approval-1",
			entityId: "entity-1",
			entityType: "absence_entry",
			approverId: "employee-2",
			requestedBy: "requester-1",
			organizationId: "org-2",
			status: "pending",
		});

		const response = await GET(createRequest(), {
			params: Promise.resolve({ id: "approval-1" }),
		});

		expect(response.status).toBe(404);
		expect(mockState.getApprovalInboxDetail).not.toHaveBeenCalled();
	});
});
