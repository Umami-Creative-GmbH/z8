import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	addCalendarSyncJob,
	markEmployeeWorkBalanceDirty,
	onAbsenceRequestApproved,
	onAbsenceRequestRejected,
	isEligibleManagerForApprovalRequest,
	getAbsenceDays,
} = vi.hoisted(() => ({
	addCalendarSyncJob: vi.fn().mockResolvedValue(undefined),
	markEmployeeWorkBalanceDirty: vi.fn().mockResolvedValue(undefined),
	onAbsenceRequestApproved: vi.fn(),
	onAbsenceRequestRejected: vi.fn(),
	isEligibleManagerForApprovalRequest: vi.fn(),
	getAbsenceDays: vi.fn().mockResolvedValue(4),
}));

// The period submission seam (#1062) has its own PostgreSQL suites; here nothing is submitted.
vi.mock("@/lib/time-tracking/period-submissions/submission-send-back", () => ({
	sendBackChangedPeriodSubmissions: vi.fn(async () => ({ withdrawn: [], outdated: [] })),
}));
// Returning released leave to HR review (#2081) has its own PostgreSQL suite; here nothing is held.
vi.mock("@/lib/absences/leave-review", () => ({
	snapshotLeaveHeldByAbsence: vi.fn(async () => null),
	returnReleasedLeaveToReview: vi.fn(async () => []),
}));
// The closed-month check (#762) has its own PostgreSQL suites; here it never refuses.
vi.mock("@/lib/time-tracking/closed-months/store", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/time-tracking/closed-months/store")>()),
	assertAbsenceDaysOpen: vi.fn(async () => {}),
	assertAbsenceOpenById: vi.fn(async () => {}),
}));
// The stints an absence's days fall in (#1996) have their own PostgreSQL suite
// (contractor-employee-domain-exclusions); here the category fits unless a test says otherwise.
const loadAbsenceEngagementRefusal = vi.hoisted(() =>
	vi.fn<() => Promise<string | null>>(async () => null),
);
vi.mock("@/lib/absences/absence-engagement", () => ({ loadAbsenceEngagementRefusal }));

// Deputy decisions read and write the acting-for record; verified against
// PostgreSQL in deputy-decisions.integration.test.ts (#1016).
vi.mock("@/lib/approvals/deputy/deputy-decision-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/approvals/deputy/deputy-decision-store")>()),
	coversCurrentApprover: async () => false,
	loadDeputyActingFor: async () => null,
	recordCanonicalDeputyDecisionOf: async () => null,
	authorizeLegacyDeputyDecision: async () => {
		const { deputyDecisionRefusalError } = await import("@/lib/approvals/deputy/deputy-decision");
		throw deputyDecisionRefusalError("not_covering", {
			actorEmployeeId: "actor",
			resource: "approval_request",
			action: "approve",
		});
	},
}));
vi.mock("@/env", () => ({
	env: {
		BETTER_AUTH_SECRET: "test-secret",
		SCIM_CREDENTIAL_HASH_SECRET: "test-scim-credential-hash-secret-value",
		S3_PUBLIC_BUCKET: "test-bucket",
		S3_PUBLIC_ACCESS_KEY_ID: "test-access-key",
		S3_PUBLIC_SECRET_ACCESS_KEY: "test-secret-key",
		S3_PUBLIC_ENDPOINT: "https://example.com",
		S3_PUBLIC_URL: "https://example.com",
		S3_PUBLIC_REGION: "us-east-1",
		S3_PUBLIC_FORCE_PATH_STYLE: "true",
		NODE_ENV: "test",
	},
}));

vi.mock("@/lib/app-url", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/app-url")>();
	return {
		...actual,
		getOrganizationBaseUrl: vi
			.fn()
			.mockResolvedValue("https://app.example.com"),
	};
});

vi.mock("@/lib/notifications/triggers", () => ({
	onAbsenceRequestApproved,
	onAbsenceRequestRejected,
}));

// Absence days resolve from work policies and holidays (#979), covered against PostgreSQL in
// absences/absence-days-resolver.integration.test.ts.
vi.mock("@/lib/absences/absence-days-resolver", () => ({ getAbsenceDays }));

vi.mock("@/lib/queue", () => ({
	addCalendarSyncJob,
}));

vi.mock("@/lib/absences/deputy-notifier", () => ({
	notifyAbsenceDeputies: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/work-balance/service", () => ({
	markEmployeeWorkBalanceDirty,
}));

// Legacy delivery intents (#384) are verified against PostgreSQL in
// telegram/legacy-bound-approval.integration.test.ts.
vi.mock("@/lib/approvals/delivery/intents", () => ({
	findLegacyAbsenceDecisionTarget: async (
		_database: unknown,
		input: { approvalRequestId?: string },
	) => input.approvalRequestId,
	recordLegacyAbsenceDecisionIntent: async () => false,
	recordLegacyDeliveryIntent: async () => false,
}));
vi.mock("@/lib/approvals/policies/manager-eligibility-db", () => ({
	isEligibleManagerForApprovalRequest,
}));
// No request session: the authenticated decision refuses before any read.
vi.mock("@/lib/auth/request-session", () => ({
	getRequestSession: async () => null,
}));
const findCommittedInvocationDecision = vi.hoisted(() => vi.fn());
vi.mock("@/lib/approvals/evidence/invocation", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/approvals/evidence/invocation")>();
	findCommittedInvocationDecision.mockImplementation(
		actual.findCommittedInvocationDecision,
	);
	return { ...actual, findCommittedInvocationDecision };
});

import { auditLog } from "@/db/schema";
import { approvalWriteGateResult } from "@/lib/approvals/authority";
import { ApprovalAssignmentReassignedError } from "@/lib/approvals/escalation/decision-authority";
import { ApprovalEvidenceError } from "@/lib/approvals/evidence/errors";
import { ApprovalAuditLogger } from "@/lib/approvals/infrastructure/audit-logger";
import { resolvePolicyAndCreateApproval } from "@/lib/approvals/policies/chain-service";
import {
	buildAbsenceApprovalPolicyContext,
	createAbsenceApprovalManagementAuthorization,
	createAbsenceApprovalWorkflow,
	decideBoundLegacyAbsenceInvocation,
	executeAbsenceDecisionInTransaction,
	executeAuthenticatedAbsenceDecision,
	translateAbsenceDecisionError,
} from "@/lib/approvals/server/absence-approvals";
import type {
	ApprovalDbService,
	CurrentApprover,
} from "@/lib/approvals/server/types";
import { ApprovalTransitionEngineError } from "@/lib/approvals/workflow/transition-engine";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	AuthenticationError,
	AuthorizationError,
	ConflictError,
	ValidationError,
} from "@/lib/effect/errors";

beforeEach(() => {
	addCalendarSyncJob.mockClear();
	markEmployeeWorkBalanceDirty.mockClear();
	onAbsenceRequestApproved.mockClear();
	onAbsenceRequestRejected.mockClear();
	isEligibleManagerForApprovalRequest.mockReset();
	isEligibleManagerForApprovalRequest.mockResolvedValue(false);
});

/** Legacy evidence capture inactive: no replay, no revision, nothing recorded. */
function inactiveLegacyEvidence() {
	return {
		findReplay: vi.fn(async () => null),
		prepare: vi.fn(async () => null),
		record: vi.fn(),
	};
}

/** No legacy escalation transfer touched the decided request. */
function noLegacyTransfers() {
	return { findTransferredRequest: vi.fn(async () => null) };
}

/**
 * The legacy write coordinator's observed-workflow read (#475): the absence's
 * only pending request, the stage lookup, then the repository snapshot.
 */
function observedWorkflowRead(
	observed: { version: number } | null,
	legacyApprovalRequestId = "approval-target-1",
) {
	const snapshot = observed && {
		id: "workflow-1",
		organizationId: "org-1",
		workflowType: "absence",
		sourceType: "absence_entry",
		sourceId: "absence-1",
		requesterEmployeeId: "emp-requester",
		status: "pending",
		version: observed.version,
		stages: [
			{
				id: "stage-1",
				legacyApprovalRequestId,
				sequence: 1,
				status: "pending",
				assignments: [],
			},
		],
	};
	return {
		pendingRequests: {
			findMany: vi.fn().mockResolvedValue([{ id: legacyApprovalRequestId }]),
		},
		execute: vi.fn(async () => ({ rows: snapshot ? [{ id: snapshot.id }] : [] })),
		loadSnapshot: vi.fn(async () => snapshot),
		mirrored: { snapshot: { id: "workflow-1" } },
	};
}

describe("absence canonical decision errors", () => {
	it.each([
		["forbidden", AuthorizationError],
		["version_conflict", ConflictError],
		["idempotency_mismatch", ConflictError],
		["malformed_command", ValidationError],
	] as const)("translates %s before the typed handler boundary", (code, ExpectedError) => {
		const translated = translateAbsenceDecisionError(
			new ApprovalTransitionEngineError(code),
		);

		expect(translated).toBeInstanceOf(ExpectedError);
	});

	it.each([
		"invariant",
		"result_scope",
		"activation_cycle",
	] as const)("keeps internal %s failures internal", (code) => {
		const engineError = new ApprovalTransitionEngineError(code);

		expect(translateAbsenceDecisionError(engineError)).toBe(engineError);
	});

	it.each([
		"evidence_required",
		"evidence_incomplete",
		"material_change",
		"binding_mismatch",
	] as const)("reports the %s evidence hold as a review conflict", (code) => {
		const translated = translateAbsenceDecisionError(
			new ApprovalEvidenceError(code),
		);

		expect(translated).toBeInstanceOf(ConflictError);
		expect(translated).toMatchObject({
			conflictType: "approval_evidence",
			details: { code },
		});
	});

	it("keeps evidence integrity contradictions internal", () => {
		const error = new ApprovalEvidenceError("invariant");

		expect(translateAbsenceDecisionError(error)).toBe(error);
	});
});

const requestedAbsence = {
	id: "absence-1",
	organizationId: "org-1",
	employeeId: "emp-requester",
	categoryId: "category-1",
	employee: { teamId: "team-1" },
};

