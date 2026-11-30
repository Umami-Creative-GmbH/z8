import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import {
	employee,
	type ExternalLeaveNoticeDeliveryMethod,
	vacationExternalLeaveNotice,
	vacationLeaveOpportunityAssessment,
} from "@/db/schema";
import { calendarYearAt, instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import {
	type CoverableLeaveNotice,
	engineAlignedLeaveNoticeCoverage,
	type LeaveYearNoticeCoverage,
	outstandingDaysByLeaveYear,
	type WeighedLeaveNotice,
} from "./leave-notice-coverage";
import { loadNoticeExpiryEvidence } from "./notice-expiry-store";
import type { VacationBalance } from "./types";
import {
	isLeaveNoticeSuspended,
	type LeaveExpiryHistoryEntry,
	type LeaveNoticeCorrectionRecord,
	loadLeaveExpiryHistory,
	loadLeaveNoticeCorrections,
	refuseUnlessCorrectionMatches,
} from "./leave-notice-correction-store";
import type { LeaveNoticeProposal } from "./leave-notice-proposal";
import {
	loadDeliveredLeaveNotice,
	refuseUnlessDeadlineAfterLeaveYear,
} from "./leave-notice-lookup";
import { LeaveNoticeRefused } from "./leave-notice-refusal";
import { leaveYearUsageSince, loadVacationBalances } from "./vacation-balance-store";
import {
	endOfLocalDate,
	type LeaveOpportunityAssessmentRecord,
	loadLeaveNoticeProposals,
	loadOpportunityAssessments,
	loadZ8LeaveNotices,
	type Z8LeaveNoticeRecord,
} from "./z8-leave-notice-store";

export type {
	LeaveExpiryHistoryEntry,
	LeaveNoticeCorrectionRecord,
	LeaveNoticeCorrectionStatus,
} from "./leave-notice-correction-store";
export { outstandingDaysByLeaveYear } from "./leave-notice-coverage";
export { type LeaveNoticeRefusalCode, LeaveNoticeRefused } from "./leave-notice-refusal";
export type {
	LeaveOpportunityAssessmentRecord,
	Z8LeaveNoticeRecord,
} from "./z8-leave-notice-store";
import { roundLeaveDays as round2 } from "./leave-item-key";

/** A stored external leave notice with its opportunity assessment, if documented. */
export interface ExternalLeaveNoticeRecord {
	id: string;
	employeeId: string;
	leaveYear: number;
	days: number;
	deliveredOn: string;
	deliveryMethod: ExternalLeaveNoticeDeliveryMethod;
	deliveryDetails: string | null;
	/** Last valid instant of the stated deadline. */
	deadline: Date;
	/** The stated deadline as an organization-local date, valid through its end. */
	deadlineDate: string;
	timezone: string;
	requestedToTakeLeave: boolean;
	warnedOfLapse: boolean;
	supportingDocuments: string | null;
	attestedByName: string | null;
	attestedAt: Date;
	opportunity: LeaveOpportunityAssessmentRecord | null;
	/** The deadline correction (#2086) this notice gives as the corrected notice. */
	correctionId: string | null;
}

function trimmed(value: string | null | undefined): string | null {
	return value?.trim() || null;
}

/**
 * Records HR's dated attestation of a leave notice given outside Z8 to an employee of the
 * organization. The notice must have asked the employee to take the days and warned that unused
 * days could lapse; it was given by the organization-local date `deliveredOn`, no later than
 * today, for a leave year no later than that date's year, with a deadline after it.
 */
export async function recordExternalLeaveNotice(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		leaveYear: number;
		days: number;
		deliveredOn: string;
		deliveryMethod: ExternalLeaveNoticeDeliveryMethod;
		deliveryDetails: string | null;
		deadline: string;
		requestedToTakeLeave: boolean;
		warnedOfLapse: boolean;
		supportingDocuments: string | null;
		/** The deadline correction (#2086) this notice gives as the corrected notice. */
		correctionId?: string | null;
		timezone: string;
		attestedBy: string;
		attestedAt: Date;
	},
): Promise<ExternalLeaveNoticeRecord> {
	if (!input.requestedToTakeLeave || !input.warnedOfLapse)
		throw new LeaveNoticeRefused(
			"notice_incomplete",
			"A leave notice must ask the employee to take the days and warn that unused days can lapse.",
		);
	const deliveryDetails = trimmed(input.deliveryDetails);
	if (input.deliveryMethod === "other" && !deliveryDetails)
		throw new LeaveNoticeRefused("delivery_details_required", "Describe how the notice was given.");
	const deliveredOn = Temporal.PlainDate.from(input.deliveredOn);
	const deadline = Temporal.PlainDate.from(input.deadline);
	const today = plainDateAt(instantFromDate(input.attestedAt), input.timezone);
	if (Temporal.PlainDate.compare(deliveredOn, today) > 0)
		throw new LeaveNoticeRefused(
			"delivered_in_future",
			"A notice can only be attested once it was given.",
		);
	if (Temporal.PlainDate.compare(deadline, deliveredOn) <= 0)
		throw new LeaveNoticeRefused(
			"deadline_not_after_delivery",
			"The deadline must be after the day the notice was given.",
		);
	if (input.leaveYear > deliveredOn.year)
		throw new LeaveNoticeRefused(
			"leave_year_after_delivery",
			"A notice can only cover leave of its delivery year or earlier.",
		);
	refuseUnlessDeadlineAfterLeaveYear(input.leaveYear, deadline);
	const [target] = await database
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		);
	if (!target) throw new LeaveNoticeRefused("employee_not_found", "Employee not found.");
	if (input.correctionId)
		await refuseUnlessCorrectionMatches(database, {
			organizationId: input.organizationId,
			employeeId: target.id,
			correctionId: input.correctionId,
			leaveYear: input.leaveYear,
			deadline,
		});
	const [recorded] = await database
		.insert(vacationExternalLeaveNotice)
		.values({
			organizationId: input.organizationId,
			employeeId: target.id,
			leaveYear: input.leaveYear,
			days: String(round2(input.days)),
			deliveredOn: deliveredOn.toString(),
			deliveryMethod: input.deliveryMethod,
			deliveryDetails,
			deadline: endOfLocalDate(deadline, input.timezone),
			timezone: input.timezone,
			requestedToTakeLeave: true,
			warnedOfLapse: true,
			supportingDocuments: trimmed(input.supportingDocuments),
			attestedBy: input.attestedBy,
			attestedAt: input.attestedAt,
			correctionId: input.correctionId ?? null,
		})
		.returning({ id: vacationExternalLeaveNotice.id });
	const notices = await loadExternalLeaveNotices(database, {
		organizationId: input.organizationId,
		employeeIds: [target.id],
	});
	return notices
		.get(target.id)
		?.find((notice) => notice.id === recorded.id) as ExternalLeaveNoticeRecord;
}

