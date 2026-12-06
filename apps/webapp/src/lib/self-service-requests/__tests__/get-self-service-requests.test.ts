import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
	ownTimeCorrections: vi.fn(),
}));

// Time corrections are listed by Approvals (#2237), tested there against PostgreSQL.
vi.mock("@/lib/approvals/server/own-time-corrections", () => ({
	listOwnTimeCorrections: dbMocks.ownTimeCorrections,
}));

import { getSelfServiceRequests as loadSelfServiceRequests } from "../get-self-service-requests";

/** The loader as a viewer in Europe/Berlin calls it, unless a test names the viewer's zone. */
function getSelfServiceRequests(
	input: Omit<Parameters<typeof loadSelfServiceRequests>[0], "timeZone"> & { timeZone?: string },
) {
	return loadSelfServiceRequests({ timeZone: "Europe/Berlin", ...input });
}

describe("getSelfServiceRequests", () => {
	beforeEach(() => {
		dbMocks.ownTimeCorrections.mockReset();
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
	});

	it("maps mixed request sources into one employee-scoped result", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			now: new Date("2026-04-28T12:00:00.000Z"),
		});

		expect(result.items).toHaveLength(1);
		expect(result.items.map((item) => item.sourceType)).toEqual(["time_correction"]);
		expect(result.counts).toEqual({
			pending: 1,
			requiredFixes: 0,
			recentDecisions: 0,
			total: 1,
		});
		expect(result.sourceErrors).toEqual([]);
		expect(result.items.find((item) => item.sourceType === "time_correction")).toMatchObject({
			id: "approval-time-1",
			sourceId: "period-1",
			availableActions: ["cancel", "view"],
		});
	});

	it("reads only the sources a caller asks for", async () => {
		const result = await getSelfServiceRequests({
			employeeId: "employee-1",
			organizationId: "org-1",
			sources: [],
		});

		expect(result.items).toEqual([]);
		expect(dbMocks.ownTimeCorrections).not.toHaveBeenCalled();
	});
});
