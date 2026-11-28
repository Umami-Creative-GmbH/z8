import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ApprovalPriority,
	ApprovalType,
	UnifiedApprovalItem,
} from "@/lib/approvals/domain/types";

const approvalQueryTestState = vi.hoisted(() => ({
	handlers: [] as Array<{
		type: ApprovalType;
		getApprovals: ReturnType<typeof vi.fn>;
		getCount: ReturnType<typeof vi.fn>;
	}>,
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/approvals/domain/registry", () => ({
	getAllApprovalHandlers: () => approvalQueryTestState.handlers,
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => approvalQueryTestState.logger,
}));

vi.mock("@/lib/effect/services/database.service", async () => {
	const { Context, Layer } = await import("effect");
	const DatabaseService = Context.Service<any>("DatabaseService");

	return {
		DatabaseService,
		DatabaseServiceLive: Layer.succeed(DatabaseService, DatabaseService.of({})),
	};
});

import {
	ApprovalQueryService,
	ApprovalQueryServiceLive,
} from "@/lib/approvals/application/approval-query.service";
import { type AnyAppError, DatabaseError } from "@/lib/effect/errors";
import { type DatabaseService, DatabaseServiceLive } from "@/lib/effect/services/database.service";

function createUnifiedApprovalItem(params: {
	id: string;
	approvalType: ApprovalType;
	createdAt: string;
	priority: ApprovalPriority;
	requesterId?: string;
	approverId?: string;
}): UnifiedApprovalItem {
	return {
		id: params.id,
		approvalType: params.approvalType,
		entityId: `${params.approvalType}-${params.id}`,
		typeName: params.approvalType,
		requester: {
			id: params.requesterId ?? "employee-1",
			userId: "user-1",
			name: "Casey Booker",
			email: "casey@example.com",
			image: null,
			teamId: "team-1",
		},
		approverId: params.approverId ?? "manager-1",
		organizationId: "org-1",
		status: "pending",
		createdAt: new Date(params.createdAt),
		resolvedAt: null,
		priority: params.priority,
		sla: {
			deadline: null,
			status: "on_time",
			hoursRemaining: null,
		},
		display: {
			title: params.approvalType,
			subtitle: params.id,
			summary: params.id,
		},
	};
}

async function runApprovalQuery<T>(
	effect: Effect.Effect<T, AnyAppError, ApprovalQueryService | DatabaseService>,
): Promise<T> {
	return Effect.runPromise(
		effect.pipe(Effect.provide(ApprovalQueryServiceLive), Effect.provide(DatabaseServiceLive)),
	);
}

