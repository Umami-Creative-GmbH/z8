/**
 * The short-term review list: Berufsmäßigkeit prompts of the previous, the current and the next
 * calendar year, acknowledgeable as `shortTermBerufsmaessigkeitReviewProjection` judges them, and
 * the allowance findings only the monitor reports, of the years the planning horizon touches, for
 * the current roster. One evaluation gives both: its years cover every day of the horizon.
 */
import {
	isMonitorOnlyFinding,
	monitorSubject,
	reviewSubject,
	type StatutoryReviewList,
	touchesDays,
} from "../review-list";
import {
	BERUFSMAESSIGKEIT_FINDING_KIND,
	evaluateShortTermReviewYears,
	shortTermBerufsmaessigkeitReviewProjection,
} from "./monitor";

export const shortTermReviewList: StatutoryReviewList = {
	reviewDomain: "short_term",
	coverage: "planning_horizon",
	async judge(ctx) {
		const [findings, roster] = await Promise.all([
			evaluateShortTermReviewYears(ctx.db, {
				organizationId: ctx.organizationId,
				timezone: await ctx.timezone(),
				today: ctx.today,
				now: ctx.now,
			}),
			ctx.roster(),
		]);
		const onRoster = new Set(roster);
		const subjects = findings.flatMap((finding) => {
			if (finding.kind === BERUFSMAESSIGKEIT_FINDING_KIND) {
				return [
					reviewSubject({
						projection: shortTermBerufsmaessigkeitReviewProjection,
						evaluation: { finding },
						target: { employeeId: finding.employeeId, month: finding.subjectKey },
					}),
				];
			}
			return isMonitorOnlyFinding(finding) &&
				onRoster.has(finding.employeeId) &&
				touchesDays(finding, ctx.horizon)
				? [monitorSubject(finding)]
				: [];
		});
		return { subjects, notices: [] };
	},
};
