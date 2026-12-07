/**
 * The ArbZG § 11 Sunday and holiday rest review list: recorded work and published shifts of the
 * current roster over the planning horizon, and through 31 March also the previous calendar year
 * (its annual finding is final then), acknowledgeable as `sundayRestReviewProjection` judges them.
 */
import { presentEach, reviewSubject, type StatutoryReviewList } from "../review-list";
import {
	judgeSundayRestReviewList,
	sundayRestReviewDetail,
	sundayRestReviewProjection,
} from "./views";

export const sundayRestReviewList: StatutoryReviewList = {
	reviewDomain: "sunday_holiday_rest",
	coverage: "planning_horizon",
	async judge(ctx) {
		const judged = await judgeSundayRestReviewList(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			today: ctx.today,
			now: ctx.now,
			employeeIds: await ctx.roster(),
		});
		return {
			subjects: judged.map((evaluation) =>
				reviewSubject({
					projection: sundayRestReviewProjection,
					evaluation,
					target: {
						employeeId: evaluation.finding.employeeId,
						findingKind: evaluation.finding.kind,
						subjectKey: evaluation.finding.subjectKey,
					},
				}),
			),
			notices: [],
		};
	},
	present: async (_ctx, subjects) =>
		presentEach(subjects, ({ evaluation }) => sundayRestReviewDetail(evaluation.finding)),
	// Earliest first: the year, then its worked days.
	compare: (a, b) =>
		a.periodStart.localeCompare(b.periodStart) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id),
};
