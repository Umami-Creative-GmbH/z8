/**
 * The § 3 ArbZG working-time average review list: completed work only, the current roster's
 * current compliance week and the seven before it, acknowledgeable as
 * `arbzgWorkingTimeReviewProjection` judges it. Weeks whose recorded work cannot be allocated to
 * days are notices, never counted.
 */
import { presentEach, reviewSubject, type StatutoryReviewList } from "../review-list";
import { arbzgWorkingTimeReviewProjection } from "./monitor";
import {
	arbzgWorkingTimeReviewDetail,
	arbzgWorkingTimeTargetOf,
	judgeArbzgWorkingTimeReviewWeeks,
} from "./reviews";

export const ARBZG_WORKING_TIME_UNJUDGED_NOTICE = "arbzg_working_time_unjudged";

export const arbzgWorkingTimeReviewList: StatutoryReviewList = {
	reviewDomain: "arbzg_working_time",
	coverage: "completed_work_only",
	async judge(ctx) {
		const { findings, unjudged } = await judgeArbzgWorkingTimeReviewWeeks(ctx.db, {
			organizationId: ctx.organizationId,
			today: ctx.today,
			employeeIds: await ctx.roster(),
		});
		return {
			subjects: findings.map((finding) =>
				reviewSubject({
					projection: arbzgWorkingTimeReviewProjection,
					evaluation: { finding },
					target: arbzgWorkingTimeTargetOf(finding),
				}),
			),
			notices: unjudged.map(({ employeeId, weeks }) => ({
				reviewDomain: "arbzg_working_time" as const,
				kind: ARBZG_WORKING_TIME_UNJUDGED_NOTICE,
				employeeId,
				subjectKeys: weeks,
			})),
		};
	},
	present: async (_ctx, subjects) =>
		presentEach(subjects, ({ evaluation }) => arbzgWorkingTimeReviewDetail(evaluation.finding)),
	// The most recent week first.
	compare: (a, b) =>
		b.subjectKey.localeCompare(a.subjectKey) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id),
};
