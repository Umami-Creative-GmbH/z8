import { plannerShiftHref } from "@/lib/scheduling/planner-access";
import type { ApprovalInboxItem, ApprovalInboxListResult } from "./types";

type Viewer = Parameters<typeof plannerShiftHref>[0];
type Facts = Record<string, string | number | boolean | null>;

/**
 * Links each staffing shortage of an absence request to the requester's affected shift, for a
 * viewer who plans shifts (#2275). Anyone else's response carries no link: approving an absence
 * does not open the schedule.
 */
export function withPlannerShiftLinks(item: ApprovalInboxItem, viewer: Viewer): ApprovalInboxItem {
	const { triage } = item;
	if (triage.requestKind !== "absence" || !triage.reasons) return item;
	const link = (facts: Facts): Facts => {
		if (typeof facts.shiftDate !== "string") return facts;
		const shiftHref = plannerShiftHref(viewer, {
			employeeId: item.requester.id,
			date: facts.shiftDate,
		});
		return shiftHref ? { ...facts, shiftHref } : facts;
	};
	return {
		...item,
		triage: {
			...triage,
			reasons: triage.reasons.map((reason) => ({
				...reason,
				...(reason.facts ? { facts: link(reason.facts) } : {}),
				...(reason.supportingFacts ? { supportingFacts: reason.supportingFacts.map(link) } : {}),
			})),
		},
	};
}

export function withPlannerShiftLinksInList(
	result: ApprovalInboxListResult,
	viewer: Viewer,
): ApprovalInboxListResult {
	const link = (item: ApprovalInboxItem) => withPlannerShiftLinks(item, viewer);
	return {
		...result,
		items: result.items.map(link),
		...(result.covering
			? {
					covering: result.covering.map((section) => ({
						...section,
						rows: section.rows.map(link),
					})),
				}
			: {}),
	};
}
