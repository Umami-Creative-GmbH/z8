import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { organization, user } from "@/db/auth-schema";
import {
	employee,
	vacationLeaveOpportunityAssessment,
	vacationZ8LeaveNotice,
	type Z8LeaveNoticeDeliveryState,
} from "@/db/schema";
import { getOrganizationBaseUrl } from "@/lib/app-url";
import {
	calendarYearAt,
	dateFromInstant,
	instantFromDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import { resolveRecipientNotificationLocale } from "@/lib/notifications/recipient-locale";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { loadCarriedEarningYearLeave } from "./earning-year-leave-store";
import { outstandingDaysByLeaveYear } from "./leave-notice-coverage";
import { type LeaveNoticeProposal, proposeLeaveNotices } from "./leave-notice-proposal";
import { refuseUnlessCorrectionMatches } from "./leave-notice-correction-store";
import { refuseUnlessDeadlineAfterLeaveYear } from "./leave-notice-lookup";
import { LeaveNoticeRefused } from "./leave-notice-refusal";
import type { VacationBalance } from "./types";
import { loadVacationBalances } from "./vacation-balance-store";
import { composeZ8LeaveNotice } from "./z8-leave-notice-content";
import { roundLeaveDays as round2 } from "./leave-item-key";

/** HR's documented opportunity to take the days a notice covers. */
export interface LeaveOpportunityAssessmentRecord {
	basis: string;
	assessedByName: string | null;
	assessedAt: Date;
}

/** A Z8 leave notice as HR reviews it: the exact text and where its delivery stands. */
export interface Z8LeaveNoticeRecord {
	id: string;
	employeeId: string;
	leaveYear: number;
	days: number;
	/** Last valid instant of the confirmed deadline. */
	deadline: Date;
	/** The confirmed deadline as an organization-local date, valid through its end. */
	deadlineDate: string;
	/** The organization-local deadline Z8 proposed. */
	proposedDeadline: string;
	deadlineBasis: string;
	timezone: string;
	recipientEmail: string;
	locale: string;
	subject: string;
	bodyText: string;
	preparedByName: string | null;
	preparedAt: Date;
	deliveryState: Z8LeaveNoticeDeliveryState;
	deliveryFailure: string | null;
	queuedAt: Date | null;
	/** Confirmed delivery: when the email transport accepted the notice. */
	deliveredAt: Date | null;
	discardedAt: Date | null;
	acknowledgedAt: Date | null;
	opportunity: LeaveOpportunityAssessmentRecord | null;
	/** The deadline correction (#2086) this notice gives as the corrected notice. */
	correctionId: string | null;
}

import { endOfLocalDate } from "./leave-notice-lookup";

export { endOfLocalDate };

/** Each notice's opportunity assessment, by the notice it documents. */
export async function loadOpportunityAssessments(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; noticeIds: readonly string[]; source: "external" | "z8" },
): Promise<Map<string, LeaveOpportunityAssessmentRecord>> {
	if (!input.noticeIds.length) return new Map();
	const column =
		input.source === "external"
			? vacationLeaveOpportunityAssessment.externalNoticeId
			: vacationLeaveOpportunityAssessment.z8NoticeId;
	const rows = await database
		.select({ assessment: vacationLeaveOpportunityAssessment, assessedByName: user.name })
		.from(vacationLeaveOpportunityAssessment)
		.leftJoin(user, eq(user.id, vacationLeaveOpportunityAssessment.assessedBy))
		.where(
			and(
				eq(vacationLeaveOpportunityAssessment.organizationId, input.organizationId),
				inArray(column, [...input.noticeIds]),
			),
		);
	const result = new Map<string, LeaveOpportunityAssessmentRecord>();
	for (const { assessment, assessedByName } of rows) {
		const noticeId =
			input.source === "external" ? assessment.externalNoticeId : assessment.z8NoticeId;
		if (noticeId)
			result.set(noticeId, {
				basis: assessment.basis,
				assessedByName,
				assessedAt: assessment.assessedAt,
			});
	}
	return result;
}

