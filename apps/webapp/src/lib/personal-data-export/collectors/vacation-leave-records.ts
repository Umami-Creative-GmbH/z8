/**
 * The vacation leave records of the Absences category (spec #2057): committed year-end transfers,
 * the leave they carried per earning year, days returned to review, historical loss reviews,
 * continuous incapacity findings, leave notices given outside Z8 and through Z8 (with the exact
 * text sent), opportunity assessments, deadline corrections, notice-based expiries and their
 * reversals. Every table is organization-scoped by its own `organization_id` and the subject
 * employee. Nothing is withheld (Organization ADR 0003): the employee and admin exports hold the
 * same rows.
 */

import { and, asc, eq, inArray, or } from "drizzle-orm";
import {
	vacationAllowance,
	vacationCarryoverTransfer,
	vacationContinuousIncapacityReview,
	vacationEarningYearLeave,
	vacationExternalLeaveNotice,
	vacationLeaveLossReview,
	vacationLeaveNoticeCorrection,
	vacationLeaveNoticeExpiry,
	vacationLeaveNoticeExpiryReversal,
	vacationLeaveOpportunityAssessment,
	vacationLeaveReview,
	vacationZ8LeaveNotice,
} from "@/db/schema";
import {
	type PersonalDataExportDatabase,
	type PersonalDataExportScope,
	type PersonalDataTablePart,
	tablePart,
} from "../collector";
import { actorNameLookup, instantText } from "../values";

