import { expect, it } from "vitest";
import { loadAbsenceCoverageTriageEvidence } from "./absence-coverage-evidence";
import { snapshot } from "./absence-coverage-evidence.test-fixture";
import { withPlannerShiftLinks, withPlannerShiftLinksInList } from "./planner-shift-links";
import { resolveApprovalInboxTriage } from "./triage-evidence";
import type { ApprovalInboxItem, ApprovalInboxListResult } from "./types";

const HREF = "/scheduling?employeeId=subject&date=2026-10-19";

async function understaffedItem(): Promise<ApprovalInboxItem> {
	const triage = await resolveApprovalInboxTriage({
		target: {
			context: {
				organizationId: "org",
				requestId: "request",
				entityId: "absence",
				revision: null,
				scope: "submitted_request",
			},
			requestKind: "absence",
			type: "absence_entry",
			status: "pending",
			createdAt: "2026-10-18T08:00:00Z",
			priority: "normal",
			authority: "compatibility_request",
		},
		now: new Date("2026-10-18T09:00:00Z"),
		policy: { staleAfterHours: 72, smallCorrectionMinutes: 15 },
		loadEvidence: (target) =>
			loadAbsenceCoverageTriageEvidence(target, {
				readSnapshot: async () => ({
					...snapshot,
					absences: [
						{
							id: "private-leave",
							organizationId: "org",
							employeeId: "peer",
							status: "approved",
							startDate: "2026-10-19",
							endDate: "2026-10-19",
							startPeriod: "full_day",
							endPeriod: "full_day",
							requiresWorkTime: false,
						},
					],
				}),
			}),
	});
	return {
		id: "request",
		type: "absence_entry",
		entityId: "absence",
		status: "pending",
		requester: { id: "subject", name: "Subject", email: "", image: null, teamId: null },
		summary: { title: "", subtitle: "", detail: "", badge: null },
		timing: { createdAt: "", resolvedAt: null, slaDeadline: null, ageDays: 0 },
		triage,
		capabilities: {
			canApprove: true,
			canReject: true,
			canBulkApprove: true,
			requiresRejectReason: true,
		},
	};
}

it.each(["manager", "admin"] as const)("links the requester's shift for a %s", async (role) => {
	const item = await understaffedItem();
	const reason = withPlannerShiftLinks(item, { role }).triage.reasons?.find(
		(candidate) => candidate.code === "staffing_shortfall",
	);
	expect(reason?.facts).toMatchObject({ shiftHref: HREF, staffCount: 0 });
});

it("gives an approver who does not plan shifts the same shortage without a link", async () => {
	const item = await understaffedItem();
	const seen = withPlannerShiftLinks(item, { role: "employee" });
	expect(seen).toEqual(item);
	expect(JSON.stringify(seen)).not.toContain("/scheduling");
	expect(seen.triage.riskReasons).toContain("staffing_shortfall");
	// A warning takes no decision away.
	expect(seen.capabilities).toMatchObject({ canApprove: true, canReject: true });
});

it("reveals neither who is on leave nor their leave records", async () => {
	const response = JSON.stringify(
		withPlannerShiftLinks(await understaffedItem(), { role: "manager" }),
	);
	expect(response).not.toMatch(/peer|private-leave/);
});

it("links shifts in the covering sections of a list too", async () => {
	const item = await understaffedItem();
	const list = {
		items: [item],
		covering: [{ approverId: "a", approverName: "A", count: 1, rows: [item], hasMore: false }],
	} as unknown as ApprovalInboxListResult;
	const linked = withPlannerShiftLinksInList(list, { role: "manager" });
	expect(JSON.stringify(linked.items)).toContain(HREF);
	expect(JSON.stringify(linked.covering)).toContain(HREF);
});