/** Each employee's Z8 leave notices in every delivery state, oldest first. */
export async function loadZ8LeaveNotices(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[] },
): Promise<Map<string, Z8LeaveNoticeRecord[]>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select({ notice: vacationZ8LeaveNotice, preparedByName: user.name })
		.from(vacationZ8LeaveNotice)
		.leftJoin(user, eq(user.id, vacationZ8LeaveNotice.preparedBy))
		.where(
			and(
				eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
				inArray(vacationZ8LeaveNotice.employeeId, [...input.employeeIds]),
			),
		)
		.orderBy(asc(vacationZ8LeaveNotice.preparedAt), asc(vacationZ8LeaveNotice.id));
	if (!rows.length) return new Map();
	const assessments = await loadOpportunityAssessments(database, {
		organizationId: input.organizationId,
		noticeIds: rows.map((row) => row.notice.id),
		source: "z8",
	});
	const result = new Map<string, Z8LeaveNoticeRecord[]>();
	for (const { notice, preparedByName } of rows) {
		const record = z8NoticeRecord(notice, preparedByName, assessments.get(notice.id) ?? null);
		result.set(notice.employeeId, [...(result.get(notice.employeeId) ?? []), record]);
	}
	return result;
}

function z8NoticeRecord(
	notice: typeof vacationZ8LeaveNotice.$inferSelect,
	preparedByName: string | null,
	opportunity: LeaveOpportunityAssessmentRecord | null,
): Z8LeaveNoticeRecord {
	return {
		id: notice.id,
		employeeId: notice.employeeId,
		leaveYear: notice.leaveYear,
		days: Number(notice.days),
		deadline: notice.deadline,
		deadlineDate: plainDateAt(instantFromDate(notice.deadline), notice.timezone).toString(),
		proposedDeadline: notice.proposedDeadline,
		deadlineBasis: notice.deadlineBasis,
		timezone: notice.timezone,
		recipientEmail: notice.recipientEmail,
		locale: notice.locale,
		subject: notice.subject,
		bodyText: notice.bodyText,
		preparedByName,
		preparedAt: notice.preparedAt,
		deliveryState: notice.deliveryState,
		deliveryFailure: notice.deliveryFailure,
		queuedAt: notice.queuedAt,
		deliveredAt: notice.deliveredAt,
		discardedAt: notice.discardedAt,
		acknowledgedAt: notice.acknowledgedAt,
		opportunity,
		correctionId: notice.correctionId,
	};
}

async function loadZ8LeaveNotice(
	database: AbsenceDaysDatabase,
	organizationId: string,
	noticeId: string,
): Promise<Z8LeaveNoticeRecord> {
	const [row] = await database
		.select({ notice: vacationZ8LeaveNotice, preparedByName: user.name })
		.from(vacationZ8LeaveNotice)
		.leftJoin(user, eq(user.id, vacationZ8LeaveNotice.preparedBy))
		.where(
			and(
				eq(vacationZ8LeaveNotice.id, noticeId),
				eq(vacationZ8LeaveNotice.organizationId, organizationId),
			),
		);
	if (!row) throw new LeaveNoticeRefused("notice_not_found", "Leave notice not found.");
	const assessments = await loadOpportunityAssessments(database, {
		organizationId,
		noticeIds: [noticeId],
		source: "z8",
	});
	return z8NoticeRecord(row.notice, row.preparedByName, assessments.get(noticeId) ?? null);
}

/**
 * The Z8 leave notices Z8 proposes from a vacation balance: per leave year with outstanding days,
 * those days and a deadline (the carried leave's configured policy deadline when one is ahead).
 */
