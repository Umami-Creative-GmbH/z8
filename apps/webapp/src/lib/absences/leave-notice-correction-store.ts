import "server-only";
import { and, asc, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import { AuditAction } from "@/lib/audit-logger";
import {
	auditLog,
	employee,
	employeeVacationAllowance,
	type EarningYearLeavePortion,
	type LeaveNoticeSource,
	vacationEarningYearLeave,
	vacationExternalLeaveNotice,
	vacationLeaveNoticeCorrection,
	vacationLeaveNoticeExpiry,
	vacationLeaveNoticeExpiryReversal,
	vacationLeaveOpportunityAssessment,
	vacationZ8LeaveNotice,
} from "@/db/schema";
import { severeDisabilityLeaveReview } from "@/db/schema/severe-disability";
import { calendarYearAt, instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { canonicalVacationAllowanceOrder } from "./canonical-vacation-allowance";
import {
	endOfLocalDate,
	loadDeliveredLeaveNotice,
	refuseUnlessDeadlineAfterLeaveYear,
} from "./leave-notice-lookup";
import { LeaveNoticeRefused } from "./leave-notice-refusal";
import { roundLeaveDays as round2 } from "./leave-item-key";
import { sqlRows } from "@/db/sql-rows";

/** Where a correction stands on the way back to notice-based expiry. */
export type LeaveNoticeCorrectionStatus =
	/** No corrected notice was given yet: nothing of the incorrect notice can lapse. */
	| "awaiting_corrected_notice"
	/** The corrected notice was given; its opportunity to take leave is not documented yet. */
	| "awaiting_opportunity"
	/** A corrected notice with a documented opportunity covers the days again. */
	| "resolved";

/** HR's correction of a delivered leave notice's deadline (#2086). */
export interface LeaveNoticeCorrectionRecord {
	id: string;
	employeeId: string;
	noticeSource: LeaveNoticeSource;
	/** The incorrect notice, kept exactly as given. */
	noticeId: string;
	leaveYear: number;
	originalDeadline: Date;
	originalDeadlineDate: string;
	/** The deadline HR confirmed instead: its last valid instant. */
	correctedDeadline: Date;
	/** The corrected deadline as an organization-local date, valid through its end. */
	correctedDeadlineDate: string;
	timezone: string;
	basis: string;
	confirmedByName: string | null;
	confirmedAt: Date;
	/** The days the incorrect notice had expired that the correction restored. */
	restoredDays: number;
	status: LeaveNoticeCorrectionStatus;
}

/** One entry of an employee's leave expiry history: an expiry or the reversal of one. */
export type LeaveExpiryHistoryEntry =
	| {
			kind: "notice_expiry";
			id: string;
			at: Date;
			earningYear: number;
			portion: EarningYearLeavePortion;
			days: number;
			noticeSource: LeaveNoticeSource;
			noticeId: string;
			/** The notice's deadline as an organization-local date. */
			deadlineDate: string;
			/** Whether a correction of the notice restored these days. */
			reversed: boolean;
	  }
	| {
			kind: "deadline_expiry";
			id: string;
			at: Date;
			earningYear: number;
			portion: EarningYearLeavePortion;
			days: number;
	  }
	| {
			kind: "notice_expiry_reversal";
			id: string;
			at: Date;
			earningYear: number;
			portion: EarningYearLeavePortion;
			days: number;
			/** The vacation year the days count in again. */
			restoredIntoYear: number;
			expiryId: string;
			correctedDeadlineDate: string;
			basis: string;
			reversedByName: string | null;
	  }
	| {
			/**
			 * A historical § 208 difference HR restored (#2141): only for the employee and holders of
			 * the severe disability permission (`includeSevereDisabilityRestorations`).
			 */
			kind: "severe_disability_restoration";
			id: string;
			/** The decision. */
			at: Date;
			earningYear: number;
			portion: EarningYearLeavePortion;
			days: number;
			/** The vacation year the days count in. */
			restoredIntoYear: number;
	  };

/**
 * HR confirms that a delivered leave notice of the organization stated the wrong deadline (#2086).
 * The notice stays exactly as given, but it no longer counts as notice-based expiry evidence: its
 * days stay outstanding until a corrected notice stating `correctedDeadline` is given and HR
 * documents the employee's opportunity to take the days by then. Every expiry the notice already
 * made is reversed at once: exactly the expired days return to their original earning year, once.
 * Once per notice. Run it in a transaction: it locks the employee like the expiry job does.
 */
export async function correctLeaveNoticeDeadline(
	tx: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		noticeId: string;
		/** Organization-local corrected deadline (`YYYY-MM-DD`), valid through its end. */
		correctedDeadline: string;
		basis: string;
		timezone: string;
		confirmedBy: string;
		confirmedAt: Date;
	},
): Promise<{ correction: LeaveNoticeCorrectionRecord; restoredDays: number }> {
	const basis = input.basis.trim();
	if (!basis)
		throw new LeaveNoticeRefused(
			"correction_basis_required",
			"Record why the notice's deadline was wrong and the corrected one applies.",
		);
	const notice = await loadDeliveredLeaveNotice(tx, {
		organizationId: input.organizationId,
		noticeId: input.noticeId,
		// Any other Z8 notice gave the employee no deadline; it is simply prepared anew.
		undeliveredMessage: "Only a notice whose delivery is confirmed can be corrected.",
	});
	const corrected = Temporal.PlainDate.from(input.correctedDeadline);
	refuseUnlessDeadlineAfterLeaveYear(notice.leaveYear, corrected);
	const now = instantFromDate(input.confirmedAt);
	if (Temporal.PlainDate.compare(corrected, plainDateAt(now, input.timezone)) <= 0)
		throw new LeaveNoticeRefused(
			"deadline_not_after_today",
			"The deadline must be after today so the employee can still take the days.",
		);
	if (corrected.equals(notice.deadlineDate))
		throw new LeaveNoticeRefused(
			"deadline_unchanged",
			"The corrected deadline must differ from the notice's deadline.",
		);
	// The expiry job holds the same lock while it expires the employee's leave.
	await tx
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.id, notice.employeeId), eq(employee.organizationId, input.organizationId)),
		)
		.for("update");
	const [correction] = await tx
		.insert(vacationLeaveNoticeCorrection)
		.values({
			organizationId: input.organizationId,
			employeeId: notice.employeeId,
			externalNoticeId: notice.source === "external" ? input.noticeId : null,
			z8NoticeId: notice.source === "z8" ? input.noticeId : null,
			leaveYear: notice.leaveYear,
			originalDeadline: notice.deadline,
			correctedDeadline: endOfLocalDate(corrected, input.timezone),
			timezone: input.timezone,
			basis,
			confirmedBy: input.confirmedBy,
			confirmedAt: input.confirmedAt,
		})
		.onConflictDoNothing()
		.returning({ id: vacationLeaveNoticeCorrection.id });
	if (!correction)
		throw new LeaveNoticeRefused(
			"already_corrected",
			"This notice's deadline is already corrected; its expired days were restored then.",
		);
	const restoredDays = await reverseNoticeExpiries(tx, {
		organizationId: input.organizationId,
		employeeId: notice.employeeId,
		correctionId: correction.id,
		noticeSource: notice.source,
		noticeId: input.noticeId,
		currentYear: calendarYearAt(now, input.timezone),
		reversedBy: input.confirmedBy,
		reversedAt: input.confirmedAt,
	});
	// The audit trail shows the reversal beside the expiry it undoes (#2086).
	if (restoredDays > 0)
		await tx.insert(auditLog).values({
			organizationId: input.organizationId,
			entityId: notice.employeeId,
			entityType: "employee",
			employeeId: notice.employeeId,
			performedBy: input.confirmedBy,
			action: AuditAction.VACATION_CARRYOVER_EXPIRY_REVERSED,
			timestamp: input.confirmedAt,
			metadata: JSON.stringify({
				source: "leave_notice_correction",
				correctionId: correction.id,
				noticeSource: notice.source,
				noticeId: notice.id,
				leaveYear: notice.leaveYear,
				correctedDeadline: input.correctedDeadline,
				daysRestored: restoredDays,
				basis,
			}),
		});
	const records = await loadLeaveNoticeCorrections(tx, {
		organizationId: input.organizationId,
		employeeIds: [notice.employeeId],
	});
	return {
		correction: records
			.get(notice.employeeId)
			?.find((record) => record.id === correction.id) as LeaveNoticeCorrectionRecord,
		restoredDays,
	};
}

