/**
 * Continuous incapacity for leave expiry (#2085, spec #2057).
 *
 * Under German leave-expiry rules, leave of a year the employee was continuously unable to work
 * lapses 15 months after that year ended. Z8 never infers this from sick absences: HR confirms the
 * incapacity lasted throughout the leave year and through that deadline, with the evidence it relied
 * on. Only that confirmation establishes the deadline for the year's German-protected leave
 * (`EarningYearLeave.incapacityExpiry`); the expiry job then lapses the unused days like any other
 * established deadline. A partly worked year, a gap in the evidence or no review at all keeps the
 * days outstanding for individual review.
 */
import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { user } from "@/db/auth-schema";
import {
	type ContinuousIncapacityFinding,
	employee,
	vacationCarryoverTransfer,
	vacationContinuousIncapacityReview,
} from "@/db/schema";
import {
	calendarYearAt,
	dateFromInstant,
	type Instant,
	instantFromDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { continuousIncapacityDeadline } from "./earning-year-leave";
import { loadVacationBalances } from "./vacation-balance-store";
import { roundLeaveDays as round2 } from "./leave-item-key";

export type ContinuousIncapacityRefusalCode =
	| "employee_not_found"
	| "basis_required"
	| "leave_year_not_ended"
	| "confirmation_incomplete"
	| "deadline_not_passed"
	| "already_confirmed"
	| "deadline_year_ended";

/** An incapacity review HR cannot record as given. */
export class ContinuousIncapacityRefused extends Error {
	constructor(
		readonly code: ContinuousIncapacityRefusalCode,
		message: string,
	) {
		super(message);
	}
}

/** One recorded finding. */
export interface ContinuousIncapacityReviewRecord {
	id: string;
	leaveYear: number;
	finding: ContinuousIncapacityFinding;
	incapableThroughoutLeaveYear: boolean;
	incapableThroughDeadline: boolean;
	basis: string;
	deadline: Date;
	reviewedByName: string | null;
	reviewedAt: Date;
}

/**
 * Where a leave year stands under the 15-month rule:
 * - `awaiting_review`: HR has not reviewed the year; its days stay outstanding.
 * - `individual_review`: HR found a partly worked year or a gap in the evidence; the days stay
 *   outstanding and lapse only through an individual review, such as a leave notice.
 * - `confirmed`: HR confirmed continuous incapacity; unused days lapse after the deadline.
 */
export type ContinuousIncapacityStatus = "awaiting_review" | "individual_review" | "confirmed";

/** A leave year of the employee with German-protected leave, or one HR already reviewed. */
export interface ContinuousIncapacityLeaveYear {
	leaveYear: number;
	/** 15 months after the leave year ended: last valid instant of 31 March, two years later. */
	deadline: Date;
	/** The deadline as an organization-local date, valid through its end. */
	deadlineDate: string;
	deadlinePassed: boolean;
	/**
	 * The year's German-protected days still available in the current vacation year; null when the
	 * balance is unavailable.
	 */
	outstandingDays: number | null;
	status: ContinuousIncapacityStatus;
	reviews: ContinuousIncapacityReviewRecord[];
}

/**
 * Records HR's finding on an employee's incapacity during an ended leave year. A `continuous`
 * finding needs both confirmations (throughout the leave year, and through the deadline 15 months
 * after it) and can only be recorded once that deadline has passed; it is final for the year. Other
 * findings keep the days outstanding. Locks the employee row like the expiry job.
 */
export async function recordContinuousIncapacityReview(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		leaveYear: number;
		finding: ContinuousIncapacityFinding;
		incapableThroughoutLeaveYear: boolean;
		incapableThroughDeadline: boolean;
		basis: string;
		timezone: string;
		reviewedBy: string;
		reviewedAt: Instant;
	},
): Promise<ContinuousIncapacityReviewRecord> {
	const basis = input.basis.trim();
	if (!basis)
		throw new ContinuousIncapacityRefused(
			"basis_required",
			"Record the evidence the finding relies on.",
		);
	if (input.leaveYear >= calendarYearAt(input.reviewedAt, input.timezone))
		throw new ContinuousIncapacityRefused(
			"leave_year_not_ended",
			"Only an ended leave year can be reviewed.",
		);
	const deadline = continuousIncapacityDeadline(input.leaveYear, input.timezone);
	const continuous = input.finding === "continuous";
	if (continuous && !(input.incapableThroughoutLeaveYear && input.incapableThroughDeadline))
		throw new ContinuousIncapacityRefused(
			"confirmation_incomplete",
			"Confirm the incapacity lasted throughout the leave year and through the deadline.",
		);
	if (continuous && Temporal.Instant.compare(input.reviewedAt, deadline) <= 0)
		throw new ContinuousIncapacityRefused(
			"deadline_not_passed",
			"Continuous incapacity through the deadline can only be confirmed after it has passed.",
		);
	const [target] = await database
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.id, input.employeeId), eq(employee.organizationId, input.organizationId)),
		)
		.for("update");
	if (!target) throw new ContinuousIncapacityRefused("employee_not_found", "Employee not found.");
	// Once the year holding the deadline closed, its year-end carried the days on and charged that
	// year's vacation without the deadline; a confirmation can no longer date them consistently.
	if (continuous) {
		const deadlineYear = plainDateAt(deadline, input.timezone).year;
		const [closed] = await database
			.select({ id: vacationCarryoverTransfer.id })
			.from(vacationCarryoverTransfer)
			.where(
				and(
					eq(vacationCarryoverTransfer.organizationId, input.organizationId),
					eq(vacationCarryoverTransfer.employeeId, target.id),
					eq(vacationCarryoverTransfer.sourceYear, deadlineYear),
				),
			)
			.limit(1);
		if (closed)
			throw new ContinuousIncapacityRefused(
				"deadline_year_ended",
				"The year of the 15-month deadline has ended and its days were carried on. Confirm continuous incapacity before that year-end.",
			);
	}
	const [confirmed] = await database
		.select({ id: vacationContinuousIncapacityReview.id })
		.from(vacationContinuousIncapacityReview)
		.where(
			and(
				eq(vacationContinuousIncapacityReview.organizationId, input.organizationId),
				eq(vacationContinuousIncapacityReview.employeeId, target.id),
				eq(vacationContinuousIncapacityReview.leaveYear, input.leaveYear),
				eq(vacationContinuousIncapacityReview.finding, "continuous"),
			),
		);
	if (confirmed) throw alreadyConfirmed();
	const [recorded] = await database
		.insert(vacationContinuousIncapacityReview)
		.values({
			organizationId: input.organizationId,
			employeeId: target.id,
			leaveYear: input.leaveYear,
			finding: input.finding,
			incapableThroughoutLeaveYear: input.incapableThroughoutLeaveYear,
			incapableThroughDeadline: input.incapableThroughDeadline,
			basis,
			deadline: dateFromInstant(deadline),
			timezone: input.timezone,
			reviewedBy: input.reviewedBy,
			reviewedAt: dateFromInstant(input.reviewedAt),
		})
		.onConflictDoNothing()
		.returning();
	if (!recorded) throw alreadyConfirmed();
	return {
		id: recorded.id,
		leaveYear: recorded.leaveYear,
		finding: recorded.finding,
		incapableThroughoutLeaveYear: recorded.incapableThroughoutLeaveYear,
		incapableThroughDeadline: recorded.incapableThroughDeadline,
		basis: recorded.basis,
		deadline: recorded.deadline,
		reviewedByName: null,
		reviewedAt: recorded.reviewedAt,
	};
}