/** An absence policy whose only stage names an employee who isn't there. */
const unresolvableAbsencePolicy = {
	id: "policy-1",
	organizationId: "org-1",
	name: "Broken absence policy",
	isActive: true,
	priority: 1,
	conditions: [
		{
			conditionType: "approval_type",
			operator: "equals",
			valueJson: "absence_entry",
		},
	],
	stages: [
		{
			id: "stage-1",
			stepOrder: 1,
			label: "Missing approver",
			approverType: "specific_employee",
			approverEmployeeId: "missing-employee",
			fallbackBehavior: "fail",
		},
	],
};

function createPolicyResolutionDbService(policies: unknown[]) {
	const inserts: Array<{ table: unknown; values: Record<string, unknown> }> =
		[];
	const updates: Record<string, unknown>[] = [];
	const absence = {
		id: "absence-1",
		employeeId: "emp-requester",
		organizationId: "org-1",
		canonicalRecordId: null,
		startDate: "2026-05-11",
		startPeriod: "full_day" as const,
		endDate: "2026-05-12",
		endPeriod: "full_day" as const,
		status: "pending",
		rejectionReason: null,
		category: { name: "Vacation", type: "vacation", color: null },
		employee: {
			userId: "user-requester",
			organizationId: "org-1",
			user: {
				name: "Avery Requester",
				email: "avery@example.com",
				image: null,
			},
		},
	};
	const db = {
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
					{
						id: "emp-manager",
						organizationId: "org-1",
						isActive: true,
						role: "manager",
					},
				]),
				findFirst: vi.fn().mockResolvedValue({
					id: "emp-requester",
					userId: "user-requester",
					organizationId: "org-1",
					role: "employee",
					user: absence.employee.user,
				}),
			},
			absenceEntry: { findFirst: vi.fn().mockResolvedValue(absence) },
			employeeManagers: {
				findMany: vi.fn().mockResolvedValue([
					{
						employeeId: "emp-requester",
						managerId: "emp-manager",
						isPrimary: true,
					},
				]),
			},
			teamMembership: { findMany: vi.fn().mockResolvedValue([]) },
			team: { findMany: vi.fn().mockResolvedValue([]) },
		},
		insert: vi.fn((table: unknown) => ({
			values: vi.fn((values: Record<string, unknown>) => {
				if (table !== auditLog) inserts.push({ table, values });
				return {
					returning: vi
						.fn()
						.mockResolvedValue([{ id: `insert-${inserts.length}` }]),
				};
			}),
		})),
		update: vi.fn(() => ({
			set: vi.fn((values: Record<string, unknown>) => ({
				where: vi.fn(() => {
					updates.push(values);
					return {
						returning: vi.fn().mockResolvedValue([{ id: "absence-1" }]),
					};
				}),
			})),
		})),
	};
	const transaction = vi.fn(
		async (operation: (transactionDb: typeof db) => Promise<unknown>) =>
			await operation(db),
	);
	const dbService = {
		db: {
			...db,
			transaction,
		},
		query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
	} as unknown as ApprovalDbService;

	return { dbService, inserts, updates, transaction };
}

const absencePolicyContext = buildAbsenceApprovalPolicyContext({
	id: "absence-1",
	organizationId: "org-1",
	employeeId: "emp-requester",
	categoryId: "category-1",
	employee: { teamId: "team-1" },
});

const absenceCurrentApprover: CurrentApprover = {
	id: "emp-manager",
	userId: "user-manager",
	organizationId: "org-1",
	user: {
		id: "user-manager",
		name: "Morgan Manager",
		email: "morgan@example.com",
		image: null,
	},
};

function createAbsenceDecisionDbService(
	absenceOverrides: Partial<{
		startPeriod: "full_day" | "am" | "pm";
		endPeriod: "full_day" | "am" | "pm";
		category: { name: string; type: string; color: string | null };
	}> = {},
) {
	const db = {
		query: {
			approvalRequest: {
				findFirst: vi.fn().mockResolvedValue({
					id: "approval-1",
					organizationId: "org-1",
					entityType: "absence_entry",
					entityId: "absence-1",
					requestedBy: "emp-requester",
					approverId: "emp-manager",
					status: "pending",
				}),
			},
			approvalChainStageInstance: {
				findFirst: vi.fn().mockResolvedValue(null),
			},
			absenceEntry: {
				findFirst: vi.fn().mockResolvedValue({
					id: "absence-1",
					employeeId: "emp-requester",
					organizationId: "org-1",
					canonicalRecordId: null,
					startDate: "2026-05-11",
					startPeriod: absenceOverrides.startPeriod ?? "full_day",
					endDate: "2026-05-12",
					endPeriod: absenceOverrides.endPeriod ?? "full_day",
					status: "approved",
					rejectionReason: null,
					category: absenceOverrides.category ?? {
						name: "Vacation",
						type: "vacation",
						color: null,
					},
					employee: {
						userId: "user-requester",
						organizationId: "org-1",
						user: {
							name: "Avery Requester",
							email: "avery@example.com",
							image: null,
						},
					},
				}),
			},
			holiday: { findMany: vi.fn().mockResolvedValue([]) },
		},
		update: vi.fn().mockReturnValue({
			set: vi.fn().mockReturnValue({
				where: vi.fn().mockReturnValue({
					returning: vi.fn().mockResolvedValue([{ id: "absence-1" }]),
				}),
			}),
		}),
		insert: vi
			.fn()
			.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) }),
		transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn(db)),
	};

	return {
		db,
		query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
	} as unknown as ApprovalDbService;
}

function runAbsenceDecisionEffect(
	effect: Effect.Effect<unknown, unknown, unknown>,
) {
	return Effect.runPromise(
		effect.pipe(
			Effect.provideService(ApprovalAuditLogger, {
				log: vi.fn(() => Effect.void),
				logBatch: vi.fn(() => Effect.void),
			}),
		),
	);
}

