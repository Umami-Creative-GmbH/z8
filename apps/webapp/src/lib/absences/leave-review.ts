/**
 * Days returned to HR review (#2081, spec #2057).
 *
 * A vacation request submitted by an established deadline protects its days on or before it while
 * pending, and approval charges them to that leave. When such a request is denied, or its approved
 * vacation cancelled, after the deadline, the days it held go back to their original earning year
 * for HR review instead of lapsing: they stay requestable until HR keeps them or documents why
 * expiry stands and expires the days still unused.
 *
 * Every write path that releases vacation (decision, cancellation, approved change) takes a
 * snapshot before it changes the absence and records what the snapshot's held days lost after it,
 * in the same transaction. The difference, not the absence, decides: another timely request that
 * now uses the released days keeps them charged.
 */
import "server-only";
import { and, desc, eq, exists, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import {
	absenceEntry,
	auditLog,
	employee,
	employeeVacationAllowance,
	type VacationLeaveReviewDecision,
	type VacationLeaveReviewReason,
	vacationCarryoverTransfer,
	vacationContinuousIncapacityReview,
	vacationEarningYearLeave,
	vacationLeaveReview,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { dateFromInstant, type Instant } from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { establishedExpiry } from "./earning-year-leave";
import { hasPassedNoticeDeadline } from "./notice-expiry-store";
import { loadVacationBalances } from "./vacation-balance-store";
import {
	isManualLeave,
	leaveItemKey,
	roundLeaveDays as round2,
	storedLeaveRowId,
} from "./leave-item-key";

/** The days each passed-deadline earning-year row is charged with, before a release. */
export interface LeaveHeldPastDeadline {
	organizationId: string;
	employeeId: string;
	years: number[];
	timezone: string;
	at: Instant;
	held: Map<string, number>;
}

async function heldPastDeadline(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		years: readonly number[];
		timezone: string;
		at: Instant;
	},
): Promise<Map<string, number>> {
	const held = new Map<string, number>();
	// One after another: `database` may be one connection.
	for (const year of input.years) {
		const balances = await loadVacationBalances(database, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			year,
			timezone: input.timezone,
			currentDate: dateFromInstant(input.at),
		});
		const yearLeave = balances.yearLeave.get(input.employeeId);
		for (const item of yearLeave?.carried ?? []) {
			const expiry = establishedExpiry(item);
			if (
				!expiry ||
				item.underReview ||
				// A carried-on row's successor holds its undated days, but the days a notice dated are
				// never carried: they stay held on this row (#2084).
				(item.carriedForward && !item.notice) ||
				isManualLeave(item.key) ||
				Temporal.Instant.compare(input.at, expiry) <= 0
			)
				continue;
			// The days a leave notice covers (#2084) belong to their earning-year row.
			const leaveId = storedLeaveRowId(item.key) as string;
			held.set(leaveId, round2((held.get(leaveId) ?? 0) + (yearLeave?.used.get(item.key) ?? 0)));
		}
	}
	return held;
}

/**
 * Before a write that may release vacation days of the employee on `dates`: the days each
 * earning-year row whose established deadline passed before `at` is charged with. Null when the
 * employee has no such row in those years, so ordinary decisions stay cheap. Locks the employee row
 * like the expiry job, so a release and an expiry run never interleave.
 */
export async function snapshotLeaveHeldPastDeadline(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		dates: readonly { startDate: string; endDate: string }[];
		at: Instant;
	},
): Promise<LeaveHeldPastDeadline | null> {
	const years = [
		...new Set(
			input.dates.flatMap(({ startDate, endDate }) => {
				const first = Number(startDate.slice(0, 4));
				const last = Number(endDate.slice(0, 4));
				return Array.from({ length: Math.max(0, last - first) + 1 }, (_, index) => first + index);
			}),
		),
	];
	if (!years.length) return null;
	const [due] = await database
		.select({ id: vacationEarningYearLeave.id })
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, input.organizationId),
				eq(vacationEarningYearLeave.employeeId, input.employeeId),
				inArray(vacationEarningYearLeave.receivingYear, years),
				or(
					lt(vacationEarningYearLeave.configuredExpiryDate, dateFromInstant(input.at)),
					// The 15-month deadline HR established by confirming continuous incapacity (#2085).
					exists(
						database
							.select({ id: vacationContinuousIncapacityReview.id })
							.from(vacationContinuousIncapacityReview)
							.where(
								and(
									eq(vacationContinuousIncapacityReview.organizationId, input.organizationId),
									eq(vacationContinuousIncapacityReview.employeeId, input.employeeId),
									eq(
										vacationContinuousIncapacityReview.leaveYear,
										vacationEarningYearLeave.earningYear,
									),
									eq(vacationContinuousIncapacityReview.finding, "continuous"),
									lt(vacationContinuousIncapacityReview.deadline, dateFromInstant(input.at)),
								),
							),
					),
				),
				gt(vacationEarningYearLeave.days, "0"),
			),
		)
		.limit(1);
	if (!due && !(await hasPassedNoticeDeadline(database, input))) return null;
	await database
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.organizationId, input.organizationId), eq(employee.id, input.employeeId)),
		)
		.for("update");
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	const held = await heldPastDeadline(database, { ...input, years, timezone });
	if (!held.size) return null;
	return { ...input, years, timezone, held };
}

