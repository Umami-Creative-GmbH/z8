import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
	ownTimeCorrections: vi.fn(),
	absenceEntries: vi.fn(),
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
		query: {
			absenceEntry: { findMany: dbMocks.absenceEntries },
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
		dbMocks.ownTimeCorrections.mockReset();
		dbMocks.absenceEntries.mockReset();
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
	});

	it("maps mixed request sources into one employee-scoped result", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items).toHaveLength(2);
		expect(result.items.map((item) => item.sourceType)).toEqual(["absence", "time_correction"]);
		// The rejected absence needs a fix: it counts there, never again as a recent decision.
		expect(result.counts).toEqual({
			pending: 1,
			requiredFixes: 1,
			recentDecisions: 0,
			total: 2,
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

	it("reads only the sources a caller asks for", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			sources: ["absence"],
		});

		expect(result.items.map((item) => item.sourceType)).toEqual(["absence"]);
		expect(dbMocks.ownTimeCorrections).not.toHaveBeenCalled();
	});
});
