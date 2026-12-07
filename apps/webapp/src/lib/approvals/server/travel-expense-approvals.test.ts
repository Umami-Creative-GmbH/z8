import { Cause, Effect, Exit, Option, Result } from "effect";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { ConflictError, DatabaseError } from "@/lib/effect/errors";

const {
	onTravelExpenseApproved,
	onTravelExpenseRejected,
	loadSubmittedRevision,
	compareSubmittedRevision,
	recordClaimApprovalTeams,
} = vi.hoisted(() => ({
	onTravelExpenseApproved: vi.fn(),
	onTravelExpenseRejected: vi.fn(),
	loadSubmittedRevision: vi.fn(async () => null as unknown),
	compareSubmittedRevision: vi.fn(),
	recordClaimApprovalTeams: vi.fn(async () => {}),
}));

// Recording the approval teams (#746) is covered by the PostgreSQL suite.
vi.mock("@/lib/travel-expenses/approval-teams", () => ({ recordClaimApprovalTeams }));

vi.mock("@/lib/approvals/evidence/store", () => ({
	loadLegacyTravelExpenseSubmittedRevision: loadSubmittedRevision,
}));

vi.mock("@/lib/approvals/evidence/travel-expense-submission", () => ({
	compareTravelExpenseWithSubmittedRevision: compareSubmittedRevision,
}));

vi.mock("drizzle-orm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("drizzle-orm")>();
	return {
		...actual,
		and: vi.fn((...args: unknown[]) => ({ and: args })),
		eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
	};
});

vi.mock("@/db/schema", () => ({
	approvalRequest: {
		entityType: "approvalEntityType",
		entityId: "approvalEntityId",
		approverId: "approvalApproverId",
		organizationId: "approvalOrganizationId",
		status: "approvalStatus",
	},
	auditLog: {},
	approvalChainInstance: {},
	approvalChainStageInstance: {},
	approvalPolicy: { organizationId: "organizationId", isActive: "isActive", priority: "priority" },
	employeeGroupMember: { organizationId: "organizationId", employeeId: "employeeId" },
	employeeGroup: { organizationId: "organizationId", isActive: "isActive" },
	employeeManagers: { organizationId: "organizationId" },
	teamMembership: { organizationId: "organizationId", employeeId: "employeeId" },
	team: { organizationId: "organizationId" },
	travelExpenseClaim: {
		id: "id",
		organizationId: "organizationId",
		approverId: "approverId",
		status: "status",
		employeeId: "employeeId",
		destinationCity: "destinationCity",
		calculatedAmount: "calculatedAmount",
		calculatedCurrency: "calculatedCurrency",
	},
	travelExpenseDecisionLog: {},
	employee: {
		id: "id",
	},
}));

vi.mock("@/lib/notifications/triggers", () => ({
	onTravelExpenseApproved,
	onTravelExpenseRejected,
}));

import { and, eq } from "drizzle-orm";
import { auditLog } from "@/db/schema";
import { resolvePolicyAndCreateApproval } from "@/lib/approvals/policies/chain-service";
import {
	buildTravelExpenseApprovalPolicyContext,
	createTravelExpenseApprovalWorkflow,
	notifyTravelExpenseRequesterAfterDecision,
	type notifyTravelExpenseRequesterAfterDecisionForApprover,
	persistTravelExpenseDecision,
	preflightTravelExpenseDecision,
} from "@/lib/approvals/server/travel-expense-approvals";
import type { ApprovalDbService, CurrentApprover } from "@/lib/approvals/server/types";

