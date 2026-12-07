/**
 * The on-call review list: the organization's on-call findings from 28 days back (finished weeks
 * under the band need them) to the planning horizon's end (#2195). Short-notice and outside-frame
 * calls are acknowledgeable as their review projections judge them, on the call as the on-call write
 * policy locks it; the notice of terms with no frame recorded is listed, never counted.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	reviewSubject,
	type StatutoryReviewList,
	unacknowledgeableReviewSubject,
} from "../review-list";
import {
	onCallOutsideFrameReviewProjection,
	onCallShortNoticeReviewProjection,
} from "./acknowledge";
import { shiftIdOfSubject } from "./finding-subject";
import type { OnCallFinding } from "./monitor";
import { judgeOnCallReviewFindings, presentOnCallReviewFindings } from "./views";

const agreementProjections = {
	on_call_short_notice: onCallShortNoticeReviewProjection,
	on_call_outside_frame: onCallOutsideFrameReviewProjection,
} as const;

function projectionOf(finding: OnCallFinding) {
	return finding.kind === "on_call_short_notice" || finding.kind === "on_call_outside_frame"
		? agreementProjections[finding.kind]
		: null;
}

export const onCallReviewList: StatutoryReviewList = {
	reviewDomain: "on_call",
	coverage: "planning_horizon",
	async judge(ctx) {
		const timezone = await ctx.timezone();
		const findings = await judgeOnCallReviewFindings(ctx.db, {
			organizationId: ctx.organizationId,
			timezone,
			today: ctx.today,
			now: ctx.now,
		});
		return {
			subjects: findings.map((finding) => {
				const projection = projectionOf(finding);
				const shiftId = shiftIdOfSubject(finding.subjectKey);
				if (!projection || !shiftId) return unacknowledgeableReviewSubject(finding);
				return reviewSubject({
					projection,
					evaluation: { finding },
					// The call as the on-call write policy locks it: its shift, assignee and day.
					target: {
						shiftId,
						employeeId: finding.employeeId,
						day: parsePlainDate(finding.periodStart),
						timezone,
					},
				});
			}),
			notices: [],
		};
	},
	present: async (ctx, subjects) =>
		presentOnCallReviewFindings(
			ctx.db,
			{ organizationId: ctx.organizationId, timezone: await ctx.timezone() },
			subjects.map((subject) => subject.evaluation.finding),
		),
	// By day, whatever the severity: a call's findings stay together.
	compare: (a, b) =>
		a.periodStart.localeCompare(b.periodStart) ||
		a.employeeName.localeCompare(b.employeeName) ||
		a.id.localeCompare(b.id),
};