describe("finalizeAbsenceTerminalInTransaction", () => {
	function collectSqlColumnNames(value: unknown): string[] {
		if (!value || typeof value !== "object") return [];
		const candidate = value as {
			config?: { name?: unknown };
			queryChunks?: unknown[];
		};
		return [
			...(typeof candidate.config?.name === "string"
				? [candidate.config.name]
				: []),
			...(candidate.queryChunks?.flatMap(collectSqlColumnNames) ?? []),
		];
	}

	function collectSqlBoundValues(value: unknown): unknown[] {
		if (!value || typeof value !== "object") return [];
		const candidate = value as { value?: unknown; queryChunks?: unknown[] };
		return [
			...("value" in candidate ? [candidate.value] : []),
			...(candidate.queryChunks?.flatMap(collectSqlBoundValues) ?? []),
		];
	}

	function createTerminalFinalizerDb(
		options: {
			sourceRows?: Array<{ id: string }>;
			canonicalRows?: Array<{ id: string }>;
			category?: { name: string; type: string; color: string | null };
			changedLink?: "workflow" | "canonical";
		} = {},
	) {
		const sourceRows = options.sourceRows ?? [{ id: "absence-1" }];
		const canonicalRows = options.canonicalRows ?? [{ id: "canonical-1" }];
		const updates: Array<Record<string, unknown>> = [];
		const transaction = vi.fn();
		const sourceWhereClauses: unknown[] = [];
		const absence = {
			id: "absence-1",
			employeeId: "emp-requester",
			organizationId: "org-1",
			canonicalRecordId: "canonical-1",
			approvalWorkflowId: "workflow-1",
			startDate: "2026-05-11",
			startPeriod: "full_day" as const,
			endDate: "2026-05-12",
			endPeriod: "full_day" as const,
			status: "approved",
			rejectionReason: null,
			category: options.category ?? {
				name: "Vacation",
				type: "vacation",
				color: null,
			},
			employee: {
				userId: "user-requester",
				organizationId: "org-1",
				user: { name: "Avery", email: "avery@example.com", image: null },
			},
		};
		let updateIndex = 0;
		const db = {
			transaction,
			query: {
				absenceEntry: { findFirst: vi.fn().mockResolvedValue(absence) },
			},
			update: vi.fn(() => ({
				set: vi.fn((values: Record<string, unknown>) => ({
					where: vi.fn((whereClause: unknown) => {
						updates.push(values);
						const currentIndex = updateIndex++;
						if (currentIndex === 0) sourceWhereClauses.push(whereClause);
						const expectedColumn =
							options.changedLink === "workflow"
								? "approval_workflow_id"
								: "canonical_record_id";
						const expectedValue =
							options.changedLink === "workflow" ? "workflow-1" : "canonical-1";
						const detectsChangedLink =
							currentIndex === 0 &&
							options.changedLink !== undefined &&
							collectSqlColumnNames(whereClause).includes(expectedColumn) &&
							collectSqlBoundValues(whereClause).includes(expectedValue);
						return {
							returning: vi
								.fn()
								.mockResolvedValue(
									currentIndex === 0
										? detectsChangedLink
											? []
											: sourceRows
										: canonicalRows,
								),
						};
					}),
				})),
			})),
		};
		return {
			dbService: {
				db,
				query: <T>(_name: string, fn: () => Promise<T>) => Effect.promise(fn),
			} as unknown as ApprovalDbService,
			updates,
			transaction,
			sourceWhereClauses,
		};
	}

	it("approves once with the supplied instant and synchronizes the canonical record", async () => {
		const finalizedAt = parseInstant("2026-07-18T09:00:00Z");
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, updates, transaction } = createTerminalFinalizerDb();

		const result = await finalizeAbsenceTerminalInTransaction({
			dbService,
			organizationId: "org-1",
			absenceId: "absence-1",
			expectedApprovalWorkflowId: "workflow-1",
			expectedCanonicalRecordId: "canonical-1",
			actorEmployeeId: "emp-manager",
			actorUserId: "user-manager",
			transition: { kind: "approve" },
			finalizedAt,
		});

		expect(updates).toEqual([
			expect.objectContaining({
				status: "approved",
				approvedBy: "emp-manager",
				approvedAt: new Date("2026-07-18T09:00:00.000Z"),
			}),
			expect.objectContaining({
				approvalState: "approved",
				updatedAt: new Date("2026-07-18T09:00:00.000Z"),
				updatedBy: "user-manager",
			}),
		]);
		expect(result).toMatchObject({
			absence: { id: "absence-1" },
			vacationOverrideSummary: {
				updatedAbsenceIds: [],
				createdAbsenceIds: [],
				deletedAbsenceIds: [],
			},
		});
		expect(transaction).not.toHaveBeenCalled();
		expect(addCalendarSyncJob).not.toHaveBeenCalled();
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
	});

	it("rejects once with canonical parity and no approval timestamp", async () => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, updates } = createTerminalFinalizerDb();

		await finalizeAbsenceTerminalInTransaction({
			dbService,
			organizationId: "org-1",
			absenceId: "absence-1",
			expectedApprovalWorkflowId: "workflow-1",
			expectedCanonicalRecordId: "canonical-1",
			actorEmployeeId: "emp-manager",
			actorUserId: "user-manager",
			transition: { kind: "reject", reason: "No balance" },
			finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
		});

		expect(updates[0]).toEqual(
			expect.objectContaining({
				status: "rejected",
				rejectionReason: "No balance",
			}),
		);
		expect(updates[0]).not.toHaveProperty("approvedAt");
		expect(updates[1]).toEqual(
			expect.objectContaining({
				approvalState: "rejected",
				updatedBy: "user-manager",
			}),
		);
	});

	it("fails closed when the scoped pending update affects no row", async () => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService } = createTerminalFinalizerDb({ sourceRows: [] });

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition: { kind: "approve" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/pending absence/i);
	});

	it("refuses approving an absence whose category no longer fits its stints, before writing", async () => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, updates } = createTerminalFinalizerDb();
		loadAbsenceEngagementRefusal.mockResolvedValueOnce("contractor_records_unavailability_only");

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition: { kind: "approve" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toMatchObject({
			_tag: "ValidationError",
			refusal: "contractor_records_unavailability_only",
		});
		expect(updates).toEqual([]);
		expect(loadAbsenceEngagementRefusal).toHaveBeenCalledWith(expect.anything(), {
			organizationId: "org-1",
			absenceId: "absence-1",
		});
	});

	it.each([
		["a different source", [{ id: "absence-2" }]],
		["duplicate sources", [{ id: "absence-1" }, { id: "absence-1" }]],
	] as const)("fails closed when the source CAS returns %s", async (_label, sourceRows) => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService } = createTerminalFinalizerDb({
			sourceRows: [...sourceRows],
		});

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition: { kind: "approve" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/pending absence/i);
	});

	it("rejects a null terminal canonical link before mutating the source", async () => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, updates } = createTerminalFinalizerDb();

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: null as never,
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition: { kind: "approve" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/expected absence links/i);
		expect(updates).toEqual([]);
	});

	it.each([
		["approve", "missing", []],
		["approve", "deleted", []],
		["approve", "mismatched", [{ id: "canonical-2" }]],
		["reject", "missing", []],
		["reject", "deleted", []],
		["reject", "mismatched", [{ id: "canonical-2" }]],
	] as const)("rejects %s when canonical parity is %s after the guarded source update", async (kind, _scenario, canonicalRows) => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, updates, transaction } = createTerminalFinalizerDb({
			canonicalRows: [...canonicalRows],
		});

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition:
					kind === "approve" ? { kind } : { kind, reason: "No balance" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/canonical absence parity/i);
		expect(updates[0]).toEqual(
			expect.objectContaining({
				status: kind === "approve" ? "approved" : "rejected",
			}),
		);
		expect(transaction).not.toHaveBeenCalled();
	});

	it("rejects duplicate canonical affected-row evidence", async () => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService } = createTerminalFinalizerDb({
			canonicalRows: [{ id: "canonical-1" }, { id: "canonical-1" }],
		});

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition: { kind: "approve" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/canonical absence parity/i);
	});

	it("uses the shared finalizer to apply sick vacation overrides inside the caller transaction", async () => {
		vi.resetModules();
		const adjustVacationAbsencesForSickness = vi.fn().mockResolvedValue({
			updatedAbsenceIds: ["vacation-updated"],
			createdAbsenceIds: [],
			deletedAbsenceIds: [],
		});
		vi.doMock(
			"@/lib/absences/sick-vacation-override",
			async (importOriginal) => {
				const actual =
					await importOriginal<
						typeof import("@/lib/absences/sick-vacation-override")
					>();
				return { ...actual, adjustVacationAbsencesForSickness };
			},
		);
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, transaction } = createTerminalFinalizerDb({
			category: { name: "Sick", type: "sick", color: null },
		});

		const result = await finalizeAbsenceTerminalInTransaction({
			dbService,
			organizationId: "org-1",
			absenceId: "absence-1",
			expectedApprovalWorkflowId: "workflow-1",
			expectedCanonicalRecordId: "canonical-1",
			actorEmployeeId: "emp-manager",
			actorUserId: "user-manager",
			transition: { kind: "approve" },
			finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
		});

		expect(adjustVacationAbsencesForSickness).toHaveBeenCalledWith({
			tx: dbService.db,
			organizationId: "org-1",
			employeeId: "emp-requester",
			sickStartDate: "2026-05-11",
			sickEndDate: "2026-05-12",
			updatedBy: "user-manager",
		});
		expect(result).toMatchObject({
			vacationOverrideSummary: { updatedAbsenceIds: ["vacation-updated"] },
		});
		expect(transaction).not.toHaveBeenCalled();
		vi.doUnmock("@/lib/absences/sick-vacation-override");
	});

	it.each([
		["approve", "workflow"],
		["approve", "canonical"],
		["reject", "workflow"],
		["reject", "canonical"],
	] as const)("rejects %s after a concurrent %s link change", async (kind, changedLink) => {
		const { finalizeAbsenceTerminalInTransaction } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const { dbService, sourceWhereClauses } = createTerminalFinalizerDb({
			changedLink,
		});

		await expect(
			finalizeAbsenceTerminalInTransaction({
				dbService,
				organizationId: "org-1",
				absenceId: "absence-1",
				expectedApprovalWorkflowId: "workflow-1",
				expectedCanonicalRecordId: "canonical-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				transition:
					kind === "approve" ? { kind } : { kind, reason: "No balance" },
				finalizedAt: parseInstant("2026-07-18T09:00:00Z"),
			}),
		).rejects.toThrow(/pending absence/i);
		expect(sourceWhereClauses).toHaveLength(1);
	});
});