/**
 * Restores the days each notice-based expiry of the notice debited, once per expiry (the unique
 * reversal is the once-guard). While the earning-year row's receiving year is still current and the
 * row was not carried on, the days go back onto the row; when the row was carried on, onto its
 * descendant in the current year. Either way the current allowance's live carryover total grows
 * with them, so a corrected notice can cover them again. Otherwise they count as restored leave of
 * the same earning year in the current year.
 */
async function reverseNoticeExpiries(
	tx: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		correctionId: string;
		noticeSource: LeaveNoticeSource;
		noticeId: string;
		currentYear: number;
		reversedBy: string;
		reversedAt: Date;
	},
): Promise<number> {
	const expiries = await tx
		.select({
			id: vacationLeaveNoticeExpiry.id,
			leaveId: vacationLeaveNoticeExpiry.leaveId,
			expiredDays: vacationLeaveNoticeExpiry.expiredDays,
			earningYear: vacationEarningYearLeave.earningYear,
			earningPolicyId: vacationEarningYearLeave.earningPolicyId,
			portion: vacationEarningYearLeave.portion,
			receivingYear: vacationEarningYearLeave.receivingYear,
			carriedOn: sql<boolean>`exists (select 1 from ${vacationEarningYearLeave} as successor where successor.carried_from_id = ${vacationEarningYearLeave.id})`,
		})
		.from(vacationLeaveNoticeExpiry)
		.innerJoin(
			vacationEarningYearLeave,
			eq(vacationEarningYearLeave.id, vacationLeaveNoticeExpiry.leaveId),
		)
		.where(
			and(
				eq(vacationLeaveNoticeExpiry.organizationId, input.organizationId),
				eq(vacationLeaveNoticeExpiry.employeeId, input.employeeId),
				eq(vacationLeaveNoticeExpiry.noticeSource, input.noticeSource),
				eq(vacationLeaveNoticeExpiry.noticeId, input.noticeId),
				gt(vacationLeaveNoticeExpiry.expiredDays, "0"),
			),
		)
		.orderBy(asc(vacationLeaveNoticeExpiry.expiredAt), asc(vacationLeaveNoticeExpiry.id));
	let restored = 0;
	for (const expiry of expiries) {
		const days = round2(Number(expiry.expiredDays));
		// A row carried on since holds its undated days in a later row: the days go back onto that
		// row of the current year, where a corrected notice can date them again.
		const target =
			expiry.receivingYear === input.currentYear && !expiry.carriedOn
				? { id: expiry.leaveId, onOriginal: true }
				: expiry.carriedOn
					? await currentDescendant(tx, {
							organizationId: input.organizationId,
							leaveId: expiry.leaveId,
							year: input.currentYear,
						})
					: undefined;
		const allowance = target
			? await tx.query.employeeVacationAllowance.findFirst({
					where: and(
						eq(employeeVacationAllowance.employeeId, input.employeeId),
						eq(employeeVacationAllowance.year, input.currentYear),
					),
					orderBy: canonicalVacationAllowanceOrder(),
				})
			: undefined;
		const [reversal] = await tx
			.insert(vacationLeaveNoticeExpiryReversal)
			.values({
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				correctionId: input.correctionId,
				expiryId: expiry.id,
				leaveId: expiry.leaveId,
				earningYear: expiry.earningYear,
				earningPolicyId: expiry.earningPolicyId,
				portion: expiry.portion,
				restoredDays: String(days),
				restoredIntoYear: input.currentYear,
				restoredInPlace: allowance !== undefined,
				reversedBy: input.reversedBy,
				reversedAt: input.reversedAt,
			})
			.onConflictDoNothing()
			.returning({ id: vacationLeaveNoticeExpiryReversal.id });
		if (!reversal) continue;
		restored = round2(restored + days);
		if (!allowance || !target) continue;
		await tx
			.update(vacationEarningYearLeave)
			.set(
				target.onOriginal
					? { expiredDays: sql`${vacationEarningYearLeave.expiredDays} - ${String(days)}::numeric` }
					: { days: sql`${vacationEarningYearLeave.days} + ${String(days)}::numeric` },
			)
			.where(
				and(
					eq(vacationEarningYearLeave.id, target.id),
					eq(vacationEarningYearLeave.organizationId, input.organizationId),
					eq(vacationEarningYearLeave.employeeId, input.employeeId),
				),
			);
		await tx
			.update(employeeVacationAllowance)
			.set({
				customCarryoverDays: sql`coalesce(${employeeVacationAllowance.customCarryoverDays}, 0) + ${String(days)}::numeric`,
				updatedAt: input.reversedAt,
			})
			.where(eq(employeeVacationAllowance.id, allowance.id));
	}
	return restored;
}

