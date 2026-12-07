/**
 * The working-student review list: every working student's compliance weeks from 26 weeks back
 * through the week of the planning horizon's last day, acknowledgeable as
 * `workingStudentReviewProjection` judges them.
 */
import { presentEach, reviewSubject, severityRank, type StatutoryReviewList } from "../review-list";
import {
	judgeWorkingStudentReviewWeeks,
	workingStudentReviewDetail,
	workingStudentReviewProjection,
	workingStudentTargetOf,
} from "./views";

export const workingStudentReviewList: StatutoryReviewList = {
	reviewDomain: "working_student",
	coverage: "planning_horizon",
	async judge(ctx) {
		const findings = await judgeWorkingStudentReviewWeeks(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			today: ctx.today,
			now: ctx.now,
		});
		return {
			subjects: findings.map((finding) =>
				reviewSubject({
					projection: workingStudentReviewProjection,
					evaluation: { finding },
					target: workingStudentTargetOf(finding),
				}),
			),
			notices: [],
		};
	},
	present: async (_ctx, subjects) =>
		presentEach(subjects, ({ evaluation }) => workingStudentReviewDetail(evaluation.finding)),
	// Most severe first, then the latest week.
	compare: (a, b) =>
		severityRank[a.severity] - severityRank[b.severity] ||
		b.periodStart.localeCompare(a.periodStart) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id),
};
