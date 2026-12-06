/**
 * The Youth & Apprentice review list, over the planning horizon and the current roster: JArbSchG
 * sector exceptions and minor contractor engagements (#2022), acknowledgeable as their review
 * projections judge them, and the findings only the monitors report (JArbSchG hard limits,
 * apprentice release conflicts). One evaluation of the JArbSchG and apprentice monitors gives both
 * the sector exceptions and the monitor-only findings; the minor contractor list reuses the
 * birthdays and engagement periods the youth monitor read, through the request's memoized reader.
 */
import { apprenticeReleaseScheduleContributor } from "../apprenticeship/release-conflict-contributor";
import {
	isMonitorOnlyFinding,
	monitorSubject,
	reviewSubject,
	type StatutoryReviewList,
} from "../review-list";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { jarbschgScheduleContributor } from "./jarbschg-contributor";
import {
	evaluateMinorContractorReviewFindings,
	minorContractorReviewProjection,
} from "./minor-contractor-review";
import {
	isYouthSectorExceptionFinding,
	youthSectorExceptionReviewProjection,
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
								target: {
									employeeId: finding.employeeId,
									findingKind: finding.kind,
									subjectKey: finding.subjectKey,
									periodStart: finding.periodStart,
								},
							}),
						];
					}
					return isMonitorOnlyFinding(finding) ? [monitorSubject(finding)] : [];
				}),
				...minorContractors.map((finding) =>
					reviewSubject({
						projection: minorContractorReviewProjection,
						evaluation: { finding },
						target: { employeeId: finding.employeeId, subjectKey: finding.subjectKey },
					}),
				),
			],
			notices: [],
		};
	},
};