/**
 * Records HR's finding, with its basis, that the employee had a real opportunity to take the days
 * a leave notice of the organization covers by its deadline. Once per notice. The notice is an
 * external notice or a Z8 notice whose delivery is confirmed (#2083); a Z8 notice that is
 * prepared, queued, failed or of unknown delivery cannot support it.
 */
export async function documentLeaveOpportunity(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		noticeId: string;
		basis: string;
		assessedBy: string;
		assessedAt: Date;
	},
): Promise<{ noticeId: string; employeeId: string; basis: string; assessedAt: Date }> {
	const basis = input.basis.trim();
	if (!basis)
		throw new LeaveNoticeRefused(
			"basis_required",
			"Record why the employee could take the covered days by the deadline.",
		);
	const target = await loadDeliveredLeaveNotice(database, {
		organizationId: input.organizationId,
		noticeId: input.noticeId,
		undeliveredMessage:
			"Only a notice whose delivery is confirmed can support the opportunity to take leave.",
	});
	// A notice must leave time to take the days before its deadline (CJEU C-684/16).
	if (Temporal.PlainDate.compare(target.deadlineDate, target.deliveredOn) <= 0)
		throw new LeaveNoticeRefused(
			"deadline_not_after_delivery",
			"This notice reached the employee on or after its deadline, so it cannot support expiry.",
		);
	// Once the deadline's year ended, its year-end carried the days on without a deadline; a new
	// notice for the year now holding them is needed (ADR 0010).
	if (
		plainDateAt(instantFromDate(input.assessedAt), target.timezone).year > target.deadlineDate.year
	)
		throw new LeaveNoticeRefused(
			"deadline_year_ended",
			"The year of this notice's deadline has ended and its days were carried on. Give a new notice for them.",
		);
	if (
		await isLeaveNoticeSuspended(database, {
			organizationId: input.organizationId,
			noticeId: target.id,
		})
	)
		throw new LeaveNoticeRefused(
			"notice_suspended",
			"This notice's deadline was corrected; document the opportunity on the corrected notice.",
		);
	const [assessed] = await database
		.insert(vacationLeaveOpportunityAssessment)
		.values({
			organizationId: input.organizationId,
			externalNoticeId: target.source === "external" ? target.id : null,
			z8NoticeId: target.source === "z8" ? target.id : null,
			basis,
			assessedBy: input.assessedBy,
			assessedAt: input.assessedAt,
		})
		.onConflictDoNothing()
		.returning();
	if (!assessed)
		throw new LeaveNoticeRefused(
			"already_assessed",
			"The opportunity to take this notice's days is already documented.",
		);
	return {
		noticeId: target.id,
		employeeId: target.employeeId,
		basis: assessed.basis,
		assessedAt: assessed.assessedAt,
	};
}