function createPolicyResolutionDbService(policies: unknown[]) {
	const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
	const updates: Record<string, unknown>[] = [];
	const dbService = {
		db: {
			query: {
				approvalPolicy: { findMany: vi.fn().mockResolvedValue(policies) },
				employeeGroupMember: { findMany: vi.fn().mockResolvedValue([]) },
				employeeGroup: { findMany: vi.fn().mockResolvedValue([]) },
				employee: {
					findMany: vi.fn().mockResolvedValue([
						{
							id: "emp-requester",
							userId: "user-requester",
							organizationId: "org-1",
							isActive: true,
							role: "employee",
						},
						{ id: "emp-manager", organizationId: "org-1", isActive: true, role: "manager" },
					]),
					findFirst: vi.fn().mockResolvedValue({
						id: "emp-requester",
						userId: "user-requester",
						organizationId: "org-1",
						role: "employee",
						user: {
							id: "user-requester",
							name: "Avery Requester",
							email: "avery@example.com",
							image: null,
						},
					}),
				},
				employeeManagers: {
					findMany: vi
						.fn()
						.mockResolvedValue([
							{ employeeId: "emp-requester", managerId: "emp-manager", isPrimary: true },
						]),
				},
				teamMembership: { findMany: vi.fn().mockResolvedValue([]) },
				team: { findMany: vi.fn().mockResolvedValue([]) },
			},
			insert: vi.fn((table: unknown) => ({
				values: vi.fn((values: Record<string, unknown>) => {
					if (table !== auditLog) inserts.push({ table, values });
					return { returning: vi.fn().mockResolvedValue([{ id: `insert-${inserts.length}` }]) };
				}),
			})),
			update: vi.fn(() => ({
				set: vi.fn((values: Record<string, unknown>) => ({
					where: vi.fn(() => {
						updates.push(values);
						return { returning: vi.fn().mockResolvedValue([{ id: "claim-1" }]) };
					}),
				})),
			})),
		},
		query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
	} as unknown as ApprovalDbService;

	return { dbService, inserts, updates };
}

const travelPolicyContext = buildTravelExpenseApprovalPolicyContext({
	id: "claim-1",
	organizationId: "org-1",
	employeeId: "emp-requester",
	totalAmount: "1200.50",
	employee: { teamId: "team-1" },
});