function alreadyConfirmed() {
	return new ContinuousIncapacityRefused(
		"already_confirmed",
		"Continuous incapacity for this leave year is already confirmed.",
	);
}

/**
 * The employee's leave years under the 15-month rule: every earning year with German-protected
 * leave in the current organization-local vacation year, plus every year HR already reviewed,
 * oldest first.
 */
export async function loadEmployeeIncapacityReviews(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId: string; timezone: string; currentDate: Date },
): Promise<{ leaveYears: ContinuousIncapacityLeaveYear[] }> {
	const now = instantFromDate(input.currentDate);
	const currentYear = calendarYearAt(now, input.timezone);
	const rows = await database
		.select({ review: vacationContinuousIncapacityReview, reviewedByName: user.name })
		.from(vacationContinuousIncapacityReview)
		.leftJoin(user, eq(user.id, vacationContinuousIncapacityReview.reviewedBy))
		.where(
			and(
				eq(vacationContinuousIncapacityReview.organizationId, input.organizationId),
				eq(vacationContinuousIncapacityReview.employeeId, input.employeeId),
			),
		)
		.orderBy(
			asc(vacationContinuousIncapacityReview.reviewedAt),
			asc(vacationContinuousIncapacityReview.id),
		);
	const balances = await loadVacationBalances(database, {
		organizationId: input.organizationId,
		employeeIds: [input.employeeId],
		year: currentYear,
		timezone: input.timezone,
		currentDate: input.currentDate,
	});
	const balance = balances.balances.get(input.employeeId);
	const outstanding = new Map<number, number>();
	for (const row of balance?.earningYears ?? []) {
		if (row.protection !== "german_protection" || row.earningYear >= currentYear) continue;
		outstanding.set(
			row.earningYear,
			round2((outstanding.get(row.earningYear) ?? 0) + row.remainingDays),
		);
	}
	const years = [
		...new Set([...outstanding.keys(), ...rows.map(({ review }) => review.leaveYear)]),
	].toSorted((a, b) => a - b);
	return {
		leaveYears: years.map((leaveYear) => {
			const reviews = rows
				.filter(({ review }) => review.leaveYear === leaveYear)
				.map(({ review, reviewedByName }): ContinuousIncapacityReviewRecord => ({
					id: review.id,
					leaveYear: review.leaveYear,
					finding: review.finding,
					incapableThroughoutLeaveYear: review.incapableThroughoutLeaveYear,
					incapableThroughDeadline: review.incapableThroughDeadline,
					basis: review.basis,
					deadline: review.deadline,
					reviewedByName,
					reviewedAt: review.reviewedAt,
				}));
			const confirmation = reviews.find((review) => review.finding === "continuous");
			const deadline = confirmation
				? instantFromDate(confirmation.deadline)
				: continuousIncapacityDeadline(leaveYear, input.timezone);
			return {
				leaveYear,
				deadline: dateFromInstant(deadline),
				deadlineDate: plainDateAt(deadline, input.timezone).toString(),
				deadlinePassed: Temporal.Instant.compare(now, deadline) > 0,
				outstandingDays: balance ? (outstanding.get(leaveYear) ?? 0) : null,
				status: confirmation
					? "confirmed"
					: reviews.length
						? "individual_review"
						: "awaiting_review",
				reviews,
			};
		}),
	};
}
