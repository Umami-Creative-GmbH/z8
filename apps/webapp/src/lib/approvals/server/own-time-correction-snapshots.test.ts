import { describe, expect, it } from "vitest";
import { LEGACY_REJECTION_FALLBACK_REASON } from "@/lib/approvals/workflow/legacy-observation-planner";
import {
	type CanonicalTimeCorrectionRow,
	type LegacyTimeCorrectionRow,
	ownTimeCorrectionFromWorkflow,
	readLegacyTimeCorrectionMetadata,
} from "./own-time-correction-snapshots";

/** #2237: a stored time correction whose snapshot cannot be read is no request, never a wrong one. */

const scope = { organizationId: "org-1", employeeId: "employee-1" };
const CLOCK_IN = "10000000-0000-4000-8000-000000000001";
const CLOCK_OUT = "10000000-0000-4000-8000-000000000002";

function workflow(overrides: Partial<CanonicalTimeCorrectionRow> = {}): CanonicalTimeCorrectionRow {
	return {
		id: "workflow-1",
		organizationId: "org-1",
		workflowType: "time_correction",
		sourceType: "time_entry",
		sourceId: "period-1",
		requesterEmployeeId: "employee-1",
		status: "rejected",
		contextSnapshot: {
			timeCorrection: {
				action: "edit",
				clockInCorrectionId: CLOCK_IN,
				clockOutCorrectionId: CLOCK_OUT,
			},
			submission: {
				key: "submission-key",
				resultKind: "default_created",
				originalStatus: "pending",
			},
		},
		displaySnapshot: {
			displayPayload: {
				title: "Time correction",
				action: "edit",
				endpoints: ["Clock in", "Clock out"],
			},
			searchText: "",
		},
		submittedAt: new Date("2026-07-22T09:00:00Z"),
		completedAt: new Date("2026-07-23T09:00:00Z"),
		cancelledAt: null,
		decisionReason: "Not this week",
		...overrides,
	};
}

describe("a canonical time correction workflow", () => {
	it("reads as the employee's own time correction about its work period", () => {
		expect(ownTimeCorrectionFromWorkflow(workflow(), scope)).toEqual({
			sourceType: "time_correction",
			id: "workflow-1",
			status: "rejected",
			submittedAt: "2026-07-22T09:00:00Z",
			resolvedAt: "2026-07-23T09:00:00Z",
			decisionReason: "Not this week",
			actions: ["fix", "view"],
			href: "/time-tracking",
			facts: { workPeriodId: "period-1" },
		});
	});

	it("has no reason when the legacy mirror wrote it itself", () => {
		expect(
			ownTimeCorrectionFromWorkflow(
				workflow({ decisionReason: LEGACY_REJECTION_FALLBACK_REASON }),
				scope,
			),
		).toMatchObject({ status: "rejected", decisionReason: null });
	});

	it("shows a reviewer's rejection reason even when it reads like the cancellation marker", () => {
		expect(
			ownTimeCorrectionFromWorkflow(workflow({ decisionReason: "requester_cancelled" }), scope),
		).toMatchObject({ status: "rejected", decisionReason: "requester_cancelled" });
	});

	it("has no reason when the requester's cancellation wrote it itself", () => {
		expect(
			ownTimeCorrectionFromWorkflow(
				workflow({
					status: "cancelled",
					completedAt: null,
					cancelledAt: new Date("2026-07-23T09:00:00Z"),
					decisionReason: "requester_cancelled",
				}),
				scope,
			),
		).toMatchObject({
			status: "cancelled",
			resolvedAt: "2026-07-23T09:00:00Z",
			decisionReason: null,
			actions: ["view"],
		});
	});

	it.each<[string, Partial<CanonicalTimeCorrectionRow>]>([
		["no context", { contextSnapshot: null }],
		[
			"a context naming another work period",
			{
				contextSnapshot: {
					...(workflow().contextSnapshot as object),
					source: { id: "period-2", type: "time_entry" },
				},
			},
		],
		[
			"an unknown correction action",
			{
				contextSnapshot: {
					...(workflow().contextSnapshot as object),
					timeCorrection: { action: "unknown", clockInCorrectionId: CLOCK_IN },
				},
			},
		],
		[
			"no submission identity",
			{
				contextSnapshot: {
					timeCorrection: {
						action: "edit",
						clockInCorrectionId: CLOCK_IN,
						clockOutCorrectionId: CLOCK_OUT,
					},
				},
			},
		],
		[
			"endpoints that contradict the correction",
			{
				displaySnapshot: {
					displayPayload: {
						title: "Time correction",
						action: "edit",
						endpoints: ["Clock out", "Clock in"],
					},
					searchText: "",
				},
			},
		],
		[
			"an unexpected display field",
			{
				displaySnapshot: {
					displayPayload: {
						title: "Time correction",
						action: "edit",
						endpoints: ["Clock in", "Clock out"],
						privateField: "must not be displayed",
					},
					searchText: "",
				},
			},
		],
		["no display snapshot", { displaySnapshot: undefined }],
	])("with %s is left out", (_name, overrides) => {
		expect(ownTimeCorrectionFromWorkflow(workflow(overrides), scope)).toBeNull();
	});

	it("is left out for another employee or organization", () => {
		expect(
			ownTimeCorrectionFromWorkflow(workflow({ requesterEmployeeId: "employee-2" }), scope),
		).toBeNull();
		expect(ownTimeCorrectionFromWorkflow(workflow({ organizationId: "org-2" }), scope)).toBeNull();
	});
});

describe("a legacy time correction request's metadata", () => {
	const request: LegacyTimeCorrectionRow = {
		id: "request-1",
		entityId: "period-1",
		organizationId: "org-1",
		requestedBy: "employee-1",
		status: "pending",
		createdAt: new Date("2026-07-22T09:00:00Z"),
		approvedAt: null,
		rejectionReason: null,
		reason: "Started earlier",
		metadata: {
			timeCorrection: { action: "edit", clockInCorrectionId: CLOCK_IN },
			workflow: { id: "workflow-1", organizationId: "org-1" },
		},
	};

	it("names the workflow it mirrors", () => {
		expect(readLegacyTimeCorrectionMetadata(request)).toEqual({
			workflowId: "workflow-1",
			cancellationState: "absent",
		});
	});

	it.each<[string, unknown]>([
		["none", null],
		["no correction", { workflow: { id: "workflow-1", organizationId: "org-1" } }],
		["an unknown action", { timeCorrection: { action: "unknown" } }],
		[
			"a workflow in another organization",
			{
				timeCorrection: { action: "edit", clockInCorrectionId: CLOCK_IN },
				workflow: { id: "workflow-1", organizationId: "org-2" },
			},
		],
	])("is unreadable with %s", (_name, metadata) => {
		expect(readLegacyTimeCorrectionMetadata({ ...request, metadata })).toBeNull();
	});
});