describe("preflightTravelExpenseDecision", () => {
	it("allows a pending same-organization approval assignee when the legacy claim approver differs", async () => {
		const findApprovalRequest = vi.fn().mockResolvedValue({ id: "approval-stage-2" });
		const dbService = {
			db: {
				query: {
					travelExpenseClaim: {
						findFirst: vi.fn().mockResolvedValue({
							id: "claim-1",
							organizationId: "org-1",
							approverId: "default-approver",
							status: "submitted",
						}),
					},
					approvalRequest: {
						findFirst: findApprovalRequest,
					},
				},
			},
			query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;
		const currentEmployee: CurrentApprover = {
			id: "stage-2-approver",
			userId: "user-stage-2",
			organizationId: "org-1",
			role: "manager",
			user: {
				id: "user-stage-2",
				name: "Stage Two",
				email: "stage-two@example.com",
				image: null,
			},
		};

		await expect(
			Effect.runPromise(
				preflightTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve"),
			),
		).resolves.toMatchObject({ id: "claim-1" });
		expect(findApprovalRequest).toHaveBeenCalledTimes(1);
		expect(eq).toHaveBeenCalledWith("approvalOrganizationId", "org-1");
		expect(eq).toHaveBeenCalledWith("approvalApproverId", "stage-2-approver");
		expect(eq).toHaveBeenCalledWith("approvalStatus", "pending");
	});

	it("holds a decision when the frozen submission no longer matches the live claim", async () => {
		const revision = { id: "revision-1", organizationId: "org-1", claimId: "claim-1" };
		loadSubmittedRevision.mockResolvedValueOnce(revision);
		compareSubmittedRevision.mockResolvedValueOnce({
			kind: "material_change",
			changedFields: ["receipts"],
		});
		const dbService = {
			db: {
				query: {
					travelExpenseClaim: {
						findFirst: vi.fn().mockResolvedValue({
							id: "claim-1",
							organizationId: "org-1",
							approverId: "manager-1",
							status: "submitted",
						}),
					},
				},
			},
			query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;
		const currentEmployee: CurrentApprover = {
			id: "manager-1",
			userId: "user-manager",
			organizationId: "org-1",
			role: "manager",
			user: { id: "user-manager", name: "Manager", email: "m@example.com", image: null },
		};

		const exit = await Effect.runPromiseExit(
			preflightTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve"),
		);

		expect(loadSubmittedRevision).toHaveBeenCalledWith(dbService.db, {
			organizationId: "org-1",
			claimId: "claim-1",
		});
		expect(compareSubmittedRevision).toHaveBeenCalledWith(dbService.db, revision);
		expect(Exit.isFailure(exit)).toBe(true);
		const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none();
		expect(Option.getOrNull(failure)).toMatchObject({
			_tag: "ConflictError",
			conflictType: "approval_evidence",
			details: { code: "material_change", changedFields: ["receipts"] },
		});
	});

	it("rejects non-admin actors without a matching pending approval assignment", async () => {
		const dbService = {
			db: {
				query: {
					travelExpenseClaim: {
						findFirst: vi.fn().mockResolvedValue({
							id: "claim-1",
							organizationId: "org-1",
							approverId: "default-approver",
							status: "submitted",
						}),
					},
					approvalRequest: {
						findFirst: vi.fn().mockResolvedValue(null),
					},
				},
			},
			query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;
		const currentEmployee: CurrentApprover = {
			id: "random-employee",
			userId: "user-random",
			organizationId: "org-1",
			role: "manager",
			user: {
				id: "user-random",
				name: "Random Employee",
				email: "random@example.com",
				image: null,
			},
		};

		const exit = await Effect.runPromiseExit(
			preflightTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve"),
		);

		expect(Exit.isFailure(exit)).toBe(true);
		if (Exit.isFailure(exit)) {
			expect(Option.getOrNull(Cause.findErrorOption(exit.cause))).toMatchObject({
				_tag: "AuthorizationError",
				message: "Unauthorized",
			});
		}
	});
});

describe("persistTravelExpenseDecision", () => {
	it("keeps requester notification helpers runnable without an Effect environment", () => {
		expectTypeOf<ReturnType<typeof notifyTravelExpenseRequesterAfterDecision>>().toEqualTypeOf<
			Effect.Effect<void, never, never>
		>();
		expectTypeOf<
			ReturnType<typeof notifyTravelExpenseRequesterAfterDecisionForApprover>
		>().toEqualTypeOf<Effect.Effect<void, never, never>>();
	});

	it("keeps the submitted-status guard on the write path", async () => {
		const returning = vi.fn().mockResolvedValue([{ id: "claim-1" }]);
		const where = vi.fn().mockReturnValue({ returning });
		const set = vi.fn().mockReturnValue({ where });
		const values = vi.fn().mockResolvedValue(undefined);
		const findFirst = vi.fn().mockResolvedValue({
			id: "claim-1",
			organizationId: "org-1",
			employeeId: "emp-requester",
			status: "approved",
			destinationCity: "Berlin",
			calculatedAmount: "120.50",
			calculatedCurrency: "EUR",
			employee: { userId: "user-requester" },
		});

		const dbService = {
			db: {
				query: {
					travelExpenseClaim: { findFirst },
				},
				update: vi.fn().mockReturnValue({ set }),
				insert: vi.fn().mockReturnValue({ values }),
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		recordClaimApprovalTeams.mockClear();
		await Effect.runPromise(
			persistTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve", "looks good"),
		);

		// An approval records the employee's teams in the same transaction (#746).
		expect(recordClaimApprovalTeams).toHaveBeenCalledWith(dbService.db, {
			organizationId: "org-1",
			claimId: "claim-1",
		});
		expect(eq).toHaveBeenCalledWith("status", "submitted");
		expect(and).toHaveBeenCalledWith(
			expect.objectContaining({ eq: ["id", "claim-1"] }),
			expect.objectContaining({ eq: ["organizationId", "org-1"] }),
			expect.objectContaining({ eq: ["status", "submitted"] }),
		);
	});

	it("records no approval teams for a rejection", async () => {
		const where = vi.fn().mockReturnValue({
			returning: vi.fn().mockResolvedValue([{ id: "claim-1" }]),
		});
		const dbService = {
			db: {
				update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where }) }),
				insert: vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) }),
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;
		recordClaimApprovalTeams.mockClear();

		await Effect.runPromise(
			persistTravelExpenseDecision(
				dbService,
				"claim-1",
				{
					id: "employee-1",
					userId: "user-1",
					organizationId: "org-1",
					user: { id: "user-1", name: "Morgan Reviewer", email: "m@example.com", image: null },
				},
				"reject",
				"Not a business trip",
			),
		);

		expect(recordClaimApprovalTeams).not.toHaveBeenCalled();
	});

	it("notifies the requester after an approved travel expense operation succeeds", async () => {
		onTravelExpenseApproved.mockClear();
		onTravelExpenseRejected.mockClear();
		const findFirst = vi.fn().mockResolvedValue({
			id: "claim-1",
			organizationId: "org-1",
			employeeId: "emp-requester",
			status: "approved",
			destinationCity: "Berlin",
			calculatedAmount: "120.50",
			calculatedCurrency: "EUR",
			employee: {
				userId: "user-requester",
			},
		});

		const dbService = {
			db: {
				query: {
					travelExpenseClaim: { findFirst },
				},
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		await Effect.runPromise(
			notifyTravelExpenseRequesterAfterDecision(dbService, "claim-1", currentEmployee, "approve"),
		);

		expect(onTravelExpenseApproved).toHaveBeenCalledWith({
			claimId: "claim-1",
			requesterUserId: "user-requester",
			organizationId: "org-1",
			approverName: "Morgan Reviewer",
			destinationCity: "Berlin",
			amount: "120.50",
			currency: "EUR",
		});
		expect(onTravelExpenseRejected).not.toHaveBeenCalled();
	});

	it("notifies the requester after a rejected travel expense operation succeeds", async () => {
		onTravelExpenseApproved.mockClear();
		onTravelExpenseRejected.mockClear();
		const findFirst = vi.fn().mockResolvedValue({
			id: "claim-1",
			organizationId: "org-1",
			employeeId: "emp-requester",
			status: "rejected",
			destinationCity: null,
			calculatedAmount: "120.50",
			calculatedCurrency: "EUR",
			employee: {
				userId: "user-requester",
			},
		});

		const dbService = {
			db: {
				query: {
					travelExpenseClaim: { findFirst },
				},
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		await Effect.runPromise(
			notifyTravelExpenseRequesterAfterDecision(
				dbService,
				"claim-1",
				currentEmployee,
				"reject",
				"Missing receipt",
			),
		);

		expect(onTravelExpenseRejected).toHaveBeenCalledWith({
			claimId: "claim-1",
			requesterUserId: "user-requester",
			organizationId: "org-1",
			approverName: "Morgan Reviewer",
			destinationCity: null,
			amount: "120.50",
			currency: "EUR",
			rejectionReason: "Missing receipt",
		});
		expect(onTravelExpenseApproved).not.toHaveBeenCalled();
	});

	it("does not notify the requester when a travel expense write is stale", async () => {
		onTravelExpenseApproved.mockClear();
		onTravelExpenseRejected.mockClear();
		const where = vi.fn().mockReturnValue({
			returning: vi.fn().mockResolvedValue([]),
		});
		const set = vi.fn().mockReturnValue({ where });
		const values = vi.fn().mockResolvedValue(undefined);
		const findFirst = vi.fn().mockResolvedValue({
			id: "claim-1",
			organizationId: "org-1",
			employee: { userId: "user-requester" },
		});

		const dbService = {
			db: {
				query: {
					travelExpenseClaim: { findFirst },
				},
				update: vi.fn().mockReturnValue({ set }),
				insert: vi.fn().mockReturnValue({ values }),
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		await Effect.runPromiseExit(
			persistTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve", "looks good"),
		);

		expect(onTravelExpenseApproved).not.toHaveBeenCalled();
		expect(onTravelExpenseRejected).not.toHaveBeenCalled();
	});

	it("does not fail a successful operation when notification context lookup fails", async () => {
		onTravelExpenseApproved.mockClear();
		onTravelExpenseRejected.mockClear();
		const findFirst = vi.fn().mockRejectedValue(new Error("lookup failed"));

		const dbService = {
			db: {
				query: {
					travelExpenseClaim: { findFirst },
				},
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		await expect(
			Effect.runPromise(
				notifyTravelExpenseRequesterAfterDecision(dbService, "claim-1", currentEmployee, "approve"),
			),
		).resolves.toBeUndefined();

		expect(onTravelExpenseApproved).not.toHaveBeenCalled();
		expect(onTravelExpenseRejected).not.toHaveBeenCalled();
	});

	it("fails stale writes before inserting a decision log", async () => {
		const where = vi.fn().mockResolvedValue([]);
		const set = vi.fn().mockReturnValue({ where });
		const values = vi.fn().mockResolvedValue(undefined);

		const dbService = {
			db: {
				update: vi.fn().mockReturnValue({ set }),
				insert: vi.fn().mockReturnValue({ values }),
			},
			query: (_name: string, fn: () => Promise<unknown>) => Effect.promise(fn),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		const exit = await Effect.runPromiseExit(
			persistTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve", "looks good"),
		);

		expect(Exit.isFailure(exit)).toBe(true);
		if (Exit.isFailure(exit)) {
			const error =
				Option.getOrNull(Cause.findErrorOption(exit.cause)) ??
				Result.getOrNull(Cause.findDefect(exit.cause));
			expect(error).toBeInstanceOf(ConflictError);
			expect(error).toMatchObject({
				message: "Only submitted claims can be decided",
				conflictType: "travel_expense_claim_status",
			});
		}

		expect(values).not.toHaveBeenCalled();
	});

	it("preserves ConflictError semantics when the database wrapper catches query callback throws", async () => {
		const where = vi.fn().mockReturnValue({
			returning: vi.fn().mockResolvedValue([]),
		});
		const set = vi.fn().mockReturnValue({ where });
		const values = vi.fn().mockResolvedValue(undefined);

		const dbService = {
			db: {
				update: vi.fn().mockReturnValue({ set }),
				insert: vi.fn().mockReturnValue({ values }),
			},
			query: (name: string, fn: () => Promise<unknown>) =>
				Effect.tryPromise({
					try: fn,
					catch: (error) =>
						new DatabaseError({
							message: `Database query failed: ${name}`,
							operation: name,
							cause: error,
						}),
				}),
		} as unknown as ApprovalDbService;

		const currentEmployee: CurrentApprover = {
			id: "employee-1",
			userId: "user-1",
			organizationId: "org-1",
			user: {
				id: "user-1",
				name: "Morgan Reviewer",
				email: "morgan@example.com",
				image: null,
			},
		};

		const exit = await Effect.runPromiseExit(
			persistTravelExpenseDecision(dbService, "claim-1", currentEmployee, "approve", "looks good"),
		);

		expect(Exit.isFailure(exit)).toBe(true);
		if (Exit.isFailure(exit)) {
			const error = Option.getOrNull(Cause.findErrorOption(exit.cause));
			expect(error).toBeInstanceOf(ConflictError);
			expect(error).not.toBeInstanceOf(DatabaseError);
			expect(error).toMatchObject({
				message: "Only submitted claims can be decided",
				conflictType: "travel_expense_claim_status",
			});
		}

		expect(values).not.toHaveBeenCalled();
	});
});

describe("travel expense approval policy resolution", () => {
	it("creates travel expense approvals through the shared policy resolver", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			createTravelExpenseApprovalWorkflow(dbService, {
				claim: {
					id: "claim-1",
					organizationId: "org-1",
					employeeId: "emp-requester",
					totalAmount: "1200.50",
					employee: { teamId: "team-1" },
				},
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({ kind: "default_created", approvalRequestId: "insert-1" });
		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toMatchObject({
			organizationId: "org-1",
			entityType: "travel_expense_claim",
			entityId: "claim-1",
			requestedBy: "emp-requester",
			approverId: "emp-manager",
			status: "pending",
		});
	});

	it("uses existing default approval behavior when no approval policy matches", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			resolvePolicyAndCreateApproval(dbService, {
				context: travelPolicyContext,
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({ kind: "default_created", approvalRequestId: "insert-1" });
		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toMatchObject({
			organizationId: "org-1",
			entityType: "travel_expense_claim",
			entityId: "claim-1",
			requestedBy: "emp-requester",
			approverId: "emp-manager",
			status: "pending",
		});
	});

	it("creates a chain approval request when an approval policy matches", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([
			{
				id: "policy-1",
				organizationId: "org-1",
				name: "Expense policy",
				isActive: true,
				priority: 1,
				conditions: [
					{ conditionType: "approval_type", operator: "equals", valueJson: "travel_expense_claim" },
					{ conditionType: "travel_expense_amount", operator: "gte", amountMin: "1000.00" },
				],
				stages: [
					{
						id: "stage-1",
						stepOrder: 1,
						label: "Manager",
						approverType: "direct_manager",
						approverEmployeeId: null,
						fallbackBehavior: "fail",
					},
				],
			},
		]);

		const result = await Effect.runPromise(
			resolvePolicyAndCreateApproval(dbService, {
				context: travelPolicyContext,
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({
			kind: "chain_created",
			chainInstanceId: "insert-1",
			approvalRequestId: "insert-2",
		});
		expect(inserts).toHaveLength(3);
		expect(inserts.map((insert) => insert.values.organizationId)).toEqual([
			"org-1",
			"org-1",
			"org-1",
		]);
		expect(inserts[0].values).toMatchObject({
			policyId: "policy-1",
			entityType: "travel_expense_claim",
		});
		expect(inserts[1].values).toMatchObject({ approverId: "emp-manager", entityId: "claim-1" });
		expect(inserts[2].values).toMatchObject({
			chainInstanceId: "insert-1",
			approvalRequestId: "insert-2",
			resolvedApproverEmployeeId: "emp-manager",
		});
	});

	it("finalizes an auto-completed requester claim without notifying inside the transaction", async () => {
		onTravelExpenseApproved.mockClear();
		const { dbService, inserts, updates } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			createTravelExpenseApprovalWorkflow(dbService, {
				claim: {
					id: "claim-1",
					organizationId: "org-1",
					employeeId: "emp-requester",
					totalAmount: "1200.50",
					employee: { teamId: "team-1" },
				},
				defaultApproverId: "emp-requester",
			}),
		);

		expect(result).toMatchObject({ kind: "auto_completed", reason: "requester_is_approver" });
		expect(inserts[0].values).toMatchObject({
			approverId: "emp-requester",
			status: "approved",
		});
		expect(updates).toEqual(
			expect.arrayContaining([expect.objectContaining({ status: "approved" })]),
	);
		expect(inserts.map((insert) => insert.values)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					claimId: "claim-1",
					actorEmployeeId: "emp-requester",
					action: "approved",
				}),
			]),
		);
		expect(onTravelExpenseApproved).not.toHaveBeenCalled();
	});
});
