import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
	approvalRequests: vi.fn(),
	ownTimeCorrections: vi.fn(),
	absenceEntries: vi.fn(),
	travelExpenseClaims: vi.fn(),
	travelExpenseReports: vi.fn(),
	reportItems: vi.fn(),
	reportCycleClosures: vi.fn(),
	reportAdjustments: vi.fn(),
	complianceExceptions: vi.fn(),
	organizationReads: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({
	and: vi.fn((...conditions: unknown[]) => ({ type: "and", conditions })),
	asc: vi.fn((column: unknown) => ({ direction: "asc", column })),
	desc: vi.fn((column: unknown) => ({ direction: "desc", column })),
	eq: vi.fn((left: unknown, right: unknown) => ({ op: "eq", left, right })),
	gte: vi.fn((left: unknown, right: unknown) => ({ op: "gte", left, right })),
	ne: vi.fn((left: unknown, right: unknown) => ({ op: "ne", left, right })),
	isNull: vi.fn((column: unknown) => ({ op: "isNull", column })),
	or: vi.fn((...conditions: unknown[]) => ({ type: "or", conditions })),
	inArray: vi.fn((left: unknown, right: unknown) => ({
		op: "inArray",
		left,
		right,
	})),
}));

vi.mock("@/db", () => ({
	db: {
		// The two ways the organization (and its time zone) could be read; the loader must not.
		select: dbMocks.organizationReads,
		query: {
			organization: { findFirst: dbMocks.organizationReads },
			approvalRequest: { findMany: dbMocks.approvalRequests },
			absenceEntry: { findMany: dbMocks.absenceEntries },
			travelExpenseClaim: { findMany: dbMocks.travelExpenseClaims },
			travelExpenseReport: { findMany: dbMocks.travelExpenseReports },
			travelExpenseReportItem: { findMany: dbMocks.reportItems },
			travelExpenseReportCycleClosure: { findMany: dbMocks.reportCycleClosures },
			travelExpenseReportAdjustment: { findMany: dbMocks.reportAdjustments },
			complianceException: { findMany: dbMocks.complianceExceptions },
		},
	},
}));

// Time corrections are listed by Approvals (#2237), tested there against PostgreSQL.
vi.mock("@/lib/approvals/server/own-time-corrections", () => ({
	listOwnTimeCorrections: dbMocks.ownTimeCorrections,
	findOwnPendingTimeCorrections: vi.fn(),
}));
vi.mock("@/db/auth-schema", () => ({ member: {} }));

vi.mock("@/db/schema", () => ({
	absenceEntry: {
		createdAt: "absenceEntry.createdAt",
		employeeId: "absenceEntry.employeeId",
		organizationId: "absenceEntry.organizationId",
	},
	approvalRequest: {
		createdAt: "approvalRequest.createdAt",
		entityId: "approvalRequest.entityId",
		status: "approvalRequest.status",
		entityType: "approvalRequest.entityType",
		organizationId: "approvalRequest.organizationId",
		requestedBy: "approvalRequest.requestedBy",
	},
	travelExpenseClaim: {
		createdAt: "travelExpenseClaim.createdAt",
		employeeId: "travelExpenseClaim.employeeId",
		organizationId: "travelExpenseClaim.organizationId",
		status: "travelExpenseClaim.status",
	},
	travelExpenseDecisionLog: {
		createdAt: "travelExpenseDecisionLog.createdAt",
	},
	travelExpenseReport: {
		id: "travelExpenseReport.id",
		createdAt: "travelExpenseReport.createdAt",
		employeeId: "travelExpenseReport.employeeId",
		organizationId: "travelExpenseReport.organizationId",
		status: "travelExpenseReport.status",
	},
	travelExpenseReportItem: {
		organizationId: "travelExpenseReportItem.organizationId",
		reportId: "travelExpenseReportItem.reportId",
		position: "travelExpenseReportItem.position",
	},
	travelExpenseReportCycleClosure: {
		organizationId: "travelExpenseReportCycleClosure.organizationId",
		reportId: "travelExpenseReportCycleClosure.reportId",
		kind: "travelExpenseReportCycleClosure.kind",
	},
	travelExpenseReportAdjustment: {
		organizationId: "travelExpenseReportAdjustment.organizationId",
		reportId: "travelExpenseReportAdjustment.reportId",
	},
	complianceException: {
		createdAt: "complianceException.createdAt",
		employeeId: "complianceException.employeeId",
		organizationId: "complianceException.organizationId",
	},
}));