describe("absence requester decision notifications", () => {
	it("marks work balances dirty when approving an absence", async () => {
		vi.resetModules();
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) =>
					Effect.gen(function* () {
						yield* Effect.promise(() =>
							dbService.db.transaction(async () => undefined),
						);
						return yield* updateEntity(dbService, entityId, currentEmployee);
					}),
			),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService();

		await runAbsenceDecisionEffect(
			approveAbsenceWithCurrentApproverEffect(
				dbService,
				absenceCurrentApprover,
				"absence-1",
			),
		);

		expect(markEmployeeWorkBalanceDirty).toHaveBeenCalledWith({
			employeeId: "emp-requester",
			organizationId: "org-1",
			dirtyFromDate: "2026-05-11",
		});
		expect(dbService.db.transaction).toHaveBeenCalled();
		expect(
			vi.mocked(dbService.db.transaction).mock.invocationCallOrder[0],
		).toBeLessThan(markEmployeeWorkBalanceDirty.mock.invocationCallOrder[0]);
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("keeps approval successful when dirty marking fails", async () => {
		vi.resetModules();
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) => updateEntity(dbService, entityId, currentEmployee),
			),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService();
		markEmployeeWorkBalanceDirty.mockRejectedValueOnce(
			new Error("dirty marker failed"),
		);

		await expect(
			runAbsenceDecisionEffect(
				approveAbsenceWithCurrentApproverEffect(
					dbService,
					absenceCurrentApprover,
					"absence-1",
				),
			),
		).resolves.toBeDefined();
		expect(onAbsenceRequestApproved).toHaveBeenCalled();
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("sends the requester's decision email only through the notification", async () => {
		vi.resetModules();
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) => updateEntity(dbService, entityId, currentEmployee),
			),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService();

		await expect(
			runAbsenceDecisionEffect(
				approveAbsenceWithCurrentApproverEffect(
					dbService,
					absenceCurrentApprover,
					"absence-1",
				),
			),
		).resolves.toBeDefined();
		// The requester's email goes out with this notification, through the
		// notification email channel only (#1152).
		expect(onAbsenceRequestApproved).toHaveBeenCalledOnce();
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("applies sick vacation overrides when approving a full-day sick absence", async () => {
		vi.resetModules();
		const syncCanonicalAbsenceApprovalState = vi
			.fn()
			.mockResolvedValue(undefined);
		const syncCanonicalAbsenceApprovalStateInTransaction = vi
			.fn()
			.mockResolvedValue(undefined);
		const adjustVacationAbsencesForSickness = vi.fn().mockResolvedValue({
			updatedAbsenceIds: ["vacation-updated"],
			createdAbsenceIds: ["vacation-created"],
			deletedAbsenceIds: ["vacation-deleted"],
		});
		vi.doMock(
			"@/app/[locale]/(app)/absences/actions.canonical",
			async (importOriginal) => {
				const actual =
					await importOriginal<
						typeof import("@/app/[locale]/(app)/absences/actions.canonical")
					>();
				return {
					...actual,
					syncCanonicalAbsenceApprovalState,
					syncCanonicalAbsenceApprovalStateInTransaction,
				};
			},
		);
		vi.doMock(
			"@/lib/absences/sick-vacation-override",
			async (importOriginal) => {
				const actual =
					await importOriginal<
						typeof import("@/lib/absences/sick-vacation-override")
					>();
				return { ...actual, adjustVacationAbsencesForSickness };
			},
		);
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					_updateEntity: unknown,
					_preflight: unknown,
					_options: unknown,
					handlers: {
						updateEntity: (
							dbService: ApprovalDbService,
							entityId: string,
							currentEmployee: CurrentApprover,
						) => Effect.Effect<unknown, unknown, unknown>;
						afterCommit: (
							result: unknown,
							dbService: ApprovalDbService,
							entityId: string,
							currentEmployee: CurrentApprover,
						) => Effect.Effect<void, unknown, unknown>;
					},
				) =>
					Effect.gen(function* () {
						const result = yield* handlers.updateEntity(dbService, entityId, currentEmployee);
						expect(addCalendarSyncJob).not.toHaveBeenCalledWith({
							absenceId: "absence-1",
							employeeId: "emp-requester",
							organizationId: "org-1",
							action: "create",
						});
						expect(addCalendarSyncJob).not.toHaveBeenCalledWith({
							absenceId: "vacation-updated",
							employeeId: "emp-requester",
							organizationId: "org-1",
							action: "update",
						});
						expect(addCalendarSyncJob).not.toHaveBeenCalledWith({
							absenceId: "vacation-created",
							employeeId: "emp-requester",
							organizationId: "org-1",
							action: "create",
						});
						expect(addCalendarSyncJob).not.toHaveBeenCalledWith({
							absenceId: "vacation-deleted",
							employeeId: "emp-requester",
							organizationId: "org-1",
							action: "delete",
						});
						yield* handlers.afterCommit(
							result,
							dbService,
							entityId,
							currentEmployee,
						);
						return result;
					}),
			),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService({
			category: { name: "Sick", type: "sick", color: null },
			startPeriod: "full_day",
			endPeriod: "full_day",
		});

		await runAbsenceDecisionEffect(
			approveAbsenceWithCurrentApproverEffect(
				dbService,
				absenceCurrentApprover,
				"absence-1",
			),
		);

		expect(adjustVacationAbsencesForSickness).toHaveBeenCalledWith({
			tx: dbService.db,
			organizationId: "org-1",
			employeeId: "emp-requester",
			sickStartDate: "2026-05-11",
			sickEndDate: "2026-05-12",
			updatedBy: "user-manager",
		});
		expect(syncCanonicalAbsenceApprovalState).not.toHaveBeenCalled();
		expect(
			syncCanonicalAbsenceApprovalStateInTransaction,
		).not.toHaveBeenCalled();
		expect(addCalendarSyncJob).toHaveBeenCalledWith({
			absenceId: "absence-1",
			employeeId: "emp-requester",
			organizationId: "org-1",
			action: "create",
		});
		expect(addCalendarSyncJob).toHaveBeenCalledWith({
			absenceId: "vacation-updated",
			employeeId: "emp-requester",
			organizationId: "org-1",
			action: "update",
		});
		expect(addCalendarSyncJob).toHaveBeenCalledWith({
			absenceId: "vacation-created",
			employeeId: "emp-requester",
			organizationId: "org-1",
			action: "create",
		});
		expect(addCalendarSyncJob).toHaveBeenCalledWith({
			absenceId: "vacation-deleted",
			employeeId: "emp-requester",
			organizationId: "org-1",
			action: "delete",
		});
		vi.doUnmock("@/app/[locale]/(app)/absences/actions.canonical");
		vi.doUnmock("@/lib/absences/sick-vacation-override");
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("does not apply sick vacation overrides when rejecting a sick absence", async () => {
		vi.resetModules();
		const adjustVacationAbsencesForSickness = vi.fn();
		vi.doMock(
			"@/lib/absences/sick-vacation-override",
			async (importOriginal) => {
				const actual =
					await importOriginal<
						typeof import("@/lib/absences/sick-vacation-override")
					>();
				return { ...actual, adjustVacationAbsencesForSickness };
			},
		);
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) => updateEntity(dbService, entityId, currentEmployee),
			),
		}));
		const { rejectAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService({
			category: { name: "Sick", type: "sick", color: null },
			startPeriod: "full_day",
			endPeriod: "full_day",
		});

		await runAbsenceDecisionEffect(
			rejectAbsenceWithCurrentApproverEffect(
				dbService,
				absenceCurrentApprover,
				"absence-1",
				"Not eligible",
			),
		);

		expect(adjustVacationAbsencesForSickness).not.toHaveBeenCalled();
		vi.doUnmock("@/lib/absences/sick-vacation-override");
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("notifies the requester after approving an absence request", async () => {
		vi.resetModules();
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) => updateEntity(dbService, entityId, currentEmployee),
			),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService();

		await runAbsenceDecisionEffect(
			approveAbsenceWithCurrentApproverEffect(
				dbService,
				absenceCurrentApprover,
				"absence-1",
			),
		);

		expect(onAbsenceRequestApproved).toHaveBeenCalledWith(
			expect.objectContaining({
				absenceId: "absence-1",
				employeeUserId: "user-requester",
				organizationId: "org-1",
				categoryName: "Vacation",
				approverName: "Morgan Manager",
				days: 4,
			}),
		);
		expect(getAbsenceDays).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ organizationId: "org-1" }),
		);
		expect(onAbsenceRequestRejected).not.toHaveBeenCalled();
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("notifies the requester after rejecting an absence request", async () => {
		vi.resetModules();
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApproval: vi.fn(),
			processApprovalWithCurrentEmployee: vi.fn(
				(
					dbService: ApprovalDbService,
					currentEmployee: CurrentApprover,
					_entityType: string,
					entityId: string,
					_action: string,
					_reason: string | undefined,
					updateEntity: (
						dbService: ApprovalDbService,
						entityId: string,
						currentEmployee: CurrentApprover,
					) => Effect.Effect<unknown, unknown, unknown>,
				) => updateEntity(dbService, entityId, currentEmployee),
			),
		}));
		const { rejectAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const dbService = createAbsenceDecisionDbService();

		await runAbsenceDecisionEffect(
			rejectAbsenceWithCurrentApproverEffect(
				dbService,
				absenceCurrentApprover,
				"absence-1",
				"Insufficient balance",
			),
		);

		expect(onAbsenceRequestRejected).toHaveBeenCalledWith(
			expect.objectContaining({
				absenceId: "absence-1",
				employeeUserId: "user-requester",
				organizationId: "org-1",
				categoryName: "Vacation",
				approverName: "Morgan Manager",
				rejectionReason: "Insufficient balance",
				days: 4,
			}),
		);
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
		vi.doUnmock("@/lib/approvals/server/shared");
	});
});