/**
 * The snapshot for a write that changes one absence of the organization: its employee and dates,
 * plus any `alsoDates` the write moves it to. Null when the absence is not found.
 */
export async function snapshotLeaveHeldByAbsence(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		absenceId: string;
		at: Instant;
		alsoDates?: readonly { startDate: string; endDate: string }[];
	},
): Promise<LeaveHeldPastDeadline | null> {
	const [absence] = await database
		.select({
			employeeId: absenceEntry.employeeId,
			startDate: absenceEntry.startDate,
			endDate: absenceEntry.endDate,
		})
		.from(absenceEntry)
		.where(
			and(
				eq(absenceEntry.id, input.absenceId),
				eq(absenceEntry.organizationId, input.organizationId),
			),
		);
	if (!absence) return null;
	return snapshotLeaveHeldPastDeadline(database, {
		organizationId: input.organizationId,
		employeeId: absence.employeeId,
		dates: [absence, ...(input.alsoDates ?? [])],
		at: input.at,
	});
}

/**
 * After the write: the days each snapshot row lost go to HR review, in their original earning
 * year. Returns the recorded reviews.
 */
export async function returnReleasedLeaveToReview(
	database: AbsenceDaysDatabase,
	snapshot: LeaveHeldPastDeadline | null,
	input: {
		reason: VacationLeaveReviewReason;
		absenceId: string | null;
		returnedBy: string | null;
	},
): Promise<{ leaveId: string; days: number }[]> {
	if (!snapshot) return [];
	const after = await heldPastDeadline(database, snapshot);
	const released = [...snapshot.held].flatMap(([leaveId, before]) => {
		const days = round2(before - (after.get(leaveId) ?? 0));
		return days > 0 ? [{ leaveId, days }] : [];
	});
	if (!released.length) return released;
	const heldIn = await openYearForReleasedLeave(database, snapshot, released);
	await database.insert(vacationLeaveReview).values(
		released.map(({ leaveId, days }) => ({
			organizationId: snapshot.organizationId,
			employeeId: snapshot.employeeId,
			leaveId,
			absenceId: input.absenceId,
			reason: input.reason,
			days: String(days),
			returnedAt: dateFromInstant(snapshot.at),
			returnedBy: input.returnedBy,
			heldInYear: heldIn.get(leaveId) ?? null,
		})),
	);
	return released;
}

/**
 * Where released days are held for review: in their row's receiving year while it is open, or,
 * once the year-end transfer closed that year, in the organization-local year of the release
 * (at least the next year), where they are still requestable (#2081).
 */
async function openYearForReleasedLeave(
	database: AbsenceDaysDatabase,
	snapshot: LeaveHeldPastDeadline,
	released: readonly { leaveId: string }[],
): Promise<Map<string, number>> {
	const rows = await database
		.select({
			id: vacationEarningYearLeave.id,
			receivingYear: vacationEarningYearLeave.receivingYear,
			closed: sql<boolean>`exists (select 1 from ${vacationCarryoverTransfer} where ${vacationCarryoverTransfer.organizationId} = ${snapshot.organizationId} and ${vacationCarryoverTransfer.employeeId} = ${snapshot.employeeId} and ${vacationCarryoverTransfer.sourceYear} = ${vacationEarningYearLeave.receivingYear})`,
		})
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, snapshot.organizationId),
				eq(vacationEarningYearLeave.employeeId, snapshot.employeeId),
				inArray(
					vacationEarningYearLeave.id,
					released.map((row) => row.leaveId),
				),
			),
		);
	const releaseYear = snapshot.at.toZonedDateTimeISO(snapshot.timezone).year;
	return new Map(
		rows
			.filter((row) => row.closed)
			.map((row) => [row.id, Math.max(releaseYear, row.receivingYear + 1)]),
	);
}