describe("ApprovalQueryService", () => {
	beforeEach(() => {
		approvalQueryTestState.logger.error.mockClear();
	});

	it("returns mixed-type inbox results that include travel expense claims", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "absence-1",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "travel-1",
							approvalType: "travel_expense_claim",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "high",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.approvalType)).toEqual([
			"travel_expense_claim",
			"absence_entry",
		]);
		expect(result.total).toBe(2);
		expect(result.hasMore).toBe(false);
	});

	it("keeps the unfiltered inbox available when one approval handler fails", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "absence-1",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() =>
					Effect.fail(
						new DatabaseError({
							message: "Database query failed: batchGetTravelExpenseClaims",
							operation: "batchGetTravelExpenseClaims",
						}),
					),
				),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.approvalType)).toEqual(["absence_entry"]);
		expect(result.total).toBe(1);
	});

	it("keeps the unfiltered inbox available when an optional approval handler dies", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "absence-1",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() => Effect.die(new TypeError("Malformed approval row"))),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.approvalType)).toEqual(["absence_entry"]);
		expect(result.total).toBe(1);
	});

	it("logs a dying approval handler with its type instead of hiding it as no approvals", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() => Effect.succeed([])),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
			{
				type: "time_entry",
				getApprovals: vi.fn(() => Effect.die(new Error("Service not found: DatabaseService"))),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 10,
				});
			}),
		);

		expect(result.items).toEqual([]);
		expect(approvalQueryTestState.logger.error).toHaveBeenCalledTimes(1);
		expect(approvalQueryTestState.logger.error).toHaveBeenCalledWith(
			expect.objectContaining({
				approvalType: "time_entry",
				organizationId: "org-1",
				cause: expect.stringContaining("Service not found: DatabaseService"),
			}),
			expect.any(String),
		);
	});

	it("does not log typed approval handler failures as defects", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() =>
					Effect.fail(
						new DatabaseError({
							message: "Database query failed: batchGetTravelExpenseClaims",
							operation: "batchGetTravelExpenseClaims",
						}),
					),
				),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 10,
				});
			}),
		);

		expect(result.items).toEqual([]);
		expect(approvalQueryTestState.logger.error).not.toHaveBeenCalled();
	});

	it("keeps filtered inbox results available when one requested approval handler dies", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "absence-1",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() => Effect.die(new TypeError("Malformed approval row"))),
				getCount: vi.fn(() => Effect.succeed(0)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					types: ["absence_entry", "travel_expense_claim"],
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.approvalType)).toEqual(["absence_entry"]);
		expect(result.total).toBe(1);
	});

	it("returns zero-defaulted counts including travel expense claims", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() => Effect.succeed([])),
				getCount: vi.fn(() => Effect.succeed(3)),
			},
			{
				type: "time_entry",
				getApprovals: vi.fn(() => Effect.succeed([])),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
		];

		const counts = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getCounts("manager-1", "org-1");
			}),
		);

		expect(counts).toEqual({
			absence_entry: 3,
			absence_change_request: 0,
			time_entry: 1,
			shift_request: 0,
			travel_expense_claim: 0,
			travel_expense_report: 0,
			period_submission: 0,
			compliance_exception: 0,
			personal_details_change_request: 0,
		});
	});

	it("passes includeAllApprovers through while preserving requester filtering before pagination", async () => {
		const handlerGetApprovals = vi.fn(() =>
			Effect.succeed([
				createUnifiedApprovalItem({
					id: "approval-a",
					approvalType: "absence_entry",
					createdAt: "2026-04-11T09:00:00.000Z",
					priority: "normal",
					requesterId: "employee-1",
					approverId: "manager-1",
				}),
				createUnifiedApprovalItem({
					id: "approval-b",
					approvalType: "absence_entry",
					createdAt: "2026-04-12T09:00:00.000Z",
					priority: "normal",
					requesterId: "employee-2",
					approverId: "manager-2",
				}),
			]),
		);
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: handlerGetApprovals,
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "admin-1",
					organizationId: "org-1",
					status: "pending",
					requesterEmployeeIds: ["employee-1", "employee-2"],
					includeAllApprovers: true,
					limit: 1,
				});
			}),
		);

		expect(handlerGetApprovals).toHaveBeenCalledWith(
			expect.objectContaining({ includeAllApprovers: true }),
		);
		expect(result.total).toBe(2);
		expect(result.items).toHaveLength(1);
		expect(result.hasMore).toBe(true);
	});

	it("keeps directly assigned approvals when eligible requester visibility is present", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "assigned-directly",
							approvalType: "absence_entry",
							createdAt: "2026-04-12T09:00:00.000Z",
							priority: "normal",
							requesterId: "non-eligible-requester",
							approverId: "manager-1",
						}),
						createUnifiedApprovalItem({
							id: "eligible-requester",
							approvalType: "absence_entry",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "normal",
							requesterId: "eligible-requester",
							approverId: "manager-2",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					eligibleApprovalScopes: [
						{ requesterEmployeeId: "eligible-requester", eligibleApproverIds: ["manager-2"], },
					],
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.id)).toEqual([
			"assigned-directly",
			"eligible-requester",
		]);
		expect(result.total).toBe(2);
	});

	it("keeps directly assigned approvals when eligible requester visibility is empty", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "assigned-directly",
							approvalType: "absence_entry",
							createdAt: "2026-04-12T09:00:00.000Z",
							priority: "normal",
							requesterId: "non-eligible-requester",
							approverId: "manager-1",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					eligibleApprovalScopes: [],
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.id)).toEqual(["assigned-directly"]);
		expect(result.total).toBe(1);
	});

	it("keeps same-timestamp items reachable across cursor pages", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "approval-a",
							approvalType: "absence_entry",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "approval-b",
							approvalType: "travel_expense_claim",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "normal",
						}),
						createUnifiedApprovalItem({
							id: "approval-c",
							approvalType: "travel_expense_claim",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const firstPage = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 1,
				});
			}),
		);

		const secondPage = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					cursor: firstPage.nextCursor ?? undefined,
					limit: 2,
				});
			}),
		);

		expect(firstPage.nextCursor).toBeTruthy();
		expect(secondPage.items.map((item) => item.id)).toEqual(["approval-b", "approval-c"]);
	});

	it("keeps newer lower-priority items reachable after an older urgent cursor", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "urgent-older",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "urgent",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(1)),
			},
			{
				type: "travel_expense_claim",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "normal-newer",
							approvalType: "travel_expense_claim",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "normal",
						}),
						createUnifiedApprovalItem({
							id: "low-newer",
							approvalType: "travel_expense_claim",
							createdAt: "2026-04-12T09:00:00.000Z",
							priority: "low",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const firstPage = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					limit: 1,
				});
			}),
		);

		const secondPage = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					cursor: firstPage.nextCursor ?? undefined,
					limit: 2,
				});
			}),
		);

		expect(firstPage.items.map((item) => item.id)).toEqual(["urgent-older"]);
		expect(secondPage.items.map((item) => item.id)).toEqual(["normal-newer", "low-newer"]);
	});

	it("continues correctly from legacy ISO cursors without skipping higher-priority items", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "urgent-same-time",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "urgent",
						}),
						createUnifiedApprovalItem({
							id: "normal-same-time",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
						}),
						createUnifiedApprovalItem({
							id: "older-low",
							approvalType: "absence_entry",
							createdAt: "2026-04-09T09:00:00.000Z",
							priority: "low",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(3)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					cursor: "2026-04-10T09:00:00.000Z",
					limit: 10,
				});
			}),
		);

		expect(result.items.map((item) => item.id)).toEqual([
			"urgent-same-time",
			"normal-same-time",
			"older-low",
		]);
	});

	it("filters requester employee IDs before pagination", async () => {
		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() =>
					Effect.succeed([
						createUnifiedApprovalItem({
							id: "out-of-scope-urgent",
							approvalType: "absence_entry",
							createdAt: "2026-04-11T09:00:00.000Z",
							priority: "urgent",
							requesterId: "employee-out",
						}),
						createUnifiedApprovalItem({
							id: "in-scope-normal",
							approvalType: "absence_entry",
							createdAt: "2026-04-10T09:00:00.000Z",
							priority: "normal",
							requesterId: "employee-in",
						}),
					]),
				),
				getCount: vi.fn(() => Effect.succeed(2)),
			},
		];

		const result = await runApprovalQuery(
			Effect.gen(function* () {
				const service = yield* ApprovalQueryService;
				return yield* service.getApprovals({
					approverId: "manager-1",
					organizationId: "org-1",
					status: "pending",
					requesterEmployeeIds: ["employee-in"],
					limit: 1,
				});
			}),
		);

		expect(result.items.map((item) => item.id)).toEqual(["in-scope-normal"]);
		expect(result.total).toBe(1);
		expect(result.hasMore).toBe(false);
	});

	it("keeps older approvals reachable when paging deep into a single busy handler", async () => {
		const sameHandlerItems = Array.from({ length: 10 }, (_, index) =>
			createUnifiedApprovalItem({
				id: `approval-${index + 1}`,
				approvalType: "absence_entry",
				createdAt: `2026-04-${String(20 - index).padStart(2, "0")}T09:00:00.000Z`,
				priority: "normal",
			}),
		);

		approvalQueryTestState.handlers = [
			{
				type: "absence_entry",
				getApprovals: vi.fn(() => Effect.succeed(sameHandlerItems)),
				getCount: vi.fn(() => Effect.succeed(sameHandlerItems.length)),
			},
		];

		const collectedIds: string[] = [];
		let cursor: string | undefined;

		for (let page = 0; page < 5; page += 1) {
			const result = await runApprovalQuery(
				Effect.gen(function* () {
					const service = yield* ApprovalQueryService;
					return yield* service.getApprovals({
						approverId: "manager-1",
						organizationId: "org-1",
						status: "pending",
						cursor,
						limit: 2,
					});
				}),
			);

			collectedIds.push(...result.items.map((item) => item.id));
			cursor = result.nextCursor ?? undefined;
		}

		expect(collectedIds).toEqual(sameHandlerItems.map((item) => item.id));
	});
});