import { getSelfServiceRequests as loadSelfServiceRequests } from "../get-self-service-requests";

/** The loader as a viewer in Europe/Berlin calls it, unless a test names the viewer's zone. */
function getSelfServiceRequests(
	input: Omit<Parameters<typeof loadSelfServiceRequests>[0], "timeZone"> & { timeZone?: string },
) {
	return loadSelfServiceRequests({ timeZone: "Europe/Berlin", ...input });
}

function absence(overrides: Record<string, unknown> = {}) {
	return {
		id: "absence-1",
		employeeId: "employee-1",
		organizationId: "org-1",
		status: "rejected",
		startDate: "2026-04-20",
		endDate: "2026-04-21",
		rejectionReason: "Coverage needed",
		approvedAt: new Date("2026-04-22T10:00:00.000Z"),
		createdAt: new Date("2026-04-18T09:00:00.000Z"),
		updatedAt: new Date("2026-04-22T10:00:00.000Z"),
		category: { name: "Vacation", type: "vacation", color: null },
		...overrides,
	};
}

function travelExpense(overrides: Record<string, unknown> = {}) {
	return {
		id: "claim-1",
		employeeId: "employee-1",
		organizationId: "org-1",
		type: "receipt",
		status: "approved",
		tripStart: new Date("2026-04-14T00:00:00.000Z"),
		tripEnd: new Date("2026-04-15T00:00:00.000Z"),
		destinationCity: "Berlin",
		destinationCountry: "DE",
		calculatedAmount: "42.50",
		calculatedCurrency: "EUR",
		submittedAt: new Date("2026-04-16T08:00:00.000Z"),
		decidedAt: new Date("2026-04-17T08:00:00.000Z"),
		createdAt: new Date("2026-04-16T07:00:00.000Z"),
		decisionLogs: [],
		...overrides,
	};
}

function expenseReport(overrides: Record<string, unknown> = {}) {
	return {
		id: "report-1",
		organizationId: "org-1",
		employeeId: "employee-1",
		kind: "trip",
		status: "submitted",
		reimbursementCurrency: "EUR",
		tripPurpose: "Customer workshop",
		tripStartDate: "2026-04-20",
		tripEndDate: "2026-04-22",
		submissionCount: 1,
		submittedAt: new Date("2026-04-23T08:00:00.000Z"),
		decidedAt: null,
		createdAt: new Date("2026-04-19T08:00:00.000Z"),
		...overrides,
	};
}

/** Answers approval request reads by the entity type the query asks for. */
function approvalRequestsByEntityType(rows: Record<string, unknown[]>) {
	dbMocks.approvalRequests.mockImplementation(async (query: { where?: unknown }) => {
		const conditions = (query.where as { conditions?: Array<{ left?: unknown; right?: unknown }> })
			?.conditions;
		const entityType = conditions?.find(
			(condition) => condition?.left === "approvalRequest.entityType",
		)?.right;
		return rows[String(entityType)] ?? [];
	});
}

function expectWhereConditions(
	mock: ReturnType<typeof vi.fn>,
	conditions: Array<{ left: unknown; right: unknown; op?: "eq" | "ne" }>,
) {
	const queryArgs = mock.mock.calls[0]?.[0];

	expect(queryArgs?.where).toMatchObject({
		type: "and",
		conditions: expect.arrayContaining(
			conditions.map(({ op = "eq", ...condition }) =>
				expect.objectContaining({ op, ...condition }),
			),
		),
	});
}