/** One review as HR sees it. */
export interface VacationLeaveReviewView {
	id: string;
	earningYear: number;
	receivingYear: number;
	portion: "all" | "statutory" | "extra";
	days: number;
	reason: VacationLeaveReviewReason;
	returnedAt: Date;
	decision: VacationLeaveReviewDecision | null;
	decisionBasis: string | null;
	expiredDays: number;
	decidedAt: Date | null;
}

/** The employee's reviews in the organization, newest first. */
export async function loadLeaveReviews(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string },
): Promise<VacationLeaveReviewView[]> {
	const rows = await database
		.select({
			id: vacationLeaveReview.id,
			earningYear: vacationEarningYearLeave.earningYear,
			receivingYear: vacationEarningYearLeave.receivingYear,
			portion: vacationEarningYearLeave.portion,
			days: vacationLeaveReview.days,
			reason: vacationLeaveReview.reason,
			returnedAt: vacationLeaveReview.returnedAt,
			decision: vacationLeaveReview.decision,
			decisionBasis: vacationLeaveReview.decisionBasis,
			expiredDays: vacationLeaveReview.expiredDays,
			decidedAt: vacationLeaveReview.decidedAt,
		})
		.from(vacationLeaveReview)
		.innerJoin(
			vacationEarningYearLeave,
			and(
				eq(vacationEarningYearLeave.id, vacationLeaveReview.leaveId),
				eq(vacationEarningYearLeave.organizationId, vacationLeaveReview.organizationId),
			),
		)
		.where(
			and(
				eq(vacationLeaveReview.organizationId, input.organizationId),
				eq(vacationLeaveReview.employeeId, input.employeeId),
			),
		)
		.orderBy(desc(vacationLeaveReview.returnedAt), desc(vacationLeaveReview.id));
	return rows.map((row) => ({
		...row,
		days: Number(row.days),
		expiredDays: Number(row.expiredDays),
	}));
}

export type LeaveReviewRefusalCode =
	| "review_not_found"
	| "already_decided"
	| "basis_required"
	| "review_leave_unavailable";

/** A review decision HR cannot record as given. */
export class LeaveReviewRefused extends Error {
	constructor(
		readonly code: LeaveReviewRefusalCode,
		message: string,
	) {
		super(message);
	}
}

/**
 * HR decides one review of the organization once. `keep` leaves the days outstanding in their
 * earning year without a deadline. `expire` needs the documented basis and expires only the days
 * still unused: days a pending or approved request already uses stay charged.
 */
