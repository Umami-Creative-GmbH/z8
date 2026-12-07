/**
 * The Minijob review list: exceedance months of the last 12 months through every month the
 * planning horizon touches, acknowledgeable as `minijobExceedanceReviewProjection` judges them, and
 * the findings only the monitor reports (usage tiers, the rolling 12-month cap) in the horizon's
 * months for the current roster. One evaluation gives both.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type { StatutoryFinding } from "../finding";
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
} from "../review-list";
import { minijobExceedanceReviewProjection } from "./acknowledge-minijob-exceedance";
import {
	evaluateMinijobReviewMonths,
	isMinijobExceedanceReviewFinding,
	minijobAcknowledgementReviewStatus,
	minijobExceedanceDetail,
} from "./minijob-reviews";

/** Whether a Minijob finding judges a month the horizon touches (`subjectKey` is `YYYY-MM`). */
function inHorizonMonths(horizon: StatutoryReviewDays) {
	const firstMonth = horizon.start.slice(0, 7);
	const lastMonth = parsePlainDate(horizon.endExclusive)
		.subtract({ days: 1 })
		.toString()
		.slice(0, 7);
	return (finding: StatutoryFinding) =>
		finding.subjectKey >= firstMonth && finding.subjectKey <= lastMonth;
}

export const minijobReviewList: StatutoryReviewList = {
	reviewDomain: "minijob",
	coverage: "planning_horizon",
	async judge(ctx) {
		const [timezone, preferences, roster] = await Promise.all([
			ctx.timezone(),
			ctx.preferences(),
			ctx.roster(),
		]);
		const { findings, employees } = await evaluateMinijobReviewMonths(ctx.db, {
			organizationId: ctx.organizationId,
			timezone,
			today: ctx.today,
			now: ctx.now,
			preferences,
		});
		const onRoster = new Set(roster);
		const inHorizon = inHorizonMonths(ctx.horizon);
		const subjects = findings.flatMap((finding) => {
			if (isMinijobExceedanceReviewFinding(finding)) {
				const month = employees
					.get(finding.employeeId)
					?.find((judged) => judged.month === finding.subjectKey);
				if (!month) throw new Error("A Minijob exceedance finding without its judged month");
				const evaluation = { finding, month };
				return [
					reviewSubject({
						projection: minijobExceedanceReviewProjection,
						evaluation,
						target: { employeeId: finding.employeeId, month: finding.subjectKey },
						acknowledgementStatus: minijobAcknowledgementReviewStatus(evaluation),
					}),
				];
			}
			return isMonitorOnlyFinding(finding) && onRoster.has(finding.employeeId) && inHorizon(finding)
				? [monitorSubject(finding)]
				: [];
		});
		return { subjects, notices: [] };
	},
	present: async (_ctx, subjects) =>
		presentEach(subjects, (subject) =>
			subject.listed === "monitor"
				? schedulingLimitDetail(subject)
				: minijobExceedanceDetail(subject.evaluation),
		),
	compare: reviewsBeforeLimits(compareNewestMonth),
};