describe("getSelfServiceRequests", () => {
	beforeEach(() => {
		dbMocks.approvalRequests.mockReset();
		dbMocks.ownTimeCorrections.mockReset();
		dbMocks.absenceEntries.mockReset();
		dbMocks.travelExpenseClaims.mockReset();
		dbMocks.travelExpenseReports.mockReset();
		dbMocks.reportItems.mockReset();
		dbMocks.reportCycleClosures.mockReset();
		dbMocks.reportAdjustments.mockReset();
		dbMocks.complianceExceptions.mockReset();
		dbMocks.organizationReads.mockReset();
		dbMocks.travelExpenseReports.mockResolvedValue([]);
		dbMocks.reportItems.mockResolvedValue([]);
		dbMocks.reportCycleClosures.mockResolvedValue([]);
		dbMocks.reportAdjustments.mockResolvedValue([]);
		dbMocks.complianceExceptions.mockResolvedValue([]);
		dbMocks.approvalRequests.mockResolvedValue([]);
		dbMocks.ownTimeCorrections.mockResolvedValue([
			{
				sourceType: "time_correction",
				id: "approval-time-1",
				status: "pending",
				submittedAt: "2026-04-25T08:00:00Z",
				resolvedAt: null,
				decisionReason: null,
				actions: ["cancel", "view"],
				href: "/time-tracking",
				facts: { workPeriodId: "period-1" },
			},
		]);
		dbMocks.absenceEntries.mockResolvedValue([absence()]);
		dbMocks.travelExpenseClaims.mockResolvedValue([travelExpense()]);
	});

	it("maps mixed request sources into one employee-scoped result", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items).toHaveLength(3);
		expect(result.items.map((item) => item.sourceType)).toEqual([
			"absence",
			"time_correction",
			"travel_expense",
		]);
		// The rejected absence needs a fix: it counts there, never again as a recent decision.
		expect(result.counts).toEqual({
			pending: 1,
			requiredFixes: 1,
			recentDecisions: 1,
			total: 3,
		});
		expect(result.sourceErrors).toEqual([]);
		expect(result.items.find((item) => item.sourceType === "time_correction")).toMatchObject({
			id: "approval-time-1",
			sourceId: "period-1",
			availableActions: ["cancel", "view"],
		});

		expectWhereConditions(dbMocks.absenceEntries, [
			{ left: "absenceEntry.organizationId", right: "org-1" },
			{ left: "absenceEntry.employeeId", right: "employee-1" },
		]);
		expect(dbMocks.absenceEntries).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
		expectWhereConditions(dbMocks.travelExpenseClaims, [
			{ left: "travelExpenseClaim.organizationId", right: "org-1" },
			{ left: "travelExpenseClaim.employeeId", right: "employee-1" },
			{ left: "travelExpenseClaim.status", right: "draft", op: "ne" },
		]);
		expect(dbMocks.travelExpenseClaims).toHaveBeenCalledWith(
			expect.objectContaining({ limit: 100 }),
		);
	});

	it("excludes draft travel expenses from result items and counts", async () => {
		dbMocks.travelExpenseClaims.mockResolvedValue([
			travelExpense({ id: "draft-claim", status: "draft" }),
			travelExpense({
				id: "submitted-claim",
				status: "submitted",
				decidedAt: null,
			}),
		]);

		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items.map((item) => item.sourceId)).toEqual([
			"absence-1",
			"period-1",
			"submitted-claim",
		]);
		expect(result.counts).toEqual({
			pending: 2,
			requiredFixes: 1,
			recentDecisions: 0,
			total: 3,
		});
	});

	it("uses updatedAt as rejected absence resolvedAt when approvedAt is missing", async () => {
		const updatedAt = new Date("2026-04-23T11:00:00.000Z");
		dbMocks.absenceEntries.mockResolvedValue([
			absence({ approvedAt: null, updatedAt }),
			absence({ id: "pending-absence", status: "pending", approvedAt: null }),
		]);

		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items.find((item) => item.sourceId === "absence-1")?.resolvedAt).toEqual(
			updatedAt,
		);
		expect(result.items.find((item) => item.sourceId === "pending-absence")?.resolvedAt).toBeNull();
	});

	it("filters by status, source type, and search text", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
			filters: {
				status: "rejected",
				sourceType: "absence",
				search: "coverage",
			},
		});

		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			sourceType: "absence",
			status: "rejected",
		});
	});

	it("excludes decisions outside the 30 day recent window from recent decision count", async () => {
		dbMocks.absenceEntries.mockResolvedValue([
			absence({ status: "approved", rejectionReason: null }),
		]);
		dbMocks.travelExpenseClaims.mockResolvedValue([
			travelExpense({ decidedAt: new Date("2026-02-01T08:00:00.000Z") }),
		]);

		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.counts.recentDecisions).toBe(1);
	});

	describe("expense reports (#1979)", () => {
		beforeEach(() => {
			dbMocks.absenceEntries.mockResolvedValue([]);
			dbMocks.travelExpenseClaims.mockResolvedValue([]);
		});

		it("lists the employee's submitted, returned, approved and rejected reports, never drafts", async () => {
			approvalRequestsByEntityType({
				travel_expense_report: [
					{
						id: "request-rejected",
						organizationId: "org-1",
						entityType: "travel_expense_report",
						entityId: "report-rejected",
						status: "rejected",
						rejectionReason: "Not a business trip",
						createdAt: new Date("2026-04-24T08:00:00.000Z"),
					},
				],
			});
			dbMocks.travelExpenseReports.mockResolvedValue([
				expenseReport({
					id: "report-draft",
					status: "draft",
					submittedAt: null,
					submissionCount: 0,
				}),
				expenseReport({ id: "report-submitted" }),
				expenseReport({
					id: "report-returned",
					status: "returned",
					submissionCount: 2,
					decidedAt: new Date("2026-04-25T08:00:00.000Z"),
				}),
				expenseReport({
					id: "report-approved",
					status: "approved",
					kind: "standalone",
					tripPurpose: null,
					tripStartDate: null,
					tripEndDate: null,
					decidedAt: new Date("2026-04-26T08:00:00.000Z"),
				}),
				expenseReport({
					id: "report-rejected",
					status: "rejected",
					decidedAt: new Date("2026-04-27T08:00:00.000Z"),
				}),
			]);
			dbMocks.reportCycleClosures.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-returned",
					submissionCycle: 1,
					kind: "returned",
					note: "Earlier return note",
				},
				{
					organizationId: "org-1",
					reportId: "report-returned",
					submissionCycle: 2,
					kind: "returned",
					note: "Add the hotel receipt",
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
			});
			const reports = result.items.filter((item) => item.sourceType === "travel_expense_report");

			expect(reports.map((item) => item.sourceId).sort()).toEqual([
				"report-approved",
				"report-rejected",
				"report-returned",
				"report-submitted",
			]);
			expect(reports.find((item) => item.sourceId === "report-submitted")).toMatchObject({
				id: "travel_expense_report:report-submitted",
				status: "pending",
				resolvedAt: null,
				availableActions: ["view"],
				sourceHref: "/travel-expenses/reports/report-submitted",
				title: "Customer workshop",
				subtitle: "2026-04-20 to 2026-04-22",
			});
			expect(reports.find((item) => item.sourceId === "report-returned")).toMatchObject({
				status: "returned",
				decisionReason: "Add the hotel receipt",
				availableActions: ["fix", "view"],
				sourceHref: "/travel-expenses/reports/report-returned",
			});
			expect(reports.find((item) => item.sourceId === "report-approved")).toMatchObject({
				status: "approved",
				decisionReason: null,
				availableActions: ["view"],
				subtitle: "",
			});
			expect(reports.find((item) => item.sourceId === "report-rejected")).toMatchObject({
				status: "rejected",
				decisionReason: "Not a business trip",
				availableActions: ["view"],
				sourceHref: "/travel-expenses/reports/report-rejected",
			});
			expect(result.counts).toEqual({
				pending: 2,
				requiredFixes: 1,
				recentDecisions: 2,
				total: 5,
			});
			expectWhereConditions(dbMocks.travelExpenseReports, [
				{ left: "travelExpenseReport.organizationId", right: "org-1" },
				{ left: "travelExpenseReport.employeeId", right: "employee-1" },
				{ left: "travelExpenseReport.status", right: "draft", op: "ne" },
			]);
		});

		it("names each report by its trip purpose, or its expense's description or route", async () => {
			dbMocks.travelExpenseReports.mockResolvedValue([
				expenseReport({ id: "report-trip" }),
				...["report-receipt", "report-mileage", "report-empty"].map((id) =>
					expenseReport({
						id,
						kind: "standalone",
						tripPurpose: null,
						tripStartDate: null,
						tripEndDate: null,
					}),
				),
			]);
			dbMocks.reportItems.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-receipt",
					position: 0,
					type: "receipt",
					description: "Hotel Hamburg",
					mileageRoute: null,
				},
				{
					organizationId: "org-1",
					reportId: "report-mileage",
					position: 0,
					type: "mileage",
					description: null,
					mileageRoute: "Office – Customer",
				},
				// Another organization's item never names a report.
				{
					organizationId: "org-2",
					reportId: "report-empty",
					position: 0,
					type: "receipt",
					description: "Foreign",
					mileageRoute: null,
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				sources: ["travel_expense_report"],
			});
			const bySource = new Map(result.items.map((item) => [item.sourceId, item]));

			expect(bySource.get("report-trip")).toMatchObject({
				title: "Customer workshop",
				subtitle: "2026-04-20 to 2026-04-22",
				details: { kind: "expense_report", reportKind: "trip", itemType: null },
			});
			expect(bySource.get("report-receipt")).toMatchObject({
				title: "Hotel Hamburg",
				subtitle: "",
				details: { kind: "expense_report", reportKind: "standalone", itemType: "receipt" },
			});
			expect(bySource.get("report-mileage")).toMatchObject({
				title: "Office – Customer",
				details: { kind: "expense_report", reportKind: "standalone", itemType: "mileage" },
			});
			expect(bySource.get("report-empty")).toMatchObject({
				title: "",
				details: { kind: "expense_report", reportKind: "standalone", itemType: null },
			});
			expectWhereConditions(dbMocks.reportItems, [
				{ left: "travelExpenseReportItem.organizationId", right: "org-1" },
			]);
		});

		it("marks an adjustment report with the report it adjusts, named as that report is", async () => {
			dbMocks.travelExpenseReports.mockImplementation(async (query: { where?: unknown }) => {
				const conditions = (query.where as { conditions?: Array<{ op?: string; left?: unknown }> })
					?.conditions;
				// Originals beyond the listed reports are read by id, still the employee's own.
				if (conditions?.some((condition) => condition?.left === "travelExpenseReport.id")) {
					return [
						expenseReport({
							id: "report-older-original",
							status: "approved",
							kind: "standalone",
							tripPurpose: null,
							tripStartDate: null,
							tripEndDate: null,
						}),
					];
				}
				return [
					// Adjustments copy their original's purpose and dates.
					expenseReport({ id: "report-adjustment" }),
					expenseReport({ id: "report-original", status: "approved" }),
					expenseReport({
						id: "report-older-adjustment",
						kind: "standalone",
						tripPurpose: null,
						tripStartDate: null,
						tripEndDate: null,
					}),
				];
			});
			dbMocks.reportItems.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-older-original",
					position: 0,
					type: "receipt",
					description: "Hotel Hamburg",
					mileageRoute: null,
				},
			]);
			dbMocks.reportAdjustments.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-adjustment",
					originalReportId: "report-original",
				},
				{
					organizationId: "org-1",
					reportId: "report-older-adjustment",
					originalReportId: "report-older-original",
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				sources: ["travel_expense_report"],
			});
			const byId = new Map(result.items.map((item) => [item.sourceId, item]));

			expect(byId.get("report-adjustment")?.details).toEqual({
				kind: "expense_report",
				reportKind: "trip",
				itemType: null,
				adjustmentOf: { reportId: "report-original", title: "Customer workshop" },
			});
			expect(byId.get("report-older-adjustment")?.details).toMatchObject({
				adjustmentOf: { reportId: "report-older-original", title: "Hotel Hamburg" },
			});
			expect(byId.get("report-original")?.details).toEqual({
				kind: "expense_report",
				reportKind: "trip",
				itemType: null,
			});
			expect(result.items.map((item) => item.sourceId)).not.toContain("report-older-original");
			expectWhereConditions(dbMocks.reportAdjustments, [
				{ left: "travelExpenseReportAdjustment.organizationId", right: "org-1" },
			]);
		});

		it("marks an adjustment whose original cannot be read as adjusting an untitled report", async () => {
			dbMocks.travelExpenseReports.mockImplementation(async (query: { where?: unknown }) => {
				const conditions = (query.where as { conditions?: Array<{ left?: unknown }> })?.conditions;
				if (conditions?.some((condition) => condition?.left === "travelExpenseReport.id")) {
					return [];
				}
				return [expenseReport({ id: "report-adjustment" })];
			});
			dbMocks.reportAdjustments.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-adjustment",
					originalReportId: "report-gone",
				},
				// Another organization's link never marks a report.
				{
					organizationId: "org-2",
					reportId: "report-adjustment",
					originalReportId: "report-foreign",
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				sources: ["travel_expense_report"],
			});

			expect(result.items[0]?.details).toMatchObject({
				adjustmentOf: { reportId: "report-gone", title: null },
			});
		});

		it("shows the reopen reason on a report reopened from approved", async () => {
			dbMocks.travelExpenseReports.mockResolvedValue([
				expenseReport({
					id: "report-reopened",
					status: "returned",
					decidedAt: new Date("2026-04-25T08:00:00.000Z"),
				}),
			]);
			dbMocks.reportCycleClosures.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-reopened",
					submissionCycle: 1,
					kind: "reopened",
					note: "The hotel invoice shows the wrong dates",
					approvalRequestId: "request-reopened",
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				sources: ["travel_expense_report"],
			});

			expect(result.items).toEqual([
				expect.objectContaining({
					sourceId: "report-reopened",
					status: "returned",
					decisionReason: "The hotel invoice shows the wrong dates",
					availableActions: ["fix", "view"],
				}),
			]);
		});

		it("never shows an earlier cycle's return note as the reason of a final rejection", async () => {
			approvalRequestsByEntityType({
				travel_expense_report: [
					{
						id: "request-final",
						organizationId: "org-1",
						entityType: "travel_expense_report",
						entityId: "report-rejected",
						status: "rejected",
						rejectionReason: null,
						createdAt: new Date("2026-04-26T08:00:00.000Z"),
					},
					{
						id: "request-returned",
						organizationId: "org-1",
						entityType: "travel_expense_report",
						entityId: "report-rejected",
						status: "rejected",
						rejectionReason: "Add the hotel receipt",
						createdAt: new Date("2026-04-23T08:00:00.000Z"),
					},
				],
			});
			dbMocks.travelExpenseReports.mockResolvedValue([
				expenseReport({
					id: "report-rejected",
					status: "rejected",
					submissionCount: 2,
					decidedAt: new Date("2026-04-27T08:00:00.000Z"),
				}),
			]);
			dbMocks.reportCycleClosures.mockResolvedValue([
				{
					organizationId: "org-1",
					reportId: "report-rejected",
					submissionCycle: 1,
					kind: "returned",
					note: "Add the hotel receipt",
					approvalRequestId: "request-returned",
				},
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				sources: ["travel_expense_report"],
			});

			expect(result.items).toEqual([
				expect.objectContaining({
					sourceId: "report-rejected",
					status: "rejected",
					decisionReason: null,
				}),
			]);
		});

		it("files returned reports under the returned status filter", async () => {
			dbMocks.travelExpenseReports.mockResolvedValue([
				expenseReport({ id: "report-submitted" }),
				expenseReport({
					id: "report-returned",
					status: "returned",
					decidedAt: new Date("2026-04-25T08:00:00.000Z"),
				}),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				filters: { status: "returned" },
			});

			expect(result.items.map((item) => item.sourceId)).toEqual(["report-returned"]);
		});

		it("links earlier claims to their own detail page", async () => {
			dbMocks.travelExpenseClaims.mockResolvedValue([travelExpense()]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
			});

			expect(result.items.find((item) => item.sourceType === "travel_expense")?.sourceHref).toBe(
				"/travel-expenses/claim-1",
			);
		});

		it("treats a rejected earlier claim as a final decision to view, never a fix", async () => {
			dbMocks.travelExpenseClaims.mockResolvedValue([
				travelExpense({
					id: "claim-rejected",
					status: "rejected",
					decidedAt: new Date("2026-04-27T08:00:00.000Z"),
					decisionLogs: [
						{ reason: "Missing receipt", comment: null, createdAt: new Date("2026-04-27") },
					],
				}),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
				sources: ["travel_expense"],
			});

			expect(result.items).toEqual([
				expect.objectContaining({
					sourceId: "claim-rejected",
					status: "rejected",
					decisionReason: "Missing receipt",
					availableActions: ["view"],
					sourceHref: "/travel-expenses/claim-rejected",
					details: { kind: "earlier_claim", claimType: travelExpense().type },
				}),
			]);
			expect(result.counts).toEqual({
				pending: 0,
				requiredFixes: 0,
				recentDecisions: 1,
				total: 1,
			});
		});

		it("sorts a final rejection with the decided items, below open work", async () => {
			dbMocks.travelExpenseClaims.mockResolvedValue([
				travelExpense({
					id: "claim-rejected",
					status: "rejected",
					decidedAt: new Date("2026-04-27T08:00:00.000Z"),
				}),
				travelExpense({ id: "claim-pending", status: "pending", decidedAt: null }),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
				sources: ["travel_expense"],
			});

			expect(result.items.map((item) => [item.sourceId, item.status])).toEqual([
				["claim-pending", "pending"],
				["claim-rejected", "rejected"],
			]);
		});

		it("reports an expense report source failure without losing other requests", async () => {
			dbMocks.travelExpenseReports.mockRejectedValue(new Error("database unavailable"));

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
			});

			expect(result.items.map((item) => item.sourceType)).toEqual(["time_correction"]);
			expect(result.sourceErrors).toEqual([
				{
					sourceType: "travel_expense_report",
					message: "Expense reports could not be loaded.",
				},
			]);
		});
	});

	describe("compliance exceptions (#1979)", () => {
		function exception(overrides: Record<string, unknown> = {}) {
			return {
				id: "exception-1",
				organizationId: "org-1",
				employeeId: "employee-1",
				exceptionType: "overtime_daily",
				status: "pending",
				reason: "Release night",
				plannedDurationMinutes: 90,
				validFrom: new Date("2026-04-28T06:00:00.000Z"),
				validUntil: new Date("2026-04-29T06:00:00.000Z"),
				approvedAt: null,
				rejectedAt: null,
				rejectionReason: null,
				createdAt: new Date("2026-04-26T18:00:00.000Z"),
				...overrides,
			};
		}

		beforeEach(() => {
			dbMocks.ownTimeCorrections.mockResolvedValue([]);
			dbMocks.absenceEntries.mockResolvedValue([]);
			dbMocks.travelExpenseClaims.mockResolvedValue([]);
		});

		it("lists the employee's exceptions as view-only requests with their window", async () => {
			dbMocks.complianceExceptions.mockResolvedValue([
				exception(),
				exception({
					id: "exception-approved",
					exceptionType: "rest_period",
					status: "approved",
					plannedDurationMinutes: null,
					approvedAt: new Date("2026-04-26T19:00:00.000Z"),
				}),
				exception({
					id: "exception-used",
					status: "used",
					approvedAt: new Date("2026-04-25T19:00:00.000Z"),
				}),
				exception({
					id: "exception-rejected",
					status: "rejected",
					rejectedAt: new Date("2026-04-26T20:00:00.000Z"),
					rejectionReason: "Team is fully staffed",
				}),
				exception({ id: "exception-expired", status: "expired" }),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
			});

			expect(result.items.find((item) => item.sourceId === "exception-1")).toEqual({
				id: "compliance_exception:exception-1",
				sourceType: "compliance_exception",
				sourceId: "exception-1",
				organizationId: "org-1",
				employeeId: "employee-1",
				status: "pending",
				submittedAt: new Date("2026-04-26T18:00:00.000Z"),
				resolvedAt: null,
				title: "overtime_daily",
				subtitle: "",
				decisionReason: null,
				availableActions: ["view"],
				sourceHref: "/time-tracking",
				details: {
					kind: "compliance_exception",
					exceptionType: "overtime_daily",
					plannedDurationMinutes: 90,
					validFrom: new Date("2026-04-28T06:00:00.000Z"),
					validUntil: new Date("2026-04-29T06:00:00.000Z"),
				},
			});
			expect(result.items.find((item) => item.sourceId === "exception-approved")).toMatchObject({
				status: "approved",
				resolvedAt: new Date("2026-04-26T19:00:00.000Z"),
				availableActions: ["view"],
			});
			// A used exception was approved first: the employee sees that decision.
			expect(result.items.find((item) => item.sourceId === "exception-used")).toMatchObject({
				status: "approved",
				resolvedAt: new Date("2026-04-25T19:00:00.000Z"),
			});
			expect(result.items.find((item) => item.sourceId === "exception-rejected")).toMatchObject({
				status: "rejected",
				resolvedAt: new Date("2026-04-26T20:00:00.000Z"),
				decisionReason: "Team is fully staffed",
				availableActions: ["view"],
			});
			expect(result.items.find((item) => item.sourceId === "exception-expired")).toMatchObject({
				status: "expired",
				resolvedAt: null,
				availableActions: ["view"],
			});
			expect(result.counts).toEqual({
				pending: 1,
				requiredFixes: 0,
				recentDecisions: 3,
				total: 5,
			});
			expectWhereConditions(dbMocks.complianceExceptions, [
				{ left: "complianceException.organizationId", right: "org-1" },
				{ left: "complianceException.employeeId", right: "employee-1" },
			]);
		});

		it("shows a pending exception whose window has passed as expired", async () => {
			dbMocks.complianceExceptions.mockResolvedValue([
				exception({ id: "exception-open", validUntil: new Date("2026-04-28T12:00:00.001Z") }),
				exception({ id: "exception-lapsed", validUntil: new Date("2026-04-28T12:00:00.000Z") }),
				exception({
					id: "exception-approved-lapsed",
					status: "approved",
					approvedAt: new Date("2026-04-27T07:00:00.000Z"),
					validUntil: new Date("2026-04-28T06:00:00.000Z"),
				}),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
			});

			expect(result.items.find((item) => item.sourceId === "exception-open")?.status).toBe(
				"pending",
			);
			expect(result.items.find((item) => item.sourceId === "exception-lapsed")).toMatchObject({
				status: "expired",
				resolvedAt: null,
				availableActions: ["view"],
			});
			// A decided exception keeps its decision after its window.
			expect(
				result.items.find((item) => item.sourceId === "exception-approved-lapsed")?.status,
			).toBe("approved");
			expect(result.counts.pending).toBe(1);
		});

		it("files expired exceptions under the expired status filter", async () => {
			dbMocks.complianceExceptions.mockResolvedValue([
				exception(),
				exception({ id: "exception-expired", status: "expired" }),
			]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
				filters: { status: "expired", sourceType: "compliance_exception" },
			});

			expect(result.items.map((item) => item.sourceId)).toEqual(["exception-expired"]);
		});

		it("gives the viewer's zone beside the requests, never reading the organization's", async () => {

			dbMocks.complianceExceptions.mockResolvedValue([exception()]);

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
				now: new Date("2026-04-28T12:00:00.000Z"),
				timeZone: "America/New_York",
			});

			expect(result.sourceErrors).toEqual([]);
			expect(result.timeZone).toBe("America/New_York");
			expect(result.items.map((item) => item.details?.kind)).toEqual(["compliance_exception"]);

			expect(dbMocks.organizationReads).not.toHaveBeenCalled();
		});

		it("reports a compliance exception source failure", async () => {
			dbMocks.complianceExceptions.mockRejectedValue(new Error("database unavailable"));

			const result = await getSelfServiceRequests({
				employeeId: "employee-1",
				organizationId: "org-1",
			});

			expect(result.sourceErrors).toEqual([
				{
					sourceType: "compliance_exception",
					message: "Compliance exceptions could not be loaded.",
				},
			]);
		});
	});

	it("reads only the sources a caller asks for", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			sources: ["absence", "travel_expense"],
		});

		expect(result.items.map((item) => item.sourceType)).toEqual(["absence", "travel_expense"]);
		expect(dbMocks.ownTimeCorrections).not.toHaveBeenCalled();
		expect(dbMocks.travelExpenseReports).not.toHaveBeenCalled();
		expect(dbMocks.complianceExceptions).not.toHaveBeenCalled();
	});

	it("returns partial data with a source error when one adapter fails", async () => {
		dbMocks.travelExpenseClaims.mockRejectedValue(new Error("database unavailable"));

		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items.map((item) => item.sourceType)).toEqual(["absence", "time_correction"]);
		expect(result.sourceErrors).toEqual([
			{
				sourceType: "travel_expense",
				message: "Earlier claims could not be loaded.",
			},
		]);
	});
});