export async function decideLeaveReview(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		reviewId: string;
		decision: "keep" | "expire";
		basis: string | null;
		decidedBy: string;
		decidedAt: Instant;
	},
): Promise<{ id: string; decision: VacationLeaveReviewDecision; expiredDays: number }> {
	const basis = input.basis?.trim() || null;
	if (input.decision === "expire" && !basis)
		throw new LeaveReviewRefused(
			"basis_required",
			"Document why expiry stands before expiring the days.",
		);
	const [review] = await database
		.select({
			id: vacationLeaveReview.id,
			employeeId: vacationLeaveReview.employeeId,
			leaveId: vacationLeaveReview.leaveId,
			days: vacationLeaveReview.days,
			decision: vacationLeaveReview.decision,
			receivingYear: vacationEarningYearLeave.receivingYear,
			earningYear: vacationEarningYearLeave.earningYear,
			heldInYear: vacationLeaveReview.heldInYear,
			allowanceId: vacationCarryoverTransfer.allowanceId,
		})
		.from(vacationLeaveReview)
		.innerJoin(
			vacationEarningYearLeave,
			and(
				eq(vacationEarningYearLeave.id, vacationLeaveReview.leaveId),
				eq(vacationEarningYearLeave.organizationId, vacationLeaveReview.organizationId),
			),
		)
		.innerJoin(
			vacationCarryoverTransfer,
			and(
				eq(vacationCarryoverTransfer.id, vacationEarningYearLeave.transferId),
				eq(vacationCarryoverTransfer.organizationId, vacationEarningYearLeave.organizationId),
			),
		)
		.where(
			and(
				eq(vacationLeaveReview.id, input.reviewId),
				eq(vacationLeaveReview.organizationId, input.organizationId),
			),
		);
	if (!review) throw new LeaveReviewRefused("review_not_found", "Leave review not found.");
	if (review.decision)
		throw new LeaveReviewRefused("already_decided", "This leave review is already decided.");
	await database
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.organizationId, input.organizationId), eq(employee.id, review.employeeId)),
		)
		.for("update");

	let expiredDays = 0;
	if (input.decision === "expire") {
		const timezone = await loadOrganizationTimezone(database, input.organizationId);
		const year = review.heldInYear ?? review.receivingYear;
		const balances = await loadVacationBalances(database, {
			organizationId: input.organizationId,
			employeeIds: [review.employeeId],
			year,
			timezone,
			currentDate: dateFromInstant(input.decidedAt),
		});
		const yearLeave = balances.yearLeave.get(review.employeeId);
		const key = leaveItemKey({ kind: "review", rowId: review.leaveId });
		// Days held in a later open year (#2081) are part of that year's leave, not of a transfer;
		// once its own year-end carried them on they are no longer held there.
		const item =
			review.heldInYear === null
				? yearLeave?.carried.find((row) => row.key === key && !row.carriedForward)
				: (await yearClosed(database, {
							organizationId: input.organizationId,
							employeeId: review.employeeId,
							year,
					  }))
					? undefined
					: yearLeave?.leave.find((row) => row.key === key);
		if (!item || (review.heldInYear === null && !review.allowanceId))
			throw new LeaveReviewRefused(
				"review_leave_unavailable",
				"These days are no longer held in their original year. Review the employee's balance.",
			);
		const unused = round2(Math.max(0, item.capacity - (yearLeave?.used.get(item.key) ?? 0)));
		expiredDays = Math.min(Number(review.days), unused);
	}
	const decision: VacationLeaveReviewDecision = input.decision === "expire" ? "expired" : "kept";
	const [decided] = await database
		.update(vacationLeaveReview)
		.set({
			decision,
			decisionBasis: basis,
			expiredDays: String(expiredDays),
			decidedBy: input.decidedBy,
			decidedAt: dateFromInstant(input.decidedAt),
		})
		.where(
			and(
				eq(vacationLeaveReview.id, review.id),
				eq(vacationLeaveReview.organizationId, input.organizationId),
				isNull(vacationLeaveReview.decision),
			),
		)
		.returning({ id: vacationLeaveReview.id });
	if (!decided)
		throw new LeaveReviewRefused("already_decided", "This leave review is already decided.");
	if (expiredDays > 0 && review.heldInYear === null && review.allowanceId) {
		// The receiving allowance keeps the live carryover total (ADR 0006), so the reader still
		// recognises the stored earning-year rows.
		await database
			.update(employeeVacationAllowance)
			.set({
				customCarryoverDays: sql`${employeeVacationAllowance.customCarryoverDays} - ${String(expiredDays)}::numeric`,
				updatedAt: dateFromInstant(input.decidedAt),
			})
			.where(
				and(
					eq(employeeVacationAllowance.id, review.allowanceId),
					eq(employeeVacationAllowance.employeeId, review.employeeId),
					eq(employeeVacationAllowance.year, review.receivingYear),
				),
			);
	}
	if (expiredDays > 0) {
		await database.insert(auditLog).values({
			organizationId: input.organizationId,
			entityId: review.employeeId,
			entityType: "employee",
			employeeId: review.employeeId,
			performedBy: input.decidedBy,
			action: AuditAction.VACATION_CARRYOVER_EXPIRED,
			timestamp: dateFromInstant(input.decidedAt),
			metadata: JSON.stringify({
				source: "leave_review",
				reviewId: review.id,
				year: review.heldInYear ?? review.receivingYear,
				earningYear: review.earningYear,
				daysExpired: expiredDays,
				basis,
			}),
		});
	}
	return { id: review.id, decision, expiredDays };
}

/** Whether the employee's year-end transfer out of `year` was already committed. */
async function yearClosed(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; year: number },
): Promise<boolean> {
	const [transfer] = await database
		.select({ id: vacationCarryoverTransfer.id })
		.from(vacationCarryoverTransfer)
		.where(
			and(
				eq(vacationCarryoverTransfer.organizationId, input.organizationId),
				eq(vacationCarryoverTransfer.employeeId, input.employeeId),
				eq(vacationCarryoverTransfer.sourceYear, input.year),
			),
		)
		.limit(1);
	return Boolean(transfer);
}