export async function loadLeaveNoticeProposals(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		balance: VacationBalance;
		timezone: string;
		today: Temporal.PlainDate;
	},
): Promise<LeaveNoticeProposal[]> {
	const carried =
		(
			await loadCarriedEarningYearLeave(database, {
				organizationId: input.organizationId,
				employeeIds: [input.employeeId],
				receivingYear: input.balance.year,
			})
		).get(input.employeeId) ?? [];
	const configuredDeadlines = new Map<number, Temporal.PlainDate>();
	for (const leave of carried) {
		if (leave.carriedForward || !leave.configuredExpiry) continue;
		const date = plainDateAt(leave.configuredExpiry, input.timezone);
		const known = configuredDeadlines.get(leave.earningYear);
		if (!known || Temporal.PlainDate.compare(date, known) < 0)
			configuredDeadlines.set(leave.earningYear, date);
	}
	return proposeLeaveNotices({
		outstanding: outstandingDaysByLeaveYear(input.balance),
		configuredDeadlines,
		today: input.today,
	});
}

/**
 * Z8 prepares the leave notice for an employee of the organization and one leave year, with the
 * leave year's outstanding days and the deadline HR confirmed and the basis HR recorded for it.
 * The notice is written in the employee's recipient language and kept exactly as it will be sent;
 * nothing is sent until HR sends it.
 */
export async function prepareZ8LeaveNotice(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		leaveYear: number;
		deadline: string;
		deadlineBasis: string;
		/** The deadline correction (#2086) this notice gives as the corrected notice. */
		correctionId?: string | null;
		timezone: string;
		preparedBy: string;
		preparedAt: Date;
	},
): Promise<Z8LeaveNoticeRecord> {
	const deadlineBasis = input.deadlineBasis.trim();
	if (!deadlineBasis)
		throw new LeaveNoticeRefused(
			"deadline_basis_required",
			"Record why this deadline applies to the noticed days.",
		);
	const deadline = Temporal.PlainDate.from(input.deadline);
	const now = instantFromDate(input.preparedAt);
	const today = plainDateAt(now, input.timezone);
	if (Temporal.PlainDate.compare(deadline, today) <= 0)
		throw new LeaveNoticeRefused(
			"deadline_not_after_today",
			"The deadline must be after today so the employee can still take the days.",
		);
	refuseUnlessDeadlineAfterLeaveYear(input.leaveYear, deadline);
	const [target] = await database
		.select({
			id: employee.id,
			userId: employee.userId,
			firstName: employee.firstName,
			lastName: employee.lastName,
			userName: user.name,
			email: user.email,
			organizationName: organization.name,
		})
		.from(employee)
		.innerJoin(user, eq(user.id, employee.userId))
		.innerJoin(organization, eq(organization.id, employee.organizationId))
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		);
	if (!target) throw new LeaveNoticeRefused("employee_not_found", "Employee not found.");
	const correction = input.correctionId
		? await refuseUnlessCorrectionMatches(database, {
				organizationId: input.organizationId,
				employeeId: target.id,
				correctionId: input.correctionId,
				leaveYear: input.leaveYear,
				deadline,
			})
		: undefined;
	const { balances } = await loadVacationBalances(database, {
		organizationId: input.organizationId,
		employeeIds: [target.id],
		year: calendarYearAt(now, input.timezone),
		timezone: input.timezone,
		currentDate: input.preparedAt,
	});
	const balance = balances.get(target.id);
	const proposal = balance
		? (
				await loadLeaveNoticeProposals(database, {
					organizationId: input.organizationId,
					employeeId: target.id,
					balance,
					timezone: input.timezone,
					today,
				})
			).find((candidate) => candidate.leaveYear === input.leaveYear)
		: undefined;
	if (!proposal)
		throw new LeaveNoticeRefused(
			"no_outstanding_days",
			"The employee has no outstanding days of this leave year.",
		);
	const days = round2(proposal.outstandingDays);
	const composed = await composeZ8LeaveNotice({
		locale: await resolveRecipientNotificationLocale({
			userId: target.userId,
			organizationId: input.organizationId,
		}),
		employeeName:
			[target.firstName, target.lastName].filter(Boolean).join(" ").trim() || target.userName,
		organizationName: target.organizationName,
		leaveYear: input.leaveYear,
		days,
		deadline,
		replacesDeadline: correction?.originalDeadlineDate,
		actionUrl: new URL("/absences", await getOrganizationBaseUrl(input.organizationId)).toString(),
	});
	const [prepared] = await database
		.insert(vacationZ8LeaveNotice)
		.values({
			organizationId: input.organizationId,
			employeeId: target.id,
			leaveYear: input.leaveYear,
			days: String(days),
			deadline: endOfLocalDate(deadline, input.timezone),
			timezone: input.timezone,
			proposedDeadline: proposal.proposedDeadline,
			deadlineBasis,
			recipientEmail: target.email,
			locale: composed.locale,
			subject: composed.subject,
			bodyText: composed.bodyText,
			bodyHtml: composed.bodyHtml,
			preparedBy: input.preparedBy,
			preparedAt: input.preparedAt,
			correctionId: input.correctionId ?? null,
		})
		.returning({ id: vacationZ8LeaveNotice.id });
	return loadZ8LeaveNotice(database, input.organizationId, prepared.id);
}