/**
 * A corrected notice (external or Z8) must name a correction of the same employee and leave year
 * of the organization and state exactly the corrected deadline HR confirmed.
 */
export async function refuseUnlessCorrectionMatches(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		correctionId: string;
		leaveYear: number;
		deadline: Temporal.PlainDate;
	},
): Promise<{ originalDeadlineDate: Temporal.PlainDate }> {
	const [correction] = await database
		.select()
		.from(vacationLeaveNoticeCorrection)
		.where(
			and(
				eq(vacationLeaveNoticeCorrection.id, input.correctionId),
				eq(vacationLeaveNoticeCorrection.organizationId, input.organizationId),
				eq(vacationLeaveNoticeCorrection.employeeId, input.employeeId),
			),
		);
	if (!correction)
		throw new LeaveNoticeRefused("correction_not_found", "Deadline correction not found.");
	const correctedDate = plainDateAt(
		instantFromDate(correction.correctedDeadline),
		correction.timezone,
	);
	if (correction.leaveYear !== input.leaveYear || !correctedDate.equals(input.deadline))
		throw new LeaveNoticeRefused(
			"correction_mismatch",
			"A corrected notice must cover the corrected notice's leave year and state the confirmed corrected deadline.",
		);
	return {
		originalDeadlineDate: plainDateAt(
			instantFromDate(correction.originalDeadline),
			correction.timezone,
		),
	};
}

