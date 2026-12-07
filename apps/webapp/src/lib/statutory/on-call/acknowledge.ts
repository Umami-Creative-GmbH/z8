/**
 * Documents an on-call employee's voluntary agreement to a call that § 12 Abs. 3 TzBfG does not
 * oblige them to work: one announced with less than four full days' notice (#1992), or one outside
 * the employer-defined frame (#2134). They are separate findings with separate agreements. Both go
 * through the documenting command (`documenting/`) with the on-call write policy (`write-policy.ts`):
 * the finding is judged again on the locked call, and its own subject and input fingerprint are
 * recorded, never the client's. The fingerprint the client showed is a precondition only, so nobody
 * documents an agreement to a call they never saw (a shift moved meanwhile is refused).
 *
 * Moving the shift to another day, reassigning it or re-announcing it before it starts changes both
 * fingerprints and makes the agreements stale. Correcting the times after the shift started leaves
 * the notice agreement current but not the frame agreement, which covers the call's times; a changed
 * frame, even one changed back, makes the latter stale as well. Only a published shift takes an
 * agreement: a draft announces no call yet. Neither publishing nor clocking is ever blocked by these
 * findings.
 */
import {
	defineDocumentation,
	documentFreeText,
	type FreeTextEvidence,
} from "../documenting/define-documentation";
import type { DocumentationRefusalCode } from "../documenting/refusals";
import type { StatutoryReviewProjection } from "../review-projection";
import { type OnCallAgreementFindingKind, shiftSubjectKey } from "./finding-subject";
import { evaluateOnCallFindings, type OnCallFinding } from "./monitor";
import { type LockedOnCallCall, onCallWritePolicy } from "./write-policy";

export type OnCallAgreementRefusal = Extract<
	DocumentationRefusalCode,
	"statutory_finding_not_found" | "statutory_finding_changed" | "on_call_shift_not_published"
>;

/** Judges one kind of per-shift finding again, on the locked call's day. */
function onCallAgreementProjection(
	findingKind: OnCallAgreementFindingKind,
): StatutoryReviewProjection<LockedOnCallCall, { readonly finding: OnCallFinding }> {
	return {
		reviewDomain: "on_call",
		async rejudge(ctx, call) {
			const findings = await evaluateOnCallFindings(ctx.db, {
				organizationId: ctx.organizationId,
				timezone: call.timezone,
				window: { start: call.day.toString(), endExclusive: call.day.add({ days: 1 }).toString() },
				employeeIds: [call.employeeId],
				now: ctx.now,
			});
			const finding = findings.find(
				(candidate) =>
					candidate.kind === findingKind && candidate.subjectKey === shiftSubjectKey(call.shiftId),
			);
			return finding ? { finding } : null;
		},
	};
}

/** A call announced with less than four full days' notice, judged again on its day. */
export const onCallShortNoticeReviewProjection = onCallAgreementProjection("on_call_short_notice");
/** A call outside the employer-defined frame, judged again on its day. */
export const onCallOutsideFrameReviewProjection =
	onCallAgreementProjection("on_call_outside_frame");

/** The fields today's agreement form knows the shared refusals by. */
const agreementFields = { findingNotFound: "shiftId", findingChanged: "expectedFingerprint" };

/** The employee agreed to work a call announced with less than four full days' notice. */
export const acknowledgeOnCallShortNotice = defineDocumentation({
	acknowledgementKind: "on_call_short_notice_agreement",
	projection: onCallShortNoticeReviewProjection,
	write: onCallWritePolicy,
	fields: agreementFields,
	prepare: (_ctx, { finding }, evidence: FreeTextEvidence) =>
		documentFreeText(evidence, {
			shiftDate: finding.periodStart,
			fullNoticeDays: finding.summary.used?.value ?? null,
			requiredFullDays: finding.summary.limit?.value ?? null,
		}),
});

/** The employee agreed to work a call outside the employer-defined on-call frame. */
export const acknowledgeOnCallOutsideFrame = defineDocumentation({
	acknowledgementKind: "on_call_outside_frame_agreement",
	projection: onCallOutsideFrameReviewProjection,
	write: onCallWritePolicy,
	fields: agreementFields,
	prepare: (_ctx, { finding }, evidence: FreeTextEvidence) =>
		documentFreeText(evidence, {
			shiftDate: finding.periodStart,
			minutesOutsideFrame: finding.summary.used?.value ?? null,
		}),
});