async function refuseUnlessPrepared(
	database: AbsenceDaysDatabase,
	organizationId: string,
	noticeId: string,
): Promise<never> {
	await loadZ8LeaveNotice(database, organizationId, noticeId);
	throw new LeaveNoticeRefused(
		"notice_not_prepared",
		"This leave notice was already sent or discarded.",
	);
}

/**
 * HR sends a prepared Z8 leave notice of the organization, exactly as prepared, by email. The
 * notice is claimed (`queued`) and committed before the transport is called, so it is sent at most
 * once. Only the transport's acceptance confirms delivery and records its time; a rejected or
 * unavailable email is `failed`, an ambiguous outcome `unknown`, and neither is sent again.
 */
export async function sendZ8LeaveNotice(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; noticeId: string; sentBy: string; clock?: () => Date },
): Promise<Z8LeaveNoticeRecord> {
	const clock = input.clock ?? (() => new Date());
	const scoped = and(
		eq(vacationZ8LeaveNotice.id, input.noticeId),
		eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
	);
	// A notice delivered on or after its deadline gives no time to take the days (CJEU C-684/16:
	// in time), so it is never sent; HR discards it and prepares a new one.
	const [pending] = await database
		.select({ deadline: vacationZ8LeaveNotice.deadline, timezone: vacationZ8LeaveNotice.timezone })
		.from(vacationZ8LeaveNotice)
		.where(and(scoped, eq(vacationZ8LeaveNotice.deliveryState, "prepared")));
	if (
		pending &&
		Temporal.PlainDate.compare(
			plainDateAt(instantFromDate(pending.deadline), pending.timezone),
			plainDateAt(instantFromDate(clock()), pending.timezone),
		) <= 0
	)
		throw new LeaveNoticeRefused(
			"deadline_not_after_today",
			"This notice's deadline is no longer ahead. Discard it and prepare a new notice.",
		);
	const [claimed] = await database
		.update(vacationZ8LeaveNotice)
		.set({ deliveryState: "queued", queuedAt: clock(), sentBy: input.sentBy })
		.where(and(scoped, eq(vacationZ8LeaveNotice.deliveryState, "prepared")))
		.returning();
	if (!claimed) return refuseUnlessPrepared(database, input.organizationId, input.noticeId);
	const whileQueued = and(scoped, eq(vacationZ8LeaveNotice.deliveryState, "queued"));
	try {
		const result = await sendEmail(
			{
				to: claimed.recipientEmail,
				subject: claimed.subject,
				html: claimed.bodyHtml,
				organizationId: input.organizationId,
				idempotencyKey: `vacation-z8-leave-notice:${claimed.id}`,
			},
			{ durable: true },
		);
		await database
			.update(vacationZ8LeaveNotice)
			.set(
				result.success
					? {
							deliveryState: "delivered",
							deliveredAt: clock(),
							messageId: result.messageId ?? null,
						}
					: {
							deliveryState: "failed",
							deliveryFailure: result.unavailable ? "email_unavailable" : "transport_rejected",
						},
			)
			.where(whileQueued);
	} catch {
		await database
			.update(vacationZ8LeaveNotice)
			.set({ deliveryState: "unknown", deliveryFailure: "transport_error" })
			.where(whileQueued);
	}
	return loadZ8LeaveNotice(database, input.organizationId, input.noticeId);
}

