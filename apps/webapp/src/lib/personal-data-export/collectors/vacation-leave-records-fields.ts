/**
 * The README's explanation of the vacation leave records in the Absences category (spec #2057,
 * `vacation-leave-records.ts`). See "Field guide" in `../collector.ts`.
 */

import type { PersonalDataPartGuide } from "../collector";
import type { ReadmeTranslate } from "../readme";

export function vacationLeaveRecordsFieldGuide(
	t: ReadmeTranslate,
): Record<string, PersonalDataPartGuide> {
	return {
		vacation_carryover_transfers: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.summary",
				"The unused vacation the year-end moved from each year into the next.",
			),
			fields: {
				source_year: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.sourceYear",
					"The year the days were carried out of.",
				),
				outcome: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.outcome",
					"generated: the year-end calculated the days; legacy_preserved: an amount set before was kept as it was.",
				),
				days: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.days",
					"The days carried into the next year, after any reviewed correction.",
				),
				original_days: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.originalDays",
					"The days the year-end first carried.",
				),
				expiry_date: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.expiryDate",
					"The deadline that applied to the carried days (UTC, last valid instant); empty when none applied.",
				),
				reviewed_at: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.reviewedAt",
					"When a reviewed correction changed the days (UTC).",
				),
				expired_at: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.expiredAt",
					"When the carried days' unused remainder expired (UTC).",
				),
				created_at: t(
					"personalDataExport.readme.fields.absences.vacationCarryoverTransfers.createdAt",
					"When the year-end committed the transfer (UTC).",
				),
			},
		},
		vacation_earning_year_leave: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationEarningYearLeave.summary",
				"Your carried vacation per year you earned it in, with the vacation policy you earned it under.",
			),
			fields: {
				receiving_year: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.receivingYear",
					"The year the days were carried into.",
				),
				earning_year: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.earningYear",
					"The year you earned the days in.",
				),
				earning_policy: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.earningPolicy",
					"The vacation policy you earned the days under.",
				),
				portion: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.portion",
					"all, or statutory and extra when the policy keeps separate terms for extra contractual days.",
				),
				days: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.days",
					"The days carried.",
				),
				forfeited_days: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.forfeitedDays",
					"Days the policy's carryover cap or a disallowed carryover removed at the year-end.",
				),
				undated_days: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.undatedDays",
					"Of the days carried, those no policy deadline applies to, such as restored days.",
				),
				configured_expiry: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.configuredExpiry",
					"The policy's deadline for the days (UTC, last valid instant); it applies only where the policy's terms establish it.",
				),
				expired_days: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.expiredDays",
					"Days that expired unused.",
				),
				expired_at: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.expiredAt",
					"When the policy deadline's expiry was applied (UTC).",
				),
				created_at: t(
					"personalDataExport.readme.fields.absences.vacationEarningYearLeave.createdAt",
					"When the year-end carried the days (UTC).",
				),
			},
		},
		vacation_leave_reviews: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveReviews.summary",
				"Days a timely vacation request held past a deadline that returned to review when the request was denied or cancelled.",
			),
			fields: {
				earning_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.earningYear",
					"The year you earned the days in.",
				),
				receiving_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.receivingYear",
					"The year the days were carried into.",
				),
				held_in_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.heldInYear",
					"The year the days are held in for review when their own year had already closed; empty otherwise.",
				),
				reason: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.reason",
					"denied_after_deadline or cancelled_after_deadline.",
				),
				days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.days",
					"The days returned to review.",
				),
				returned_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.returnedAt",
					"When the days returned to review (UTC).",
				),
				decision: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.decision",
					"kept or expired; empty while undecided.",
				),
				decision_basis: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.decisionBasis",
					"Why the expiry stands, when the days were expired.",
				),
				expired_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.expiredDays",
					"Days the decision expired.",
				),
				decided_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.decidedBy",
					"Who decided.",
				),
				decided_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveReviews.decidedAt",
					"When it was decided (UTC).",
				),
			},
		},
		vacation_leave_loss_reviews: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.summary",
				"Vacation lost before its policy's expiry rules were designated, and the decision on it.",
			),
			fields: {
				earning_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.earningYear",
					"The year you earned the days in.",
				),
				earning_policy: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.earningPolicy",
					"The vacation policy you earned the days under.",
				),
				portion: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.portion",
					"all, statutory or extra.",
				),
				loss_reason: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.lossReason",
					"expired, carryover_not_allowed or carryover_capped.",
				),
				lost_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.lostDays",
					"The days lost.",
				),
				decision: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.decision",
					"restored or expiry_stands.",
				),
				restored_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.restoredDays",
					"The days restored.",
				),
				restored_into_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.restoredIntoYear",
					"The year the restored days count in.",
				),
				decision_reason: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.decisionReason",
					"Why the expiry stands, when it does.",
				),
				decided_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.decidedBy",
					"Who decided.",
				),
				decided_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveLossReviews.decidedAt",
					"When it was decided (UTC).",
				),
			},
		},
		vacation_incapacity_reviews: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationIncapacityReviews.summary",
				"Findings on whether you were unable to work throughout a leave year and through its 15-month deadline.",
			),
			fields: {
				leave_year: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.leaveYear",
					"The leave year reviewed.",
				),
				finding: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.finding",
					"continuous, partly_worked or evidence_gap.",
				),
				incapable_throughout_leave_year: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.incapableThroughoutLeaveYear",
					"Whether the incapacity lasted the whole leave year.",
				),
				incapable_through_deadline: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.incapableThroughDeadline",
					"Whether it lasted through the deadline.",
				),
				basis: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.basis",
					"The evidence the finding relies on.",
				),
				deadline: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.deadline",
					"The 15-month deadline (UTC, last valid instant).",
				),
				reviewed_by: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.reviewedBy",
					"Who recorded the finding.",
				),
				reviewed_at: t(
					"personalDataExport.readme.fields.absences.vacationIncapacityReviews.reviewedAt",
					"When it was recorded (UTC).",
				),
			},
		},
		vacation_external_leave_notices: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.summary",
				"Leave notices given to you outside the app, as recorded.",
			),
			fields: {
				id: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.id",
					"The notice's identifier, which assessments and corrections refer to.",
				),
				leave_year: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.leaveYear",
					"The leave year the notice covers.",
				),
				days: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.days",
					"The days the notice asked you to take.",
				),
				delivered_on: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.deliveredOn",
					"The day the notice was given (YYYY-MM-DD).",
				),
				delivery_method: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.deliveryMethod",
					"How it was given: in_person, letter, email or other.",
				),
				delivery_details: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.deliveryDetails",
					"More detail on how it was given.",
				),
				deadline: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.deadline",
					"The deadline it stated (UTC, last valid instant).",
				),
				requested_to_take_leave: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.requestedToTakeLeave",
					"Whether it asked you to take the days.",
				),
				warned_of_lapse: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.warnedOfLapse",
					"Whether it warned that unused days can lapse.",
				),
				supporting_documents: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.supportingDocuments",
					"Where documents supporting the notice are kept.",
				),
				attested_by: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.attestedBy",
					"Who recorded the notice.",
				),
				attested_at: t(
					"personalDataExport.readme.fields.absences.vacationExternalLeaveNotices.attestedAt",
					"When it was recorded (UTC).",
				),
			},
		},
		vacation_z8_leave_notices: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.summary",
				"Leave notices prepared in the app, with the exact message and its delivery.",
			),
			fields: {
				id: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.id",
					"The notice's identifier, which assessments and corrections refer to.",
				),
				leave_year: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.leaveYear",
					"The leave year the notice covers.",
				),
				days: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.days",
					"The days the notice asked you to take.",
				),
				deadline: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.deadline",
					"The deadline it states (UTC, last valid instant).",
				),
				deadline_basis: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.deadlineBasis",
					"Why the deadline applies.",
				),
				recipient_email: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.recipientEmail",
					"The address it was sent to.",
				),
				locale: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.locale",
					"The language it was written in.",
				),
				subject: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.subject",
					"The email subject.",
				),
				body_text: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.bodyText",
					"The message as plain text.",
				),
				body_html: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.bodyHtml",
					"The message as sent (HTML).",
				),
				delivery_state: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.deliveryState",
					"prepared, discarded, queued, delivered, failed or unknown.",
				),
				delivery_failure: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.deliveryFailure",
					"Why delivery failed, when it did.",
				),
				prepared_by: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.preparedBy",
					"Who prepared it.",
				),
				prepared_at: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.preparedAt",
					"When it was prepared (UTC).",
				),
				sent_by: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.sentBy",
					"Who sent it.",
				),
				queued_at: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.queuedAt",
					"When sending started (UTC).",
				),
				delivered_at: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.deliveredAt",
					"When the email service accepted it (UTC).",
				),
				discarded_by: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.discardedBy",
					"Who discarded it, if it was never sent.",
				),
				discarded_at: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.discardedAt",
					"When it was discarded (UTC).",
				),
				acknowledged_at: t(
					"personalDataExport.readme.fields.absences.vacationZ8LeaveNotices.acknowledgedAt",
					"When you acknowledged it (UTC).",
				),
			},
		},
		vacation_leave_opportunity_assessments: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveOpportunityAssessments.summary",
				"Findings that you had a real opportunity to take the days a leave notice covers.",
			),
			fields: {
				notice_id: t(
					"personalDataExport.readme.fields.absences.vacationLeaveOpportunityAssessments.noticeId",
					"The notice the finding is about.",
				),
				basis: t(
					"personalDataExport.readme.fields.absences.vacationLeaveOpportunityAssessments.basis",
					"Why you could take the days by the deadline.",
				),
				assessed_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveOpportunityAssessments.assessedBy",
					"Who recorded the finding.",
				),
				assessed_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveOpportunityAssessments.assessedAt",
					"When it was recorded (UTC).",
				),
			},
		},
		vacation_leave_notice_corrections: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.summary",
				"Corrections of a leave notice that stated the wrong deadline.",
			),
			fields: {
				notice_id: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.noticeId",
					"The notice corrected.",
				),
				leave_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.leaveYear",
					"The leave year the notice covers.",
				),
				original_deadline: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.originalDeadline",
					"The deadline the notice stated (UTC, last valid instant).",
				),
				corrected_deadline: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.correctedDeadline",
					"The correct deadline (UTC, last valid instant).",
				),
				basis: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.basis",
					"Why the original deadline was wrong.",
				),
				confirmed_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.confirmedBy",
					"Who confirmed the correction.",
				),
				confirmed_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeCorrections.confirmedAt",
					"When it was confirmed (UTC).",
				),
			},
		},
		vacation_leave_notice_expiries: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.summary",
				"Days that expired after a leave notice's deadline passed.",
			),
			fields: {
				id: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.id",
					"The expiry's identifier, which reversals refer to.",
				),
				notice_id: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.noticeId",
					"The notice whose deadline applied.",
				),
				earning_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.earningYear",
					"The year you earned the days in.",
				),
				portion: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.portion",
					"all, statutory or extra.",
				),
				deadline: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.deadline",
					"The notice's deadline (UTC, last valid instant).",
				),
				covered_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.coveredDays",
					"The days the notice covered.",
				),
				expired_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.expiredDays",
					"The covered days that expired unused.",
				),
				expired_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.expiredBy",
					"Who ran the expiry, or system for the automatic run.",
				),
				expired_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiries.expiredAt",
					"When the days expired (UTC).",
				),
			},
		},
		vacation_leave_notice_expiry_reversals: {
			summary: t(
				"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.summary",
				"Expiries undone because the notice's deadline was corrected.",
			),
			fields: {
				expiry_id: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.expiryId",
					"The expiry undone.",
				),
				earning_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.earningYear",
					"The year you earned the days in.",
				),
				portion: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.portion",
					"all, statutory or extra.",
				),
				restored_days: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.restoredDays",
					"The days restored.",
				),
				restored_into_year: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.restoredIntoYear",
					"The year the restored days count in.",
				),
				restored_in_place: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.restoredInPlace",
					"Whether the days went back onto your carried leave.",
				),
				reversed_by: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.reversedBy",
					"Who confirmed the correction.",
				),
				reversed_at: t(
					"personalDataExport.readme.fields.absences.vacationLeaveNoticeExpiryReversals.reversedAt",
					"When the days were restored (UTC).",
				),
			},
		},
	};
}