/** Whether a correction suspended the notice (#2086); suspended notices support nothing more. */
export async function isLeaveNoticeSuspended(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; noticeId: string },
): Promise<boolean> {
	const [found] = await database
		.select({ id: vacationLeaveNoticeCorrection.id })
		.from(vacationLeaveNoticeCorrection)
		.where(
			and(
				eq(vacationLeaveNoticeCorrection.organizationId, input.organizationId),
				or(
					eq(vacationLeaveNoticeCorrection.externalNoticeId, input.noticeId),
					eq(vacationLeaveNoticeCorrection.z8NoticeId, input.noticeId),
				),
			),
		);
	return found !== undefined;
}

/** Each employee's deadline corrections with the days they restored and where they stand. */
export async function loadLeaveNoticeCorrections(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[] },
): Promise<Map<string, LeaveNoticeCorrectionRecord[]>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select({ correction: vacationLeaveNoticeCorrection, confirmedByName: user.name })
		.from(vacationLeaveNoticeCorrection)
		.leftJoin(user, eq(user.id, vacationLeaveNoticeCorrection.confirmedBy))
		.where(
			and(
				eq(vacationLeaveNoticeCorrection.organizationId, input.organizationId),
				inArray(vacationLeaveNoticeCorrection.employeeId, [...input.employeeIds]),
			),
		)
		.orderBy(asc(vacationLeaveNoticeCorrection.confirmedAt), asc(vacationLeaveNoticeCorrection.id));
	if (!rows.length) return new Map();
	const ids = rows.map((row) => row.correction.id);
	const restored = await database
		.select({
			correctionId: vacationLeaveNoticeExpiryReversal.correctionId,
			days: sql<string>`sum(${vacationLeaveNoticeExpiryReversal.restoredDays})`,
		})
		.from(vacationLeaveNoticeExpiryReversal)
		.where(
			and(
				eq(vacationLeaveNoticeExpiryReversal.organizationId, input.organizationId),
				inArray(vacationLeaveNoticeExpiryReversal.correctionId, ids),
			),
		)
		.groupBy(vacationLeaveNoticeExpiryReversal.correctionId);
	// Corrected notices given: external ones, and Z8 ones only once their delivery is confirmed.
	const external = await database
		.select({
			correctionId: vacationExternalLeaveNotice.correctionId,
			assessed: isNotNull(vacationLeaveOpportunityAssessment.id),
		})
		.from(vacationExternalLeaveNotice)
		.leftJoin(
			vacationLeaveOpportunityAssessment,
			eq(vacationLeaveOpportunityAssessment.externalNoticeId, vacationExternalLeaveNotice.id),
		)
		.where(
			and(
				eq(vacationExternalLeaveNotice.organizationId, input.organizationId),
				inArray(vacationExternalLeaveNotice.correctionId, ids),
			),
		);
	const z8 = await database
		.select({
			correctionId: vacationZ8LeaveNotice.correctionId,
			assessed: isNotNull(vacationLeaveOpportunityAssessment.id),
		})
		.from(vacationZ8LeaveNotice)
		.leftJoin(
			vacationLeaveOpportunityAssessment,
			eq(vacationLeaveOpportunityAssessment.z8NoticeId, vacationZ8LeaveNotice.id),
		)
		.where(
			and(
				eq(vacationZ8LeaveNotice.organizationId, input.organizationId),
				inArray(vacationZ8LeaveNotice.correctionId, ids),
				eq(vacationZ8LeaveNotice.deliveryState, "delivered"),
			),
		);
	const given = Map.groupBy([...external, ...z8], (row) => row.correctionId as string);
	const result = new Map<string, LeaveNoticeCorrectionRecord[]>();
	for (const { correction, confirmedByName } of rows) {
		const notices = given.get(correction.id) ?? [];
		const record: LeaveNoticeCorrectionRecord = {
			id: correction.id,
			employeeId: correction.employeeId,
			noticeSource: correction.externalNoticeId ? "external" : "z8",
			noticeId: (correction.externalNoticeId ?? correction.z8NoticeId) as string,
			leaveYear: correction.leaveYear,
			originalDeadline: correction.originalDeadline,
			originalDeadlineDate: plainDateAt(
				instantFromDate(correction.originalDeadline),
				correction.timezone,
			).toString(),
			correctedDeadline: correction.correctedDeadline,
			correctedDeadlineDate: plainDateAt(
				instantFromDate(correction.correctedDeadline),
				correction.timezone,
			).toString(),
			timezone: correction.timezone,
			basis: correction.basis,
			confirmedByName,
			confirmedAt: correction.confirmedAt,
			restoredDays: round2(
				Number(restored.find((row) => row.correctionId === correction.id)?.days ?? 0),
			),
			status: notices.some((notice) => notice.assessed)
				? "resolved"
				: notices.length
					? "awaiting_opportunity"
					: "awaiting_corrected_notice",
		};
		result.set(correction.employeeId, [...(result.get(correction.employeeId) ?? []), record]);
	}
	return result;
}

