/**
 * The Youth & Apprentice review list, over the planning horizon and the current roster: JArbSchG
 * sector exceptions and minor contractor engagements (#2022), acknowledgeable as their review
 * projections judge them, and the findings only the monitors report (JArbSchG hard limits,
 * apprentice release conflicts). One evaluation of the JArbSchG and apprentice monitors gives both
 * the sector exceptions and the monitor-only findings; the minor contractor list reuses the
 * birthdays and engagement periods the youth monitor read, through the request's memoized reader.
 */
import { apprenticeReleaseScheduleContributor } from "../apprenticeship/release-conflict-contributor";
import type { StatutoryReviewInboxItem } from "../review-inbox";
import {
	compareReviewItems,
	isMonitorOnlyFinding,
	monitorSubject,
	presentEach,
	reviewSubject,
	schedulingLimitDetail,
	type StatutoryReviewList,
} from "../review-list";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { jarbschgScheduleContributor } from "./jarbschg-contributor";
import {
	evaluateMinorContractorReviewFindings,
	minorContractorReviewDetail,
	minorContractorReviewProjection,
	minorContractorReviewTargetOf,
} from "./minor-contractor-review";
import {
	isYouthSectorExceptionFinding,
	youthSectorExceptionDetail,
	youthSectorExceptionReviewProjection,
	youthSectorExceptionTargetOf,
} from "./sector-exception-review";

export const youthApprenticeReviewList: StatutoryReviewList = {
	reviewDomain: "youth_apprentice",
	coverage: "planning_horizon",
	async judge(ctx) {
		const [timezone, roster] = await Promise.all([ctx.timezone(), ctx.roster()]);
		if (roster.length === 0) return { subjects: [], notices: [] };
		const [findings, minorContractors] = await Promise.all([
			evaluateStatutoryFindings(
				ctx.db,
				{
					organizationId: ctx.organizationId,
					timezone,
					window: ctx.horizon,
					employeeIds: roster,
					now: ctx.now,
				},
				[jarbschgScheduleContributor, apprenticeReleaseScheduleContributor],
			),
			evaluateMinorContractorReviewFindings(ctx.db, {
				organizationId: ctx.organizationId,
				timezone,
				today: ctx.today,
				now: ctx.now,
				currentRoster: roster,
			}),
		]);
		return {
			subjects: [
				...findings.flatMap((finding) => {
					if (isYouthSectorExceptionFinding(finding)) {
						return [
							reviewSubject({
								projection: youthSectorExceptionReviewProjection,
								evaluation: { finding },
								target: youthSectorExceptionTargetOf(finding),
							}),
						];
					}
					return isMonitorOnlyFinding(finding) ? [monitorSubject(finding)] : [];
				}),
				...minorContractors.map((finding) =>
					reviewSubject({
						projection: minorContractorReviewProjection,
						evaluation: { finding },
						target: minorContractorReviewTargetOf(finding),
					}),
				),
			],
			notices: [],
		};
	},
	present: async (_ctx, subjects) =>
		presentEach(subjects, (subject) => {
			const { finding } = subject.evaluation;
			if (subject.listed === "monitor") return schedulingLimitDetail(subject);
			return isYouthSectorExceptionFinding(finding)
				? youthSectorExceptionDetail(finding)
				: minorContractorReviewDetail(finding);
		}),
	// What to document first, earliest day first; then the limits to act on, most severe first.
	compare: (a, b) => {
		if (a.listed !== b.listed) return a.listed === "review" ? -1 : 1;
		if (a.listed === "monitor") return compareReviewItems(a, b);
		return (
			firstDayOf(a).localeCompare(firstDayOf(b)) ||
			a.employeeName.localeCompare(b.employeeName) ||
			a.id.localeCompare(b.id)
		);
	},
};

/** An engagement whose start was not recorded comes first: it may be the earliest. */
function firstDayOf({ detail, periodStart }: StatutoryReviewInboxItem): string {
	return detail?.type === "jarbschg_minor_contractor"
		? (detail.engagementStart ?? "")
		: periodStart;
}