/** Each employee's external leave notices with their assessments, oldest delivery first. */
export async function loadExternalLeaveNotices(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[] },
): Promise<Map<string, ExternalLeaveNoticeRecord[]>> {
	if (!input.employeeIds.length) return new Map();
	const notices = await database
		.select({ notice: vacationExternalLeaveNotice, attestedByName: user.name })
		.from(vacationExternalLeaveNotice)
		.leftJoin(user, eq(user.id, vacationExternalLeaveNotice.attestedBy))
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
				inArray(vacationExternalLeaveNotice.employeeId, [...input.employeeIds]),
			),
		)
		.orderBy(
			asc(vacationExternalLeaveNotice.deliveredOn),
			asc(vacationExternalLeaveNotice.attestedAt),
		);
	if (!notices.length) return new Map();
	const byNotice = await loadOpportunityAssessments(database, {
		organizationId: input.organizationId,
		noticeIds: notices.map((row) => row.notice.id),
		source: "external",
	});
	const result = new Map<string, ExternalLeaveNoticeRecord[]>();
	for (const { notice, attestedByName } of notices) {
		const record: ExternalLeaveNoticeRecord = {
			id: notice.id,
			employeeId: notice.employeeId,
			leaveYear: notice.leaveYear,
			days: Number(notice.days),
			deliveredOn: notice.deliveredOn,
			deliveryMethod: notice.deliveryMethod,
			deliveryDetails: notice.deliveryDetails,
			deadline: notice.deadline,
			deadlineDate: plainDateAt(instantFromDate(notice.deadline), notice.timezone).toString(),
			timezone: notice.timezone,
			requestedToTakeLeave: notice.requestedToTakeLeave,
			warnedOfLapse: notice.warnedOfLapse,
			supportingDocuments: notice.supportingDocuments,
			attestedByName,
			attestedAt: notice.attestedAt,
			opportunity: byNotice.get(notice.id) ?? null,
			correctionId: notice.correctionId,
		};
		result.set(notice.employeeId, [...(result.get(notice.employeeId) ?? []), record]);
	}
	return result;
}

/**
 * Every leave notice of each employee that can cover outstanding days: external notices and Z8
 * notices whose delivery is confirmed, delivered on the organization-local date of delivery.
 * Prepared, discarded, queued, failed and unknown Z8 notices never cover days, and neither does a
 * notice whose deadline HR corrected (`suspended`, #2086).
 */
export function coverableLeaveNotices(
	allExternal: readonly ExternalLeaveNoticeRecord[],
	allZ8: readonly Z8LeaveNoticeRecord[],
	suspended: ReadonlySet<string> = new Set(),
): CoverableLeaveNotice[] {
	const external = allExternal.filter((notice) => !suspended.has(notice.id));
	const z8 = allZ8.filter((notice) => !suspended.has(notice.id));
	return [
		...external.map((notice) => ({
			id: notice.id,
			leaveYear: notice.leaveYear,
			days: notice.days,
			deliveredOn: notice.deliveredOn,
			deadline: instantFromDate(notice.deadline),
			opportunityDocumented: notice.opportunity !== null,
		})),
		...z8.flatMap((notice) =>
			notice.deliveryState === "delivered" && notice.deliveredAt
				? [
						{
							id: notice.id,
							leaveYear: notice.leaveYear,
							days: notice.days,
							deliveredOn: plainDateAt(
								instantFromDate(notice.deliveredAt),
								notice.timezone,
							).toString(),
							deadline: instantFromDate(notice.deadline),
							opportunityDocumented: notice.opportunity !== null,
						},
					]
				: [],
		),
	];
}