/**
 * An employee's leave expiry history, oldest first: the days notices and deadlines expired from
 * carried earning-year leave, and the days corrections of an incorrect notice restored (#2086).
 * Organization-scoped.
 */
export async function loadLeaveExpiryHistory(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		/**
		 * The viewer is the employee or holds the severe disability permission (#2141): only then
		 * does the history hold restored § 208 differences. Never for totals-only viewers.
		 */
		includeSevereDisabilityRestorations?: boolean;
	},
): Promise<LeaveExpiryHistoryEntry[]> {
	const scope = (table: { organizationId: AnyPgColumn; employeeId: AnyPgColumn }) =>
		and(eq(table.organizationId, input.organizationId), eq(table.employeeId, input.employeeId));
	const noticeExpiries = await database
		.select()
		.from(vacationLeaveNoticeExpiry)
		.where(and(scope(vacationLeaveNoticeExpiry), gt(vacationLeaveNoticeExpiry.expiredDays, "0")));
	const reversals = await database
		.select({
			reversal: vacationLeaveNoticeExpiryReversal,
			correctedDeadline: vacationLeaveNoticeCorrection.correctedDeadline,
			timezone: vacationLeaveNoticeCorrection.timezone,
			basis: vacationLeaveNoticeCorrection.basis,
			reversedByName: user.name,
		})
		.from(vacationLeaveNoticeExpiryReversal)
		.innerJoin(
			vacationLeaveNoticeCorrection,
			eq(vacationLeaveNoticeCorrection.id, vacationLeaveNoticeExpiryReversal.correctionId),
		)
		.leftJoin(user, eq(user.id, vacationLeaveNoticeExpiryReversal.reversedBy))
		.where(scope(vacationLeaveNoticeExpiryReversal));
	// A row's own expired days hold its deadline expiry plus notice debits not restored onto it.
	const expiredRows = await database
		.select()
		.from(vacationEarningYearLeave)
		.where(and(scope(vacationEarningYearLeave), isNotNull(vacationEarningYearLeave.expiredAt)));
	const severeDisabilityRestorations = input.includeSevereDisabilityRestorations
		? await database
				.select()
				.from(severeDisabilityLeaveReview)
				.where(
					and(
						scope(severeDisabilityLeaveReview),
						eq(severeDisabilityLeaveReview.decision, "restored"),
					),
				)
		: [];
	const reversedExpiries = new Set(reversals.map((row) => row.reversal.expiryId));
	const entries: LeaveExpiryHistoryEntry[] = [
		...noticeExpiries.map((row): LeaveExpiryHistoryEntry => ({
			kind: "notice_expiry",
			id: row.id,
			at: row.expiredAt,
			earningYear: row.earningYear,
			portion: row.portion,
			days: Number(row.expiredDays),
			noticeSource: row.noticeSource,
			noticeId: row.noticeId,
			deadlineDate: plainDateAt(instantFromDate(row.deadline), row.timezone).toString(),
			reversed: reversedExpiries.has(row.id),
		})),
		...reversals.map(
			({
				reversal,
				correctedDeadline,
				timezone,
				basis,
				reversedByName,
			}): LeaveExpiryHistoryEntry => ({
				kind: "notice_expiry_reversal",
				id: reversal.id,
				at: reversal.reversedAt,
				earningYear: reversal.earningYear,
				portion: reversal.portion,
				days: Number(reversal.restoredDays),
				restoredIntoYear: reversal.restoredIntoYear,
				expiryId: reversal.expiryId,
				correctedDeadlineDate: plainDateAt(instantFromDate(correctedDeadline), timezone).toString(),
				basis,
				reversedByName,
			}),
		),
		...expiredRows.flatMap((row): LeaveExpiryHistoryEntry[] => {
			const noticeDays = noticeExpiries
				.filter((expiry) => expiry.leaveId === row.id)
				.reduce((sum, expiry) => sum + Number(expiry.expiredDays), 0);
			const restoredOnRow = reversals
				.filter(({ reversal }) => reversal.leaveId === row.id && reversal.restoredInPlace)
				.reduce((sum, { reversal }) => sum + Number(reversal.restoredDays), 0);
			const days = round2(Number(row.expiredDays) - noticeDays + restoredOnRow);
			return days > 0 && row.expiredAt
				? [
						{
							kind: "deadline_expiry",
							id: row.id,
							at: row.expiredAt,
							earningYear: row.earningYear,
							portion: row.portion,
							days,
						},
					]
				: [];
		}),
		...severeDisabilityRestorations.map(
			(row): LeaveExpiryHistoryEntry => ({
				kind: "severe_disability_restoration",
				id: row.id,
				at: row.decidedAt,
				earningYear: row.earningYear,
				portion: "statutory",
				days: Number(row.restoredDays),
				restoredIntoYear: row.restoredIntoYear ?? row.earningYear + 1,
			}),
		),
	];
	return entries.toSorted((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
}

/** The row that carries `leaveId`'s undated days on into `year`, through its successor chain. */
async function currentDescendant(
	tx: AbsenceDaysDatabase,
	input: { organizationId: string; leaveId: string; year: number },
): Promise<{ id: string; onOriginal: false } | undefined> {
	const result = await tx.execute<{ id: string }>(sql`
		with recursive chain as (
			select id, receiving_year from ${vacationEarningYearLeave}
			where carried_from_id = ${input.leaveId} and organization_id = ${input.organizationId}
			union all
			select successor.id, successor.receiving_year from ${vacationEarningYearLeave} as successor
			join chain on successor.carried_from_id = chain.id
			where successor.organization_id = ${input.organizationId}
		)
		select id from chain where receiving_year = ${input.year} limit 1`);
	const [row] = sqlRows(result);
	return row ? { id: row.id, onOriginal: false } : undefined;
}
