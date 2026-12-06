/**
 * The § 3 ArbZG working-time average review list: completed work only, the current roster's
 * current compliance week and the seven before it, acknowledgeable as
 * `arbzgWorkingTimeReviewProjection` judges it. Weeks whose recorded work cannot be allocated to
 * days are notices, never counted.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { reviewSubject, type StatutoryReviewList } from "../review-list";
import { arbzgWorkingTimeReviewProjection } from "./monitor";
import { judgeArbzgWorkingTimeReviewWeeks } from "./reviews";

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
					// The judged week is the window's last one, as the section's form submits it
					// (`periodStart` is the window's first day).
					target: {
						employeeId: finding.employeeId,
						weekStart: parsePlainDate(finding.average.windowEnd).subtract({ days: 6 }).toString(),
					},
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
};