/**
 * An employee's leave notices (external and Z8) and, when their vacation balance is known, the
 * Z8 notices Z8 proposes and which outstanding days of each leave year the notices cover in the
 * organization-local current year.
 */
export async function loadEmployeeLeaveNotices(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		timezone: string;
		currentDate: Date;
		/** The viewer may see the employee's § 208 restorations in the history (#2141). */
		includeSevereDisabilityRestorations?: boolean;
	},
): Promise<{
	year: number;
	timezone: string;
	notices: ExternalLeaveNoticeRecord[];
	z8Notices: Z8LeaveNoticeRecord[];
	proposals: LeaveNoticeProposal[];
	coverage: LeaveYearNoticeCoverage[] | null;
	/** Deadline corrections of the employee's notices (#2086). */
	corrections: LeaveNoticeCorrectionRecord[];
	/** Expiries of carried leave and their reversals, oldest first (#2086). */
	expiryHistory: LeaveExpiryHistoryEntry[];
}> {
	const now = instantFromDate(input.currentDate);
	const year = calendarYearAt(now, input.timezone);
	const scope = { organizationId: input.organizationId, employeeIds: [input.employeeId] };
	const notices = (await loadExternalLeaveNotices(database, scope)).get(input.employeeId) ?? [];
	const z8Notices = (await loadZ8LeaveNotices(database, scope)).get(input.employeeId) ?? [];
	const corrections =
		(await loadLeaveNoticeCorrections(database, scope)).get(input.employeeId) ?? [];
	const expiryHistory = await loadLeaveExpiryHistory(database, {
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		includeSevereDisabilityRestorations: input.includeSevereDisabilityRestorations,
	});
	const { balances } = await loadVacationBalances(database, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year,
		timezone: input.timezone,
		currentDate: input.currentDate,
	});
	const balance = balances.get(input.employeeId);
	return {
		year,
		timezone: input.timezone,
		notices,
		z8Notices,
		proposals: balance
			? await loadLeaveNoticeProposals(database, {
					organizationId: input.organizationId,
					employeeId: input.employeeId,
					balance,
					timezone: input.timezone,
					today: plainDateAt(now, input.timezone),
				})
			: [],
		coverage: balance
			? await coverageAlignedWithExpiry(database, {
					organizationId: input.organizationId,
					employeeId: input.employeeId,
					timezone: input.timezone,
					balance,
					coverable: coverableLeaveNotices(
						notices,
						z8Notices,
						new Set(corrections.map((correction) => correction.noticeId)),
					),
				})
			: null,
		corrections,
		expiryHistory,
	};
}

/**
 * Which outstanding days the employee's notices cover, as the expiry job will date them (#2084):
 * the balance's notice-dated days for notices due this year, and a projection for the others.
 */
async function coverageAlignedWithExpiry(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		timezone: string;
		balance: VacationBalance;
		coverable: readonly CoverableLeaveNotice[];
	},
): Promise<LeaveYearNoticeCoverage[]> {
	const { debits } = await loadNoticeExpiryEvidence(database, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
	});
	const spent = new Set((debits.get(input.employeeId) ?? []).map((debit) => debit.noticeId));
	const dated = new Map<string, number>();
	for (const row of input.balance.earningYears ?? [])
		if (row.noticeId && !row.expired)
			dated.set(row.noticeId, round2((dated.get(row.noticeId) ?? 0) + row.remainingDays));
	const weighed: WeighedLeaveNotice[] = [];
	// One after another: `database` may be one connection.
	for (const notice of input.coverable)
		weighed.push({
			...notice,
			spent: spent.has(notice.id),
			usedSinceDelivery: spent.has(notice.id)
				? 0
				: await leaveYearUsageSince(database, {
						organizationId: input.organizationId,
						employeeId: input.employeeId,
						leaveYear: notice.leaveYear,
						since: notice.deliveredOn,
						untilYear: input.balance.year + 1,
						timezone: input.timezone,
					}),
		});
	return engineAlignedLeaveNoticeCoverage({
		year: input.balance.year,
		timezone: input.timezone,
		outstanding: outstandingDaysByLeaveYear(input.balance),
		dated,
		notices: weighed,
	});
}