describe("absence approval policy resolution", () => {
	it("forces absence decisions through the transactional approval path", async () => {
		vi.resetModules();
		const processApprovalWithCurrentEmployee = vi.fn(() => Effect.void);
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApprovalWithCurrentEmployee,
			processApproval: vi.fn(),
		}));
		const { approveAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);

		approveAbsenceWithCurrentApproverEffect(
			{} as ApprovalDbService,
			{
				id: "emp-manager",
				userId: "user-manager",
				organizationId: "org-1",
				user: {
					id: "user-manager",
					name: "Manager",
					email: "manager@example.com",
					image: null,
				},
			},
			"absence-1",
		);

		expect(processApprovalWithCurrentEmployee).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			"absence_entry",
			"absence-1",
			"approve",
			undefined,
			expect.any(Function),
			undefined,
			expect.objectContaining({ transactional: true }),
			expect.objectContaining({
				updateEntity: expect.any(Function),
				afterCommit: expect.any(Function),
			}),
		);
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("forces absence rejections through the transactional approval path", async () => {
		vi.resetModules();
		const processApprovalWithCurrentEmployee = vi.fn(() => Effect.void);
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApprovalWithCurrentEmployee,
			processApproval: vi.fn(),
		}));
		const { rejectAbsenceWithCurrentApproverEffect } = await import(
			"@/lib/approvals/server/absence-approvals"
		);

		rejectAbsenceWithCurrentApproverEffect(
			{} as ApprovalDbService,
			{
				id: "emp-manager",
				userId: "user-manager",
				organizationId: "org-1",
				user: {
					id: "user-manager",
					name: "Manager",
					email: "manager@example.com",
					image: null,
				},
			},
			"absence-1",
			"Too late",
		);

		expect(processApprovalWithCurrentEmployee).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			"absence_entry",
			"absence-1",
			"reject",
			"Too late",
			expect.any(Function),
			undefined,
			expect.objectContaining({ transactional: true }),
			expect.objectContaining({
				updateEntity: expect.any(Function),
				afterCommit: expect.any(Function),
			}),
		);
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("rejects the legacy absence decision with the owner's failure, else its defect", async () => {
		vi.resetModules();
		const refusal = new ConflictError({
			message: "Already decided",
			conflictType: "approval_decision",
		});
		const defect = new Error("legacy absence defect");
		const processApprovalWithCurrentEmployee = vi
			.fn()
			.mockReturnValueOnce(Effect.fail(refusal))
			.mockReturnValueOnce(Effect.die(defect));
		vi.doMock("@/lib/approvals/server/shared", () => ({
			processApprovalWithCurrentEmployee,
			processApproval: vi.fn(),
		}));
		const { createLegacyAbsenceDecisionProcessor } = await import(
			"@/lib/approvals/server/absence-approvals"
		);
		const processLegacy = createLegacyAbsenceDecisionProcessor({
			absenceId: "absence-1",
			action: "approve",
		});
		const decide = () => processLegacy({} as ApprovalDbService, {} as never, "existing");

		await expect(decide()).rejects.toBe(refusal);
		await expect(decide()).rejects.toBe(defect);
		vi.doUnmock("@/lib/approvals/server/shared");
	});

	it("creates absence approvals through the shared policy resolver", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			createAbsenceApprovalWorkflow(dbService, {
				absence: {
					id: "absence-1",
					organizationId: "org-1",
					employeeId: "emp-requester",
					categoryId: "category-1",
					employee: { teamId: "team-1" },
				},
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({
			kind: "default_created",
			approvalRequestId: "insert-1",
		});
		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toMatchObject({
			organizationId: "org-1",
			entityType: "absence_entry",
			entityId: "absence-1",
			requestedBy: "emp-requester",
			approverId: "emp-manager",
			status: "pending",
		});
	});

	it("uses existing default approval behavior when no approval policy matches", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			resolvePolicyAndCreateApproval(dbService, {
				context: absencePolicyContext,
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({
			kind: "default_created",
			approvalRequestId: "insert-1",
		});
		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toMatchObject({
			organizationId: "org-1",
			entityType: "absence_entry",
			entityId: "absence-1",
			requestedBy: "emp-requester",
			approverId: "emp-manager",
			status: "pending",
		});
	});

	it("creates a chain approval request when an approval policy matches", async () => {
		const { dbService, inserts, transaction } = createPolicyResolutionDbService(
			[
				{
					id: "policy-1",
					organizationId: "org-1",
					name: "Absence policy",
					isActive: true,
					priority: 1,
					conditions: [
						{
							conditionType: "approval_type",
							operator: "equals",
							valueJson: "absence_entry",
						},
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
			],
		);
		const outerRepositoryTransaction = vi.fn(
			async (operation: () => Promise<unknown>) => await operation(),
		);

		const result = await outerRepositoryTransaction(() =>
			Effect.runPromise(
				createAbsenceApprovalWorkflow(dbService, {
					absence: {
						id: "absence-1",
						organizationId: "org-1",
						employeeId: "emp-requester",
						categoryId: "category-1",
						employee: { teamId: "team-1" },
					},
					defaultApproverId: "emp-manager",
					transactionBehavior: "existing",
				}),
			),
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
			entityType: "absence_entry",
		});
		expect(inserts[1].values).toMatchObject({
			approverId: "emp-manager",
			entityId: "absence-1",
		});
		expect(inserts[2].values).toMatchObject({
			chainInstanceId: "insert-1",
			approvalRequestId: "insert-2",
			resolvedApproverEmployeeId: "emp-manager",
		});
		expect(transaction).not.toHaveBeenCalled();
		expect(outerRepositoryTransaction).toHaveBeenCalledOnce();
	});

	it("falls back to manager approval when a matched absence policy cannot resolve", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([
			{
				id: "policy-1",
				organizationId: "org-1",
				name: "Broken absence policy",
				isActive: true,
				priority: 1,
				conditions: [
					{
						conditionType: "approval_type",
						operator: "equals",
						valueJson: "absence_entry",
					},
				],
				stages: [
					{
						id: "stage-1",
						stepOrder: 1,
						label: "Missing approver",
						approverType: "specific_employee",
						approverEmployeeId: "missing-employee",
						fallbackBehavior: "fail",
					},
				],
			},
		]);

		const result = await Effect.runPromise(
			createAbsenceApprovalWorkflow(dbService, {
				absence: {
					id: "absence-1",
					organizationId: "org-1",
					employeeId: "emp-requester",
					categoryId: "category-1",
					employee: { teamId: "team-1" },
				},
				defaultApproverId: "emp-manager",
			}),
		);

		expect(result).toEqual({
			kind: "default_created",
			approvalRequestId: "insert-1",
		});
		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toMatchObject({
			organizationId: "org-1",
			entityType: "absence_entry",
			entityId: "absence-1",
			requestedBy: "emp-requester",
			approverId: "emp-manager",
			status: "pending",
		});
	});

	it("fails with no manager assigned when an unresolvable policy has no default approver to fall back to", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([
			unresolvableAbsencePolicy,
		]);

		const exit = await Effect.runPromiseExit(
			createAbsenceApprovalWorkflow(dbService, {
				absence: requestedAbsence,
				defaultApproverId: null,
			}),
		);

		expect(exit).toMatchObject({
			_tag: "Failure",
			cause: {
				reasons: [
					expect.objectContaining({
						error: expect.objectContaining({
							_tag: "ValidationError",
							message: "No manager assigned to approve absence requests",
						}),
					}),
				],
			},
		});
		expect(inserts).toEqual([]);
	});

	it("does not fall back on a malformed policy: submitting throws its error", async () => {
		const { dbService, inserts } = createPolicyResolutionDbService([
			{
				...unresolvableAbsencePolicy,
				conditions: [
					{
						conditionType: "approval_type",
						operator: "equals",
						valueJson: "not_an_approval_type",
					},
				],
			},
		]);

		await expect(
			Effect.runPromise(
				createAbsenceApprovalWorkflow(dbService, {
					absence: requestedAbsence,
					defaultApproverId: "emp-manager",
				}),
			),
		).rejects.toThrow(/Invalid conditions\[0\]/);
		expect(inserts).toEqual([]);
	});

	it("finalizes an auto-completed requester approval without sending transaction-bound notifications", async () => {
		const { dbService, inserts, updates } = createPolicyResolutionDbService([]);

		const result = await Effect.runPromise(
			createAbsenceApprovalWorkflow(dbService, {
				absence: {
					id: "absence-1",
					organizationId: "org-1",
					employeeId: "emp-requester",
					categoryId: "category-1",
					employee: { teamId: "team-1" },
				},
				defaultApproverId: "emp-requester",
			}),
		);

		expect(result).toMatchObject({
			kind: "auto_completed",
			chainInstanceId: null,
			reason: "requester_is_approver",
			autoCompletion: {
				absence: { id: "absence-1", status: "pending" },
				vacationOverrideSummary: {
					updatedAbsenceIds: [],
					createdAbsenceIds: [],
					deletedAbsenceIds: [],
				},
				workBalanceDirtyMark: {
					employeeId: "emp-requester",
					organizationId: "org-1",
					dirtyFromDate: "2026-05-11",
				},
			},
		});
		expect(inserts.map((insert) => insert.values)).toEqual([
			expect.objectContaining({
				requestedBy: "emp-requester",
				approverId: "emp-requester",
				status: "approved",
			}),
		]);
		expect(updates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					status: "approved",
					approvedBy: "emp-requester",
				}),
			]),
		);
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
	});
});

