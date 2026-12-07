/**
 * The short-term review list: Berufsmäßigkeit prompts of the previous, the current and the next
 * calendar year, acknowledgeable as `shortTermBerufsmaessigkeitReviewProjection` judges them, and
 * the allowance findings only the monitor reports, judged as Scheduling judges the planning horizon:
 * only for employees short-term on one of its days, with the limit those days govern, for the
 * current roster. One evaluation gives both: its years cover every day of the horizon.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	compareNewestMonth,
	isMonitorOnlyFinding,
	monitorSubject,
	presentEach,
	reviewsBeforeLimits,
	reviewSubject,
	schedulingLimitDetail,
	type StatutoryReviewDays,
	type StatutoryReviewList,
	touchesDays,
} from "../review-list";
import {
	BERUFSMAESSIGKEIT_FINDING_KIND,
	evaluateShortTermReviewYears,
	shortTermBerufsmaessigkeitDetail,
	shortTermBerufsmaessigkeitReviewProjection,
} from "./monitor";

/** Every day of `days`, `YYYY-MM-DD`. */
function daysOf({ start, endExclusive }: StatutoryReviewDays): string[] {
	const days: string[] = [];
	for (let day = parsePlainDate(start); day.toString() < endExclusive; day = day.add({ days: 1 })) {
		days.push(day.toString());
	}
	return days;
}

export const shortTermReviewList: StatutoryReviewList = {
	reviewDomain: "short_term",
	coverage: "planning_horizon",
	async judge(ctx) {
		const [timezone, roster] = await Promise.all([ctx.timezone(), ctx.roster()]);
		const findings = await evaluateShortTermReviewYears(ctx.db, {
			organizationId: ctx.organizationId,
			timezone,
			today: ctx.today,
			now: ctx.now,
			allowanceScopeDates: daysOf(ctx.horizon),
		});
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
	present: async (_ctx, subjects) =>
		presentEach(subjects, (subject) =>
			subject.listed === "monitor"
				? schedulingLimitDetail(subject)
				: shortTermBerufsmaessigkeitDetail(subject.evaluation.finding),
		),
	compare: reviewsBeforeLimits(compareNewestMonth),
};