/** HR discards a prepared Z8 leave notice of the organization; it is kept, never sent. */
export async function discardZ8LeaveNotice(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; noticeId: string; discardedBy: string; discardedAt: Date },
): Promise<Z8LeaveNoticeRecord> {
	const [discarded] = await database
		.update(vacationZ8LeaveNotice)
		.set({
			deliveryState: "discarded",
			discardedAt: input.discardedAt,
			discardedBy: input.discardedBy,
		})
		.where(
			and(
				eq(vacationZ8LeaveNotice.id, input.noticeId),
				eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
				eq(vacationZ8LeaveNotice.deliveryState, "prepared"),
			),
		)
		.returning({ id: vacationZ8LeaveNotice.id });
	if (!discarded) return refuseUnlessPrepared(database, input.organizationId, input.noticeId);
	return loadZ8LeaveNotice(database, input.organizationId, input.noticeId);
}

/** A delivered Z8 leave notice as its employee sees it. */
export interface OwnLeaveNoticeRecord {
	id: string;
	leaveYear: number;
	days: number;
	deadlineDate: string;
	subject: string;
	bodyText: string;
	deliveredAt: Date;
	acknowledgedAt: Date | null;
}

/** The employee's own delivered Z8 leave notices in the organization, newest first. */
export async function loadOwnLeaveNotices(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string },
): Promise<OwnLeaveNoticeRecord[]> {
	const rows = await database
		.select()
		.from(vacationZ8LeaveNotice)
		.where(
			and(
				eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
				eq(vacationZ8LeaveNotice.employeeId, input.employeeId),
				eq(vacationZ8LeaveNotice.deliveryState, "delivered"),
			),
		)
		.orderBy(asc(vacationZ8LeaveNotice.deliveredAt));
	return rows.toReversed().map((notice) => ({
		id: notice.id,
		leaveYear: notice.leaveYear,
		days: Number(notice.days),
		deadlineDate: plainDateAt(instantFromDate(notice.deadline), notice.timezone).toString(),
		subject: notice.subject,
		bodyText: notice.bodyText,
		deliveredAt: notice.deliveredAt as Date,
		acknowledgedAt: notice.acknowledgedAt,
	}));
}

/**
 * The employee acknowledges their own delivered Z8 leave notice, once. Optional: notice is
 * established by delivery, never by the acknowledgement.
 */
export async function acknowledgeLeaveNotice(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; noticeId: string; acknowledgedAt: Date },
): Promise<{ noticeId: string; acknowledgedAt: Date }> {
	const own = and(
		eq(vacationZ8LeaveNotice.id, input.noticeId),
		eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
		eq(vacationZ8LeaveNotice.employeeId, input.employeeId),
		eq(vacationZ8LeaveNotice.deliveryState, "delivered"),
	);
	const [acknowledged] = await database
		.update(vacationZ8LeaveNotice)
		.set({ acknowledgedAt: input.acknowledgedAt })
		.where(and(own, isNull(vacationZ8LeaveNotice.acknowledgedAt)))
		.returning({
			id: vacationZ8LeaveNotice.id,
			acknowledgedAt: vacationZ8LeaveNotice.acknowledgedAt,
		});
	if (acknowledged)
		return { noticeId: acknowledged.id, acknowledgedAt: acknowledged.acknowledgedAt as Date };
	const [existing] = await database
		.select({ id: vacationZ8LeaveNotice.id })
		.from(vacationZ8LeaveNotice)
		.where(own);
	if (existing)
		throw new LeaveNoticeRefused("already_acknowledged", "You already acknowledged this notice.");
	throw new LeaveNoticeRefused("notice_not_found", "Leave notice not found.");
}