describe("absence decision rollout routing", () => {
	function collectDecisionColumnNames(value: unknown): string[] {
		if (!value || typeof value !== "object") return [];
		const candidate = value as {
			config?: { name?: unknown };
			queryChunks?: unknown[];
		};
		return [
			...(typeof candidate.config?.name === "string"
				? [candidate.config.name]
				: []),
			...(candidate.queryChunks?.flatMap(collectDecisionColumnNames) ?? []),
		];
	}

	const modes = ["legacy", "shadow", "ready", "canonical", "complete"] as const;
	const decisions = modes.flatMap((mode) => [
		{ mode, action: "approve" as const, reason: undefined },
		{ mode, action: "reject" as const, reason: "Private medical detail" },
	]);

	it.each(
		decisions,
	)("routes $action in $mode mode with one outer transaction", async ({
		mode,
		action,
		reason,
	}) => {
		const events: string[] = [];
		const innerTransaction = vi.fn();
		const transition = vi.fn(async (_context, request) => {
			events.push("transition");
			return { snapshot: { status: "approved" }, request };
		});
		const processLegacy = vi.fn(async (_dbService, actor) => {
			events.push("legacy-decision");
			expect(actor).toMatchObject({
				id: "emp-manager",
				userId: "user-manager",
				organizationId: "org-1",
			});
			return { absence: { id: "absence-1" } };
		});
		let captureCount = 0;
		const captureLegacyState = vi.fn(async () => {
			captureCount += 1;
			events.push(captureCount === 1 ? "capture-before" : "capture-after");
			return {
				organizationId: "org-1",
				source: {
					organizationId: "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "absence-1",
				},
			};
		});
		const observedRead = observedWorkflowRead(
			mode === "shadow" || mode === "ready" ? { version: 4 } : null,
		);
		const context = {
			dbService: {
				db: {
					transaction: innerTransaction,
					execute: observedRead.execute,
					query: {
						approvalRequest: observedRead.pendingRequests,
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: {
										id: "user-manager",
										name: "Manager",
										email: "manager@example.com",
										image: null,
									},
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								employeeId: "emp-requester",
								approvalWorkflowId:
									mode === "canonical" || mode === "complete"
										? "workflow-1"
										: null,
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn(async () => (approvalWriteGateResult(mode))),
			},
			compatibilityWriter: {
				withWriteGate() {
					return this;
				},
				mirrorLegacyToCanonical: vi.fn(async () => {
					events.push("mirror");
					return observedRead.mirrored;
				}),
			},
			repository: {
				loadSnapshot:
					mode === "shadow" || mode === "ready"
						? observedRead.loadSnapshot
						: vi.fn().mockResolvedValue({
					id: "workflow-1",
					organizationId: "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "absence-1",
					version: 4,
					currentStageOrder: 1,
					stages: [
						{
							id: "stage-1",
							legacyApprovalRequestId:
								mode === "complete" ? null : "approval-target-1",
							sequence: 1,
							status: "pending",
							assignments: [
								{
									id: "assignment-1",
									status: "pending",
									approverEmployeeId: "emp-manager",
								},
							],
						},
					],
				}),
			},
		};
		const outerTransaction = vi.fn(async (operation) => operation(context));

		const result = await executeAbsenceDecisionInTransaction({
			runtime: {
				repository: { withTransaction: outerTransaction },
				transitionEngine: { executeInTransaction: transition },
			},
			organizationId: "org-1",
			actorEmployeeId: "emp-manager",
			actorUserId: "user-manager",
			absenceId: "absence-1",
			approvalRequestId:
				mode === "complete"
					? "assignment-1"
					: mode === "canonical"
						? "approval-target-1"
						: undefined,
			action,
			reason,
			processLegacy,
			captureLegacyState,
			nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
			legacyEvidence: inactiveLegacyEvidence(),
			legacyTransferAuthority: noLegacyTransfers(),
		});

		expect(outerTransaction).toHaveBeenCalledOnce();
		expect(innerTransaction).not.toHaveBeenCalled();
		expect(
			collectDecisionColumnNames(
				context.dbService.db.query.employee.findMany.mock.calls[0]?.[0]?.where,
			),
		).toEqual(
			expect.arrayContaining(["organization_id", "user_id", "is_active"]),
		);
		if (mode === "legacy") {
			expect(events).toEqual(["legacy-decision"]);
			expect(processLegacy).toHaveBeenCalledWith(
				expect.objectContaining({ db: context.dbService.db }),
				expect.objectContaining({ id: "emp-manager", userId: "user-manager" }),
				"existing",
			);
		} else if (mode === "shadow" || mode === "ready") {
			expect(events).toEqual([
				"capture-before",
				"legacy-decision",
				"capture-after",
				"mirror",
			]);
			expect(captureLegacyState).toHaveBeenCalledTimes(2);
			expect(captureLegacyState.mock.calls[0]?.[0].dbService).toBe(
				context.dbService,
			);
			expect(captureLegacyState.mock.calls[1]?.[0].dbService).toBe(
				context.dbService,
			);
			expect(
				context.compatibilityWriter.mirrorLegacyToCanonical,
			).toHaveBeenCalledWith(
				expect.objectContaining({
					expectedVersion: 4,
					idempotencyKey: expect.stringContaining(
						`absence:absence-1:${action}:4:`,
					),
				}),
			);
		} else {
			expect(events).toEqual(["transition"]);
			expect(processLegacy).not.toHaveBeenCalled();
			expect(transition).toHaveBeenCalledWith(
				expect.objectContaining({
					dbService: context.dbService,
					repository: context.repository,
				}),
				expect.objectContaining({
					organizationId: "org-1",
					workflowId: "workflow-1",
					expectedVersion: 4,
					principal: { kind: "employee", userId: "user-manager" },
					command:
						action === "approve"
							? {
									type: "approve",
									stageId: "stage-1",
									assignmentId: "assignment-1",
								}
							: {
									type: "reject",
									stageId: "stage-1",
									assignmentId: "assignment-1",
									reason,
								},
				}),
			);
			const request = transition.mock.calls[0]?.[1];
			const stableTarget =
				mode === "complete" ? "assignment-1" : "approval-target-1";
			expect(request.idempotencyKey).toContain(
				`absence:org-1:workflow-1:${stableTarget}:${action}:`,
			);
			expect(request.idempotencyKey).not.toContain(":4:");
			expect(request.idempotencyKey).not.toContain(
				reason ?? "Private medical detail",
			);
			expect(addCalendarSyncJob).not.toHaveBeenCalled();
			expect(markEmployeeWorkBalanceDirty).not.toHaveBeenCalled();
			expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
			expect(onAbsenceRequestRejected).not.toHaveBeenCalled();
		}
		expect(result.mode).toBe(mode);
		expect(result.actor).toMatchObject({
			id: "emp-manager",
			userId: "user-manager",
			organizationId: "org-1",
		});
	});

	it("replays a completed stable target without deciding the next stage", async () => {
		const snapshot = {
			id: "workflow-1",
			organizationId: "org-1",
			workflowType: "absence",
			sourceType: "absence_entry",
			sourceId: "absence-1",
			version: 4,
			currentStageOrder: 1,
			stages: [
				{
					id: "stage-1",
					legacyApprovalRequestId: "approval-target-1",
					sequence: 1,
					status: "pending",
					assignments: [
						{
							id: "assignment-1",
							status: "pending",
							approverEmployeeId: "emp-manager",
						},
					],
				},
				{
					id: "stage-2",
					legacyApprovalRequestId: "approval-target-2",
					sequence: 2,
					status: "waiting",
					assignments: [
						{
							id: "assignment-2",
							status: "pending",
							approverEmployeeId: "emp-manager",
						},
					],
				},
			],
		};
		const receipts = new Map<string, unknown>();
		const sourceMutations: string[] = [];
		let sourceStatus = "pending";
		const transition = vi.fn(async (_context, request) => {
			const replay = receipts.get(request.idempotencyKey);
			if (replay) return replay;
			if (request.command.stageId === "stage-1") {
				snapshot.stages[0].status = "approved";
				snapshot.stages[0].assignments[0].status = "approved";
				snapshot.stages[1].status = "pending";
				snapshot.currentStageOrder = 2;
				snapshot.version = 6;
			} else {
				snapshot.stages[1].status = "approved";
				snapshot.stages[1].assignments[0].status = "approved";
				snapshot.version = 7;
				sourceStatus = "approved";
				sourceMutations.push("approved");
			}
			const result = { snapshot: structuredClone(snapshot) };
			receipts.set(request.idempotencyKey, result);
			return result;
		});
		const context = {
			dbService: {
				db: {
					query: {
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-manager" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								approvalWorkflowId: "workflow-1",
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult("canonical")),
			},
			repository: {
				loadSnapshot: vi.fn(async () => structuredClone(snapshot)),
			},
		};
		const runtime = {
			repository: {
				withTransaction: async (operation) => operation(context as never),
			},
			transitionEngine: { executeInTransaction: transition },
		};
		const decide = (approvalRequestId: string) =>
			executeAbsenceDecisionInTransaction({
				runtime,
				organizationId: "org-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				absenceId: "absence-1",
				approvalRequestId,
				action: "approve",
				processLegacy: vi.fn(),
				captureLegacyState: vi.fn(),
				nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
				legacyEvidence: inactiveLegacyEvidence(),
				legacyTransferAuthority: noLegacyTransfers(),
			});

		await decide("approval-target-1");
		await decide("approval-target-1");

		expect(transition.mock.calls[0]?.[1].idempotencyKey).toBe(
			transition.mock.calls[1]?.[1].idempotencyKey,
		);
		expect(transition.mock.calls[0]?.[1].expectedVersion).toBe(4);
		expect(transition.mock.calls[1]?.[1].expectedVersion).toBe(6);
		expect(transition.mock.calls[1]?.[1].command).toMatchObject({
			stageId: "stage-1",
			assignmentId: "assignment-1",
		});
		expect(snapshot.stages[1].status).toBe("pending");
		expect(sourceStatus).toBe("pending");
		expect(sourceMutations).toEqual([]);

		await decide("approval-target-2");

		expect(transition.mock.calls[2]?.[1].idempotencyKey).not.toBe(
			transition.mock.calls[1]?.[1].idempotencyKey,
		);
		expect(transition.mock.calls[2]?.[1].command).toMatchObject({
			stageId: "stage-2",
			assignmentId: "assignment-2",
		});
		expect(sourceMutations).toEqual(["approved"]);
		expect(sourceStatus).toBe("approved");
	});

	it("lets requester-auto activation terminal-finalize exactly once in the engine", async () => {
		let sourceFinalizations = 0;
		const transition = vi.fn(async () => {
			sourceFinalizations += 1;
			return { snapshot: { status: "approved" } };
		});
		const context = {
			dbService: {
				db: {
					query: {
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-requester",
									userId: "user-requester",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-requester" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								approvalWorkflowId: "workflow-1",
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult("complete")),
			},
			repository: {
				loadSnapshot: vi.fn().mockResolvedValue({
					id: "workflow-1",
					organizationId: "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "absence-1",
					version: 4,
					stages: [
						{
							id: "stage-auto",
							legacyApprovalRequestId: "approval-auto",
							assignments: [{ id: "assignment-auto" }],
						},
					],
				}),
			},
		};

		await executeAbsenceDecisionInTransaction({
			runtime: {
				repository: {
					withTransaction: async (operation) => operation(context as never),
				},
				transitionEngine: { executeInTransaction: transition },
			},
			organizationId: "org-1",
			actorEmployeeId: "emp-requester",
			actorUserId: "user-requester",
			absenceId: "absence-1",
			approvalRequestId: "approval-auto",
			action: "approve",
			processLegacy: vi.fn(),
			captureLegacyState: vi.fn(),
			nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
			legacyEvidence: inactiveLegacyEvidence(),
			legacyTransferAuthority: noLegacyTransfers(),
		});

		expect(transition).toHaveBeenCalledOnce();
		expect(sourceFinalizations).toBe(1);
		expect(addCalendarSyncJob).not.toHaveBeenCalled();
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
	});

	it.each(
		(["legacy", "shadow", "ready", "canonical", "complete"] as const).flatMap(
			(mode) => [
				{ mode, actorState: "deactivated" as const, actorRows: [] },
				{
					mode,
					actorState: "changed" as const,
					actorRows: [
						{
							id: "different-employee",
							userId: "user-manager",
							organizationId: "org-1",
							isActive: true,
							user: { id: "user-manager" },
						},
					],
				},
				{
					mode,
					actorState: "duplicated" as const,
					actorRows: ["duplicate-1", "duplicate-2"].map((id) => ({
						id,
						userId: "user-manager",
						organizationId: "org-1",
						isActive: true,
						user: { id: "user-manager" },
					})),
				},
			],
		),
	)("rejects a $actorState transaction actor before $mode decision work", async ({
		mode,
		actorRows,
	}) => {
		const captureLegacyState = vi.fn();
		const processLegacy = vi.fn();
		const transition = vi.fn();
		const context = {
			dbService: {
				db: {
					query: {
						employee: {
							findMany: vi.fn().mockResolvedValue(actorRows),
						},
					},
				},
			},
		};

		await expect(
			executeAbsenceDecisionInTransaction({
				runtime: {
					repository: {
						withTransaction: async (operation) => operation(context as never),
					},
					transitionEngine: { executeInTransaction: transition },
				},
				organizationId: "org-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				absenceId: "absence-1",
				approvalRequestId:
					mode === "canonical" || mode === "complete"
						? "approval-target-1"
						: undefined,
				action: "approve",
				processLegacy,
				captureLegacyState,
				nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
				legacyEvidence: inactiveLegacyEvidence(),
				legacyTransferAuthority: noLegacyTransfers(),
			}),
		).rejects.toThrow(/active absence approval actor/i);
		expect(captureLegacyState).not.toHaveBeenCalled();
		expect(processLegacy).not.toHaveBeenCalled();
		expect(transition).not.toHaveBeenCalled();
	});

	it.each([
		"capture_after",
		"mirror",
	] as const)("rolls back shadow source state when %s fails", async (failurePoint) => {
		let committed = { sourceStatus: "pending", requestStatus: "pending" };
		let active = structuredClone(committed);
		let captureCount = 0;
		const mirrorLegacyToCanonical = vi.fn(async () => {
			if (failurePoint === "mirror") throw new Error("mirror failed");
			return {};
		});
		const observedRead = observedWorkflowRead({ version: 4 });
		const context = {
			dbService: {
				db: {
					execute: observedRead.execute,
					query: {
						approvalRequest: observedRead.pendingRequests,
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-manager" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								employeeId: "emp-requester",
								approvalWorkflowId: null,
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult("shadow")),
			},
			repository: { loadSnapshot: observedRead.loadSnapshot },
			compatibilityWriter: {
				withWriteGate() {
					return this;
				},
				mirrorLegacyToCanonical,
			},
		};
		const captureLegacyState = vi.fn(async () => {
			captureCount += 1;
			if (captureCount === 2 && failurePoint === "capture_after") {
				throw new Error("capture after failed");
			}
			return {
				organizationId: "org-1",
				source: {
					organizationId: "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "absence-1",
				},
				sourceSnapshot: { status: active.sourceStatus },
			};
		});
		const processLegacy = vi.fn(async () => {
			active.sourceStatus = "approved";
			active.requestStatus = "approved";
			return { absence: { id: "absence-1" } };
		});
		const withTransaction = async (operation) => {
			active = structuredClone(committed);
			try {
				const result = await operation(context);
				committed = structuredClone(active);
				return result;
			} finally {
				active = structuredClone(committed);
			}
		};

		await expect(
			executeAbsenceDecisionInTransaction({
				runtime: {
					repository: { withTransaction },
					transitionEngine: { executeInTransaction: vi.fn() },
				},
				organizationId: "org-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				absenceId: "absence-1",
				action: "approve",
				processLegacy,
				captureLegacyState,
				nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
				legacyEvidence: inactiveLegacyEvidence(),
				legacyTransferAuthority: noLegacyTransfers(),
			}),
		).rejects.toThrow(
			failurePoint === "mirror" ? "mirror failed" : "capture after failed",
		);
		expect(committed).toEqual({
			sourceStatus: "pending",
			requestStatus: "pending",
		});
		expect(addCalendarSyncJob).not.toHaveBeenCalled();
		expect(markEmployeeWorkBalanceDirty).not.toHaveBeenCalled();
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
	});

	it.each([
		"canonical",
		"complete",
	] as const)("rolls back %s engine source mutation without direct side effects", async (mode) => {
		let committed = { sourceStatus: "pending" };
		let active = structuredClone(committed);
		const context = {
			dbService: {
				db: {
					query: {
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-manager" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								approvalWorkflowId: "workflow-1",
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult(mode)),
			},
			repository: {
				loadSnapshot: vi.fn().mockResolvedValue({
					id: "workflow-1",
					organizationId: "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "absence-1",
					version: 4,
					stages: [
						{
							id: "stage-1",
							legacyApprovalRequestId: "approval-target-1",
							assignments: [{ id: "assignment-1" }],
						},
					],
				}),
			},
		};
		const withTransaction = async (operation) => {
			active = structuredClone(committed);
			try {
				const result = await operation(context);
				committed = structuredClone(active);
				return result;
			} finally {
				active = structuredClone(committed);
			}
		};
		const transition = vi.fn(async () => {
			active.sourceStatus = "approved";
			throw new Error("engine rollback");
		});

		await expect(
			executeAbsenceDecisionInTransaction({
				runtime: {
					repository: { withTransaction },
					transitionEngine: { executeInTransaction: transition },
				},
				organizationId: "org-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				absenceId: "absence-1",
				approvalRequestId: "approval-target-1",
				action: "approve",
				processLegacy: vi.fn(),
				captureLegacyState: vi.fn(),
				nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
				legacyEvidence: inactiveLegacyEvidence(),
				legacyTransferAuthority: noLegacyTransfers(),
			}),
		).rejects.toThrow("engine rollback");
		expect(committed.sourceStatus).toBe("pending");
		expect(addCalendarSyncJob).not.toHaveBeenCalled();
		expect(markEmployeeWorkBalanceDirty).not.toHaveBeenCalled();
		expect(onAbsenceRequestApproved).not.toHaveBeenCalled();
		expect(onAbsenceRequestRejected).not.toHaveBeenCalled();
	});

	it.each([
		"missing_target",
		"missing",
		"cross_org",
		"mismatched",
	] as const)("fails a canonical %s workflow link before decision or source mutation", async (linkState) => {
		const transition = vi.fn();
		const processLegacy = vi.fn();
		const context = {
			dbService: {
				db: {
					query: {
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-manager" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								approvalWorkflowId:
									linkState === "missing" ? null : "workflow-1",
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult("canonical")),
			},
			repository: {
				loadSnapshot: vi.fn().mockResolvedValue({
					id: "workflow-1",
					organizationId: linkState === "cross_org" ? "org-2" : "org-1",
					workflowType: "absence",
					sourceType: "absence_entry",
					sourceId: "foreign-absence",
					version: 4,
					stages: [],
				}),
			},
		};

		await expect(
			executeAbsenceDecisionInTransaction({
				runtime: {
					repository: {
						withTransaction: async (operation) => operation(context as never),
					},
					transitionEngine: { executeInTransaction: transition },
				},
				organizationId: "org-1",
				actorEmployeeId: "emp-manager",
				actorUserId: "user-manager",
				absenceId: "absence-1",
				approvalRequestId:
					linkState === "missing_target" ? undefined : "approval-target-1",
				action: "approve",
				processLegacy,
				captureLegacyState: vi.fn(),
				nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
				legacyEvidence: inactiveLegacyEvidence(),
				legacyTransferAuthority: noLegacyTransfers(),
			}),
		).rejects.toThrow(
			linkState === "missing_target" ? /decision target/i : /workflow link/i,
		);
		expect(transition).not.toHaveBeenCalled();
		expect(processLegacy).not.toHaveBeenCalled();
	});
});

describe("legacy absence decision evidence routing", () => {
	function legacyDecisionContext(mode: "legacy" | "shadow") {
		const events: string[] = [];
		const mirrored = {
			snapshot: { id: "workflow-1" },
			events: [{ id: "event-1" }],
		};
		const observedRead = observedWorkflowRead(
			mode === "shadow" ? { version: 4 } : null,
			"approval-1",
		);
		const context = {
			dbService: {
				db: {
					execute: observedRead.execute,
					query: {
						approvalRequest: observedRead.pendingRequests,
						employee: {
							findMany: vi.fn().mockResolvedValue([
								{
									id: "emp-manager",
									userId: "user-manager",
									organizationId: "org-1",
									isActive: true,
									user: { id: "user-manager" },
								},
							]),
						},
						absenceEntry: {
							findFirst: vi.fn().mockResolvedValue({
								id: "absence-1",
								organizationId: "org-1",
								employeeId: "emp-requester",
								approvalWorkflowId: null,
							}),
						},
					},
				},
			},
			writeGate: {
				acquire: vi.fn().mockResolvedValue(approvalWriteGateResult(mode)),
			},
			repository: { loadSnapshot: observedRead.loadSnapshot },
			compatibilityWriter: {
				withWriteGate() {
					return this;
				},
				mirrorLegacyToCanonical: vi.fn(async () => {
					events.push("mirror");
					return mirrored;
				}),
			},
		};
		let committed = { sourceStatus: "pending" };
		let active = structuredClone(committed);
		const withTransaction = async (
			operation: (value: typeof context) => Promise<unknown>,
		) => {
			active = structuredClone(committed);
			try {
				const result = await operation(context);
				committed = structuredClone(active);
				return result;
			} finally {
				active = structuredClone(committed);
			}
		};
		const plan = { revision: { id: "revision-1" }, before: {} };
		const legacyEvidence = {
			findReplay: vi.fn(async () => {
				events.push("replay-lookup");
				return null;
			}),
			prepare: vi.fn(async () => {
				events.push("prepare");
				return plan;
			}),
			record: vi.fn(async () => {
				events.push("record");
			}),
		};
		const input = {
			runtime: {
				repository: { withTransaction },
				transitionEngine: { executeInTransaction: vi.fn() },
			},
			organizationId: "org-1",
			actorEmployeeId: "emp-manager",
			actorUserId: "user-manager",
			absenceId: "absence-1",
			approvalRequestId: "approval-1",
			action: "reject" as const,
			reason: "Private medical detail",
			processLegacy: vi.fn(async () => {
				events.push("legacy-decision");
				active.sourceStatus = "rejected";
				return { absence: { id: "absence-1" } };
			}),
			captureLegacyState: vi.fn(async () => {
				events.push("capture");
				return {
					organizationId: "org-1",
					source: {
						organizationId: "org-1",
						workflowType: "absence",
						sourceType: "absence_entry",
						sourceId: "absence-1",
					},
				};
			}),
			nowInstant: () => parseInstant("2026-07-19T10:00:00Z"),
			legacyEvidence,
			legacyTransferAuthority: noLegacyTransfers(),
		};
		return {
			committed: () => committed,
			events,
			input,
			legacyEvidence,
			mirrored,
			plan,
		};
	}

	it("executes the shortcut guard on the borrowed transaction before a legacy absence mutation", async () => {
		const harness = legacyDecisionContext("legacy");
		const refusal = new Error("Shortcut became stale");
		const guard = vi.fn(async (database: unknown) => {
			expect(database).toHaveProperty("query.absenceEntry");
			throw refusal;
		});
		await expect(
			executeAbsenceDecisionInTransaction({
				...harness.input,
				shortcutGuard: guard,
			} as never),
		).rejects.toBe(refusal);
		expect(guard).toHaveBeenCalledOnce();
		expect(harness.input.processLegacy).not.toHaveBeenCalled();
		expect(harness.committed()).toEqual({ sourceStatus: "pending" });
	});
	it("checks the receipt, then fresh evidence, then commits the mutation, observation and evidence", async () => {
		const harness = legacyDecisionContext("shadow");

		const result = await executeAbsenceDecisionInTransaction(
			harness.input as never,
		);

		expect(harness.events).toEqual([
			"replay-lookup",
			"prepare",
			"capture",
			"legacy-decision",
			"capture",
			"mirror",
			"record",
		]);
		expect(harness.legacyEvidence.findReplay).toHaveBeenCalledWith(
			expect.anything(),
			{
				organizationId: "org-1",
				absenceId: "absence-1",
				approvalRequestId: "approval-1",
				action: "reject",
				reason: "Private medical detail",
				actor: { employeeId: "emp-manager", userId: "user-manager" },
			},
		);
		const [, plan, recorded] = harness.legacyEvidence.record.mock.calls[0] ?? [];
		expect(plan).toBe(harness.plan);
		expect(recorded).toMatchObject({
			approvalRequestId: "approval-1",
			observed: harness.mirrored,
			actor: { employeeId: "emp-manager", userId: "user-manager" },
		});
		// The unchanged legacy key, also used for the shadow observation.
		expect(recorded.idempotencyKey).toMatch(
			/^absence:absence-1:reject:4:[0-9a-f]{64}$/,
		);
		expect(recorded.idempotencyKey).not.toContain("Private");
		expect(result).toMatchObject({ mode: "shadow", replayed: null });
		expect(harness.committed()).toEqual({ sourceStatus: "rejected" });
	});

	it("replays an exact committed operation without mutating, observing or recording", async () => {
		const harness = legacyDecisionContext("legacy");
		const evidence = { id: "decision-1", operationKind: "command" };
		harness.legacyEvidence.findReplay.mockResolvedValueOnce(evidence as never);

		const result = await executeAbsenceDecisionInTransaction(
			harness.input as never,
		);

		expect(result).toMatchObject({
			mode: "legacy",
			domainResult: undefined,
			replayed: evidence,
		});
		expect(harness.input.processLegacy).not.toHaveBeenCalled();
		expect(harness.legacyEvidence.prepare).not.toHaveBeenCalled();
		expect(harness.legacyEvidence.record).not.toHaveBeenCalled();
		expect(harness.committed()).toEqual({ sourceStatus: "pending" });
	});

	it.each([
		"prepare",
		"record",
	] as const)("rolls the legacy decision back when evidence %s fails", async (failurePoint) => {
		const harness = legacyDecisionContext("legacy");
		harness.legacyEvidence[failurePoint].mockRejectedValueOnce(
			new ApprovalEvidenceError(
				failurePoint === "prepare" ? "material_change" : "evidence_incomplete",
			),
		);

		await expect(
			executeAbsenceDecisionInTransaction(harness.input as never),
		).rejects.toBeInstanceOf(ApprovalEvidenceError);
		expect(harness.committed()).toEqual({ sourceStatus: "pending" });
		expect(harness.input.processLegacy).toHaveBeenCalledTimes(
			failurePoint === "prepare" ? 0 : 1,
		);
	});

	it("skips evidence recording when the lifecycle has no revision and capture is inactive", async () => {
		const harness = legacyDecisionContext("legacy");
		harness.legacyEvidence.prepare.mockResolvedValueOnce(null as never);

		await executeAbsenceDecisionInTransaction(harness.input as never);

		expect(harness.legacyEvidence.record).not.toHaveBeenCalled();
		expect(harness.committed()).toEqual({ sourceStatus: "rejected" });
	});

	describe("after an escalation transfer", () => {
		function transferredTo(currentApproverEmployeeId: string | null) {
			return {
				findTransferredRequest: vi.fn(async () =>
					currentApproverEmployeeId === null
						? null
						: { approvalRequestId: "approval-1", currentApproverEmployeeId },
				),
			};
		}

		it("refuses the former approver with a reassigned outcome before any fresh check or mutation", async () => {
			const harness = legacyDecisionContext("shadow");
			const legacyTransferAuthority = transferredTo("emp-backup");
			const canManageOrganizationApproval = vi.fn(async () => false);

			await expect(
				executeAbsenceDecisionInTransaction({
					...harness.input,
					legacyTransferAuthority,
					canManageOrganizationApproval,
				} as never),
			).rejects.toBeInstanceOf(ApprovalAssignmentReassignedError);

			expect(legacyTransferAuthority.findTransferredRequest).toHaveBeenCalledWith(
				expect.anything(),
				{
					organizationId: "org-1",
					absenceId: "absence-1",
					approvalRequestId: "approval-1",
				},
			);
			expect(harness.events).toEqual(["replay-lookup"]);
			expect(harness.input.processLegacy).not.toHaveBeenCalled();
			expect(harness.committed()).toEqual({ sourceStatus: "pending" });
		});

		it("fails closed for a non-holder when no management check is supplied", async () => {
			const harness = legacyDecisionContext("legacy");

			await expect(
				executeAbsenceDecisionInTransaction({
					...harness.input,
					legacyTransferAuthority: transferredTo("emp-backup"),
				} as never),
			).rejects.toBeInstanceOf(ApprovalAssignmentReassignedError);
			expect(harness.input.processLegacy).not.toHaveBeenCalled();
		});

		it("lets the replacement decide the transferred request", async () => {
			const harness = legacyDecisionContext("legacy");
			const canManageOrganizationApproval = vi.fn(async () => false);

			await executeAbsenceDecisionInTransaction({
				...harness.input,
				legacyTransferAuthority: transferredTo("emp-manager"),
				canManageOrganizationApproval,
			} as never);

			expect(harness.committed()).toEqual({ sourceStatus: "rejected" });
			expect(canManageOrganizationApproval).not.toHaveBeenCalled();
		});

		it("keeps explicit organization approval management as a separate path", async () => {
			const harness = legacyDecisionContext("legacy");

			await executeAbsenceDecisionInTransaction({
				...harness.input,
				legacyTransferAuthority: transferredTo("emp-backup"),
				canManageOrganizationApproval: vi.fn(async () => true),
			} as never);

			expect(harness.committed()).toEqual({ sourceStatus: "rejected" });
		});

		it("leaves untransferred requests to the unchanged legacy authorization", async () => {
			const harness = legacyDecisionContext("legacy");
			const canManageOrganizationApproval = vi.fn(async () => false);

			await executeAbsenceDecisionInTransaction({
				...harness.input,
				legacyTransferAuthority: transferredTo(null),
				canManageOrganizationApproval,
			} as never);

			expect(harness.committed()).toEqual({ sourceStatus: "rejected" });
			expect(canManageOrganizationApproval).not.toHaveBeenCalled();
		});

		it("replays an exact committed decision before looking at the transfer", async () => {
			const harness = legacyDecisionContext("legacy");
			const legacyTransferAuthority = transferredTo("emp-backup");
			const evidence = { id: "decision-1", operationKind: "command" };
			harness.legacyEvidence.findReplay.mockResolvedValueOnce(evidence as never);

			const result = await executeAbsenceDecisionInTransaction({
				...harness.input,
				legacyTransferAuthority,
			} as never);

			expect(result).toMatchObject({ replayed: evidence });
			expect(legacyTransferAuthority.findTransferredRequest).not.toHaveBeenCalled();
		});
	});
});

describe("canonical absence fallback-manager authorization", () => {
	const workflow = {
		id: "workflow-1",
		organizationId: "org-1",
		currentStageOrder: 1,
		stages: [
			{
				id: "stage-1",
				sequence: 1,
				status: "pending",
				legacyApprovalRequestId: "approval-1",
				assignments: [{ id: "assignment-1" }],
			},
		],
	};
	const actor = {
		id: "manager-2",
		userId: "manager-user-2",
		organizationId: "org-1",
		user: {
			id: "manager-user-2",
			name: "Fallback Manager",
			email: "fallback@example.com",
			image: null,
		},
	};
	const command = {
		type: "approve" as const,
		stageId: "stage-1",
		assignmentId: "assignment-1",
	};

	it("allows a currently eligible fallback manager for the exact active request", async () => {
		isEligibleManagerForApprovalRequest.mockResolvedValueOnce(true);
		const db = { query: {} };
		const authorize = createAbsenceApprovalManagementAuthorization({
			currentEmployee: actor,
			canManageOrganizationApproval: async () => false,
		});

		await expect(
			authorize({
				dbService: { db },
				organizationId: "org-1",
				actorEmployeeId: "manager-2",
				workflow,
				command,
			} as never),
		).resolves.toBe(true);
		expect(isEligibleManagerForApprovalRequest).toHaveBeenCalledWith({
			db,
			approvalRequestId: "approval-1",
			managerEmployeeId: "manager-2",
			organizationId: "org-1",
		});
	});

	it.each([
		["stale eligibility", workflow, false],
		["cross organization", { ...workflow, organizationId: "org-2" }, true],
	] as const)("denies %s without global manage escalation", async (_label, candidate, eligible) => {
		isEligibleManagerForApprovalRequest.mockResolvedValueOnce(eligible);
		const authorize = createAbsenceApprovalManagementAuthorization({
			currentEmployee: actor,
			canManageOrganizationApproval: async () => false,
		});

		await expect(
			authorize({
				dbService: { db: { query: {} } },
				organizationId: "org-1",
				actorEmployeeId: "manager-2",
				workflow: candidate,
				command,
			} as never),
		).resolves.toBe(false);
	});

	const escalatedWorkflow = {
		...workflow,
		stages: [
			{
				...workflow.stages[0],
				assignments: [
					{
						id: "assignment-1",
						status: "cancelled",
						reassignedFromAssignmentId: null,
						reassignmentMetadata: null,
					},
					{
						id: "assignment-2",
						status: "pending",
						reassignedFromAssignmentId: "assignment-1",
						reassignmentMetadata: { kind: "escalation" },
					},
				],
			},
		],
	};
	const replacementCommand = { ...command, assignmentId: "assignment-2" };

	it("never lets eligible-manager status bypass an escalation replacement", async () => {
		isEligibleManagerForApprovalRequest.mockResolvedValue(true);
		const authorize = createAbsenceApprovalManagementAuthorization({
			currentEmployee: actor,
			canManageOrganizationApproval: async () => false,
		});

		await expect(
			authorize({
				dbService: { db: { query: {} } },
				organizationId: "org-1",
				actorEmployeeId: "manager-2",
				workflow: escalatedWorkflow,
				command: replacementCommand,
			} as never),
		).resolves.toBe(false);
		expect(isEligibleManagerForApprovalRequest).not.toHaveBeenCalled();
	});

	it("keeps explicit organization approval management distinct", async () => {
		const authorize = createAbsenceApprovalManagementAuthorization({
			currentEmployee: actor,
			canManageOrganizationApproval: async () => true,
		});

		await expect(
			authorize({
				dbService: { db: { query: {} } },
				organizationId: "org-1",
				actorEmployeeId: "manager-2",
				workflow: escalatedWorkflow,
				command: replacementCommand,
			} as never),
		).resolves.toBe(true);
	});
});

describe("bound legacy absence decisions", () => {
	it.each([
		["AuthorizationError", () => new AuthorizationError({ message: "Not the approver" })],
		["ConflictError", () => new ConflictError({ message: "Already decided", conflictType: "approval_decision" })],
	])(
		"reads a %s refusal as a stale card",
		async (_name, refusal) => {
			findCommittedInvocationDecision.mockRejectedValueOnce(refusal());

			const result = await decideBoundLegacyAbsenceInvocation({
				organizationId: "org-1",
				actorEmployeeId: "manager-1",
				actorUserId: "manager-user-1",
				bindingId: "binding-1",
				action: "approve",
				invocation: {
					identity: { provider: "telegram", invocationId: "update-1" },
					providerActorId: "provider-actor-1",
				} as never,
				database: {} as never,
			});

			expect(result).toEqual({ status: "review_required", reason: "stale" });
		},
	);
});
describe("authenticated absence decisions", () => {
	it("rejects with the typed authentication failure itself", async () => {
		const decision = executeAuthenticatedAbsenceDecision("absence-1", "approve");

		await expect(decision).rejects.toBeInstanceOf(AuthenticationError);
		await expect(decision).rejects.toMatchObject({ message: "Not authenticated" });
	});
});
