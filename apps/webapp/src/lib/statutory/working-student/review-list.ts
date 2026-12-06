/**
 * The working-student review list: every working student's compliance weeks from 26 weeks back
 * through the week of the planning horizon's last day, acknowledgeable as
 * `workingStudentReviewProjection` judges them.
 */
import { reviewSubject, type StatutoryReviewList } from "../review-list";
import { judgeWorkingStudentReviewWeeks, workingStudentReviewProjection } from "./views";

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
					target: {
						employeeId: finding.employeeId,
						findingKind: finding.kind,
						weekStart: finding.periodStart,
					},
				}),
			),
			notices: [],
		};
	},
};