export async function collectVacationLeaveRecords(
	database: PersonalDataExportDatabase,
	{ organizationId, employeeId }: PersonalDataExportScope,
): Promise<PersonalDataTablePart[]> {
	const [
		transfers,
		earningYears,
		reviews,
		lossReviews,
		incapacity,
		externalNotices,
		z8Notices,
		corrections,
		expiries,
		reversals,
	] = await Promise.all([
		database
			.select()
			.from(vacationCarryoverTransfer)
			.where(
				and(
					eq(vacationCarryoverTransfer.organizationId, organizationId),
					eq(vacationCarryoverTransfer.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationCarryoverTransfer.sourceYear)),
		database
			.select({ row: vacationEarningYearLeave, policy: vacationAllowance.name })
			.from(vacationEarningYearLeave)
			.leftJoin(
				vacationAllowance,
				and(
					eq(vacationAllowance.id, vacationEarningYearLeave.earningPolicyId),
					eq(vacationAllowance.organizationId, organizationId),
				),
			)
			.where(
				and(
					eq(vacationEarningYearLeave.organizationId, organizationId),
					eq(vacationEarningYearLeave.employeeId, employeeId),
				),
			)
			.orderBy(
				asc(vacationEarningYearLeave.receivingYear),
				asc(vacationEarningYearLeave.earningYear),
				asc(vacationEarningYearLeave.portion),
			),
		database
			.select({
				review: vacationLeaveReview,
				earningYear: vacationEarningYearLeave.earningYear,
				receivingYear: vacationEarningYearLeave.receivingYear,
			})
			.from(vacationLeaveReview)
			.innerJoin(
				vacationEarningYearLeave,
				and(
					eq(vacationEarningYearLeave.id, vacationLeaveReview.leaveId),
					eq(vacationEarningYearLeave.organizationId, organizationId),
				),
			)
			.where(
				and(
					eq(vacationLeaveReview.organizationId, organizationId),
					eq(vacationLeaveReview.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationLeaveReview.returnedAt)),
		database
			.select({ review: vacationLeaveLossReview, policy: vacationAllowance.name })
			.from(vacationLeaveLossReview)
			.leftJoin(
				vacationAllowance,
				and(
					eq(vacationAllowance.id, vacationLeaveLossReview.earningPolicyId),
					eq(vacationAllowance.organizationId, organizationId),
				),
			)
			.where(
				and(
					eq(vacationLeaveLossReview.organizationId, organizationId),
					eq(vacationLeaveLossReview.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationLeaveLossReview.decidedAt)),
		database
			.select()
			.from(vacationContinuousIncapacityReview)
			.where(
				and(
					eq(vacationContinuousIncapacityReview.organizationId, organizationId),
					eq(vacationContinuousIncapacityReview.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationContinuousIncapacityReview.reviewedAt)),
		database
			.select()
			.from(vacationExternalLeaveNotice)
			.where(
				and(
					eq(vacationExternalLeaveNotice.organizationId, organizationId),
					eq(vacationExternalLeaveNotice.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationExternalLeaveNotice.deliveredOn)),
		database
			.select()
			.from(vacationZ8LeaveNotice)
			.where(
				and(
					eq(vacationZ8LeaveNotice.organizationId, organizationId),
					eq(vacationZ8LeaveNotice.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationZ8LeaveNotice.preparedAt)),
		database
			.select()
			.from(vacationLeaveNoticeCorrection)
			.where(
				and(
					eq(vacationLeaveNoticeCorrection.organizationId, organizationId),
					eq(vacationLeaveNoticeCorrection.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationLeaveNoticeCorrection.confirmedAt)),
		database
			.select()
			.from(vacationLeaveNoticeExpiry)
			.where(
				and(
					eq(vacationLeaveNoticeExpiry.organizationId, organizationId),
					eq(vacationLeaveNoticeExpiry.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationLeaveNoticeExpiry.expiredAt)),
		database
			.select()
			.from(vacationLeaveNoticeExpiryReversal)
			.where(
				and(
					eq(vacationLeaveNoticeExpiryReversal.organizationId, organizationId),
					eq(vacationLeaveNoticeExpiryReversal.employeeId, employeeId),
				),
			)
			.orderBy(asc(vacationLeaveNoticeExpiryReversal.reversedAt)),
	]);
	const noticeIds = [...externalNotices, ...z8Notices].map((notice) => notice.id);
	const assessments = noticeIds.length
		? await database
				.select()
				.from(vacationLeaveOpportunityAssessment)
				.where(
					and(
						eq(vacationLeaveOpportunityAssessment.organizationId, organizationId),
						or(
							inArray(vacationLeaveOpportunityAssessment.externalNoticeId, noticeIds),
							inArray(vacationLeaveOpportunityAssessment.z8NoticeId, noticeIds),
						),
					),
				)
				.orderBy(asc(vacationLeaveOpportunityAssessment.assessedAt))
		: [];
	const byUser = await actorNameLookup(database, organizationId, [
		...reviews.map((row) => row.review.decidedBy),
		...lossReviews.map((row) => row.review.decidedBy),
		...incapacity.map((row) => row.reviewedBy),
		...externalNotices.map((row) => row.attestedBy),
		...z8Notices.flatMap((row) => [row.preparedBy, row.sentBy, row.discardedBy]),
		...assessments.map((row) => row.assessedBy),
		...corrections.map((row) => row.confirmedBy),
		...reversals.map((row) => row.reversedBy),
	]);
	// `expired_by` may name the system automation instead of a person.
	const actor = (id: string | null) => byUser(id) ?? (id ? "system" : null);

	return [
		tablePart(
			"vacation_carryover_transfers",
			[
				"source_year",
				"outcome",
				"days",
				"original_days",
				"expiry_date",
				"reviewed_at",
				"expired_at",
				"created_at",
			],
			transfers.map((row) => ({
				source_year: row.sourceYear,
				outcome: row.outcome,
				days: row.days,
				original_days: row.originalDays,
				expiry_date: instantText(row.expiryDate),
				reviewed_at: instantText(row.reviewedAt),
				expired_at: instantText(row.expiredAt),
				created_at: instantText(row.createdAt),
			})),
		),
		tablePart(
			"vacation_earning_year_leave",
			[
				"receiving_year",
				"earning_year",
				"earning_policy",
				"portion",
				"days",
				"forfeited_days",
				"undated_days",
				"configured_expiry",
				"expired_days",
				"expired_at",
				"created_at",
			],
			earningYears.map(({ row, policy }) => ({
				receiving_year: row.receivingYear,
				earning_year: row.earningYear,
				earning_policy: policy,
				portion: row.portion,
				days: row.days,
				forfeited_days: row.forfeitedDays,
				undated_days: row.undatedDays,
				configured_expiry: instantText(row.configuredExpiryDate),
				expired_days: row.expiredDays,
				expired_at: instantText(row.expiredAt),
				created_at: instantText(row.createdAt),
			})),
		),
		tablePart(
			"vacation_leave_reviews",
			[
				"earning_year",
				"receiving_year",
				"held_in_year",
				"reason",
				"days",
				"returned_at",
				"decision",
				"decision_basis",
				"expired_days",
				"decided_by",
				"decided_at",
			],
			reviews.map(({ review, earningYear, receivingYear }) => ({
				earning_year: earningYear,
				receiving_year: receivingYear,
				held_in_year: review.heldInYear,
				reason: review.reason,
				days: review.days,
				returned_at: instantText(review.returnedAt),
				decision: review.decision,
				decision_basis: review.decisionBasis,
				expired_days: review.expiredDays,
				decided_by: byUser(review.decidedBy),
				decided_at: instantText(review.decidedAt),
			})),
		),
		tablePart(
			"vacation_leave_loss_reviews",
			[
				"earning_year",
				"earning_policy",
				"portion",
				"loss_reason",
				"lost_days",
				"decision",
				"restored_days",
				"restored_into_year",
				"decision_reason",
				"decided_by",
				"decided_at",
			],
			lossReviews.map(({ review, policy }) => ({
				earning_year: review.earningYear,
				earning_policy: policy,
				portion: review.portion,
				loss_reason: review.lossReason,
				lost_days: review.lostDays,
				decision: review.decision,
				restored_days: review.restoredDays,
				restored_into_year: review.restoredIntoYear,
				decision_reason: review.decisionReason,
				decided_by: byUser(review.decidedBy),
				decided_at: instantText(review.decidedAt),
			})),
		),
		tablePart(
			"vacation_incapacity_reviews",
			[
				"leave_year",
				"finding",
				"incapable_throughout_leave_year",
				"incapable_through_deadline",
				"basis",
				"deadline",
				"reviewed_by",
				"reviewed_at",
			],
			incapacity.map((row) => ({
				leave_year: row.leaveYear,
				finding: row.finding,
				incapable_throughout_leave_year: row.incapableThroughoutLeaveYear,
				incapable_through_deadline: row.incapableThroughDeadline,
				basis: row.basis,
				deadline: instantText(row.deadline),
				reviewed_by: byUser(row.reviewedBy),
				reviewed_at: instantText(row.reviewedAt),
			})),
		),
		tablePart(
			"vacation_external_leave_notices",
			[
				"id",
				"leave_year",
				"days",
				"delivered_on",
				"delivery_method",
				"delivery_details",
				"deadline",
				"requested_to_take_leave",
				"warned_of_lapse",
				"supporting_documents",
				"attested_by",
				"attested_at",
			],
			externalNotices.map((row) => ({
				id: row.id,
				leave_year: row.leaveYear,
				days: row.days,
				delivered_on: row.deliveredOn,
				delivery_method: row.deliveryMethod,
				delivery_details: row.deliveryDetails,
				deadline: instantText(row.deadline),
				requested_to_take_leave: row.requestedToTakeLeave,
				warned_of_lapse: row.warnedOfLapse,
				supporting_documents: row.supportingDocuments,
				attested_by: byUser(row.attestedBy),
				attested_at: instantText(row.attestedAt),
			})),
		),
		tablePart(
			"vacation_z8_leave_notices",
			[
				"id",
				"leave_year",
				"days",
				"deadline",
				"deadline_basis",
				"recipient_email",
				"locale",
				"subject",
				"body_text",
				"body_html",
				"delivery_state",
				"delivery_failure",
				"prepared_by",
				"prepared_at",
				"sent_by",
				"queued_at",
				"delivered_at",
				"discarded_by",
				"discarded_at",
				"acknowledged_at",
			],
			z8Notices.map((row) => ({
				id: row.id,
				leave_year: row.leaveYear,
				days: row.days,
				deadline: instantText(row.deadline),
				deadline_basis: row.deadlineBasis,
				recipient_email: row.recipientEmail,
				locale: row.locale,
				subject: row.subject,
				body_text: row.bodyText,
				body_html: row.bodyHtml,
				delivery_state: row.deliveryState,
				delivery_failure: row.deliveryFailure,
				prepared_by: byUser(row.preparedBy),
				prepared_at: instantText(row.preparedAt),
				sent_by: byUser(row.sentBy),
				queued_at: instantText(row.queuedAt),
				delivered_at: instantText(row.deliveredAt),
				discarded_by: byUser(row.discardedBy),
				discarded_at: instantText(row.discardedAt),
				acknowledged_at: instantText(row.acknowledgedAt),
			})),
		),
		tablePart(
			"vacation_leave_opportunity_assessments",
			["notice_id", "basis", "assessed_by", "assessed_at"],
			assessments.map((row) => ({
				notice_id: row.externalNoticeId ?? row.z8NoticeId,
				basis: row.basis,
				assessed_by: byUser(row.assessedBy),
				assessed_at: instantText(row.assessedAt),
			})),
		),
		tablePart(
			"vacation_leave_notice_corrections",
			[
				"notice_id",
				"leave_year",
				"original_deadline",
				"corrected_deadline",
				"basis",
				"confirmed_by",
				"confirmed_at",
			],
			corrections.map((row) => ({
				notice_id: row.externalNoticeId ?? row.z8NoticeId,
				leave_year: row.leaveYear,
				original_deadline: instantText(row.originalDeadline),
				corrected_deadline: instantText(row.correctedDeadline),
				basis: row.basis,
				confirmed_by: byUser(row.confirmedBy),
				confirmed_at: instantText(row.confirmedAt),
			})),
		),
		tablePart(
			"vacation_leave_notice_expiries",
			[
				"id",
				"notice_id",
				"earning_year",
				"portion",
				"deadline",
				"covered_days",
				"expired_days",
				"expired_by",
				"expired_at",
			],
			expiries.map((row) => ({
				id: row.id,
				notice_id: row.noticeId,
				earning_year: row.earningYear,
				portion: row.portion,
				deadline: instantText(row.deadline),
				covered_days: row.coveredDays,
				expired_days: row.expiredDays,
				expired_by: actor(row.expiredBy),
				expired_at: instantText(row.expiredAt),
			})),
		),
		tablePart(
			"vacation_leave_notice_expiry_reversals",
			[
				"expiry_id",
				"earning_year",
				"portion",
				"restored_days",
				"restored_into_year",
				"restored_in_place",
				"reversed_by",
				"reversed_at",
			],
			reversals.map((row) => ({
				expiry_id: row.expiryId,
				earning_year: row.earningYear,
				portion: row.portion,
				restored_days: row.restoredDays,
				restored_into_year: row.restoredIntoYear,
				restored_in_place: row.restoredInPlace,
				reversed_by: byUser(row.reversedBy),
				reversed_at: instantText(row.reversedAt),
			})),
		),
	];
}
