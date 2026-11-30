import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import {
	severeDisabilityLeaveReview,
	type SevereDisabilityNotRestoredReason,
} from "@/db/schema/severe-disability";
import { AuditAction } from "@/lib/audit-logger";
import { withAuditTrail } from "@/lib/audit-trail";
import {
	type Clock,
	calendarYearAt,
	dateFromInstant,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isUuid } from "@/lib/validations/uuid";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { roundLeaveDays } from "../leave-item-key";
import { loadVacationBalances } from "../vacation-balance-store";
import { holdsSevereDisabilityPermission } from "./access";
import { loadCandidateCommittedYears, loadCommittedYears } from "./additional-leave-store";
import { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } from "./audit-entity";
import { lockSevereDisabilityRecord, nextRecordSequence } from "./store";
import {
	type SevereDisabilityLeaveDifferenceView,
	SevereDisabilityLeaveReviewRefusal,
	type SevereDisabilityLeaveReviewView,
} from "./types";

/**
 * Retroactive recognition of severe disability in committed leave years (#2141, spec #2062 Part B
 * items 6 and 7; Absences CONTEXT "Severe disability difference review").
 *
 * A committed leave year (`loadCommittedYears`: its year-end carryover transfer exists, or it closed
 * with accrual postings) keeps its § 208 baseline (ADR 0005). When a record entered or changed
 * later derives more for that year, the surplus is a historical difference: listed here for
 * holders of the severe disability permission, pending until HR decides, and meanwhile neither
 * outstanding nor spendable. HR restores it, which credits the days once as leave of their earning
 * year, German-protected and never expiring, in the earliest uncommitted vacation year from the
 * decision's (`restored-leave-store.ts`), or names why no restoration is made from a fixed list of
 * non-medical reasons. Each difference is decided once: the decision stores the year's baseline plus
 * every decided difference through it (`reviewedThroughDays`), unique per employee and year. A lower
 * derivation never rewrites the committed year and raises nothing.
 *
 * Follows the shape of the Historical leave loss review (`../historical-leave-loss.ts`). Decisions
 * take the record's per-employee lock, so none races a status or already-granted write, and are
 * audited under the record's entity type with years and day counts only, so they share its
 * restrictions: never forwarded, exported or reported.
 */

export type RetroactiveReviewDependencies = {
	database?: typeof applicationDatabase;
	clock?: Clock;
};

type Scope = { organizationId: string; actorUserId: string; employeeId: string };

/** A difference the records derive now for one committed year, before any decision on it. */
type PendingDifference = {
	earningYear: number;
	earningPolicyId: string | null;
	/** The committed days plus every decided difference. */
	committedDays: number;
	derivedDays: number;
	differenceDays: number;
};

/**
 * The employee's historical differences, decided and pending, oldest year first; null when the
 * actor lacks the permission or the employee is unknown or another organization's.
 */
export async function listSevereDisabilityLeaveDifferences(
	input: Scope,
	dependencies: RetroactiveReviewDependencies = {},
): Promise<SevereDisabilityLeaveDifferenceView[] | null> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	if (!isUuid(input.employeeId)) return null;
	if (
		!(await holdsSevereDisabilityPermission(database, {
			organizationId: input.organizationId,
			userId: input.actorUserId,
		}))
	)
		return null;
	if (!(await employeeOfOrganization(database, input))) return null;
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	const decided = await loadDecisions(database, input);
	const pending = await pendingDifferences(database, {
		...input,
		timezone,
		decided,
		currentDate: dateFromInstant(clock.nowInstant()),
	});
	const views: SevereDisabilityLeaveDifferenceView[] = [
		...decided.map((row): SevereDisabilityLeaveDifferenceView => ({
			employeeId: input.employeeId,
			earningYear: row.earningYear,
			committedDays: row.committedDays,
			derivedDays: row.derivedDays,
			differenceDays: row.differenceDays,
			review: row.view,
		})),
		...pending.map((difference): SevereDisabilityLeaveDifferenceView => ({
			employeeId: input.employeeId,
			earningYear: difference.earningYear,
			committedDays: difference.committedDays,
			derivedDays: difference.derivedDays,
			differenceDays: difference.differenceDays,
			review: null,
		})),
	];
	return views.toSorted(
		(a, b) =>
			a.earningYear - b.earningYear ||
			a.committedDays - b.committedDays ||
			Number(a.review === null) - Number(b.review === null),
	);
}

/**
 * Records HR's final decision on the pending difference of one committed year. `restored` credits
 * it once; `not_restored` needs one of the fixed reasons. The difference is derived again under the
 * record's lock and the employee's row lock, and must still have the baseline and derived total HR
 * was shown: otherwise it is refused as changed, so a stale form never decides a newer surplus of
 * the same size. The unique `reviewedThroughDays` refuses a second decision however requests race.
 */
export async function reviewSevereDisabilityLeaveDifference(
	input: Scope & {
		earningYear: number;
		/** The baseline HR was shown: the committed days plus earlier decisions. */
		baselineDays: number;
		/** The derived total HR was shown. */
		derivedDays: number;
		decision: "restored" | "not_restored";
		/** Required for `not_restored`; a restoration carries none. */
		reasonCode: SevereDisabilityNotRestoredReason | null;
	},
	dependencies: RetroactiveReviewDependencies = {},
): Promise<{ id: string; restoredDays: number; restoredIntoYear: number | null }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const restored = input.decision === "restored";
	const reasonCode = restored ? null : input.reasonCode;
	if (!restored && !reasonCode)
		throw new SevereDisabilityLeaveReviewRefusal(
			"reason_required",
			"Choose why no restoration is made.",
		);
	const now = clock.nowInstant();
	return withAuditTrail((audit) =>
		database.transaction(async (tx) => {
			if (
				!(await holdsSevereDisabilityPermission(tx, {
					organizationId: input.organizationId,
					userId: input.actorUserId,
				}))
			)
				throw new SevereDisabilityLeaveReviewRefusal(
					"not_allowed",
					"Only holders of the severe disability permission review these differences.",
				);
			const notFound = () =>
				new SevereDisabilityLeaveReviewRefusal("not_found", "No pending difference found.");
			if (!isUuid(input.employeeId)) throw notFound();
			const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
			// The record's lock first, like its period and already-granted writes; then the row lock
			// the year-end and expiry jobs take.
			await lockSevereDisabilityRecord(tx, scope);
			const [target] = await tx
				.select({ id: employee.id })
				.from(employee)
				.where(
					and(eq(employee.organizationId, input.organizationId), eq(employee.id, input.employeeId)),
				)
				.for("update");
			if (!target) throw notFound();
			const timezone = await loadOrganizationTimezone(tx, input.organizationId);
			const currentDate = dateFromInstant(now);
			const decided = await loadDecisions(tx, scope);
			const pending = (
				await pendingDifferences(tx, {
					...scope,
					timezone,
					decided,
					currentDate,
					years: [input.earningYear],
				})
			)[0];
			const changed = () =>
				new SevereDisabilityLeaveReviewRefusal(
					"difference_changed",
					"The difference changed since you opened it. Reload and review it again.",
				);
			const sameDifference = (row: { committedDays: number; derivedDays: number }) =>
				roundLeaveDays(input.baselineDays) === roundLeaveDays(row.committedDays) &&
				roundLeaveDays(input.derivedDays) === roundLeaveDays(row.derivedDays);
			if (decided.some((row) => row.earningYear === input.earningYear && sameDifference(row)))
				throw new SevereDisabilityLeaveReviewRefusal(
					"already_reviewed",
					"HR already decided this difference.",
				);
			// The employee is verified and no matching decision exists: a difference that vanished
			// meanwhile (fully offset, the status shortened) is a changed one, so the form reloads.
			if (!pending) throw changed();
			if (
				roundLeaveDays(input.baselineDays) !== pending.committedDays ||
				roundLeaveDays(input.derivedDays) !== pending.derivedDays
			)
				throw changed();
			const restoredIntoYear = restored
				? await earliestUncommittedYear(tx, {
						...scope,
						timezone,
						currentDate,
						from: Math.max(calendarYearAt(now, timezone), pending.earningYear + 1),
					})
				: null;
			const [recorded] = await tx
				.insert(severeDisabilityLeaveReview)
				.values({
					organizationId: input.organizationId,
					employeeId: input.employeeId,
					earningYear: pending.earningYear,
					earningPolicyId: pending.earningPolicyId,
					committedDays: String(pending.committedDays),
					derivedDays: String(pending.derivedDays),
					differenceDays: String(pending.differenceDays),
					reviewedThroughDays: String(
						roundLeaveDays(pending.committedDays + pending.differenceDays),
					),
					decision: input.decision,
					restoredDays: restored ? String(pending.differenceDays) : "0",
					restoredIntoYear,
					reasonCode,
					decidedBy: input.actorUserId,
					decidedAt: currentDate,
				})
				.onConflictDoNothing()
				.returning({ id: severeDisabilityLeaveReview.id });
			if (!recorded)
				throw new SevereDisabilityLeaveReviewRefusal(
					"already_reviewed",
					"HR already decided this difference.",
				);
			await audit.record(tx, {
				organizationId: input.organizationId,
				actorUserId: input.actorUserId,
				targetType: SEVERE_DISABILITY_AUDIT_ENTITY_TYPE,
				targetId: recorded.id,
				employeeId: input.employeeId,
				action: AuditAction.SEVERE_DISABILITY_LEAVE_REVIEWED,
				// Years and day counts only: neither the outcome nor its reason.
				metadata: {
					earningYear: pending.earningYear,
					committedDays: pending.committedDays,
					derivedDays: pending.derivedDays,
					differenceDays: pending.differenceDays,
					restoredDays: restored ? pending.differenceDays : 0,
					restoredIntoYear,
					// The record's write sequence, under its lock: the one non-count field.
					sequence: await nextRecordSequence(tx, scope),
				},
				// Kept in `audit_log` for permission holders; never handed to the external audit service.
				forward: false,
			});
			return {
				id: recorded.id,
				restoredDays: restored ? pending.differenceDays : 0,
				restoredIntoYear,
			};
		}),
	);
}

/**
 * The earliest vacation year from `from` that is not committed for the employee
 * (`loadCommittedYears`), so restored days never land in a year whose carryover is already
 * committed, for example after an early year-end run.
 */
async function earliestUncommittedYear(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		timezone: string;
		currentDate: Date;
		from: number;
	},
): Promise<number> {
	for (let year = input.from; ; year++) {
		const committed = await loadCommittedYears(database, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			year,
			timezone: input.timezone,
			currentDate: input.currentDate,
		});
		if (!committed.has(input.employeeId)) return year;
	}
}

async function employeeOfOrganization(
	database: AbsenceDaysDatabase,
	scope: { organizationId: string; employeeId: string },
): Promise<boolean> {
	const [row] = await database
		.select({ id: employee.id })
		.from(employee)
		.where(
			and(eq(employee.organizationId, scope.organizationId), eq(employee.id, scope.employeeId)),
		)
		.limit(1);
	return row !== undefined;
}

type Decision = {
	earningYear: number;
	committedDays: number;
	derivedDays: number;
	differenceDays: number;
	view: SevereDisabilityLeaveReviewView;
};

async function loadDecisions(
	database: AbsenceDaysDatabase,
	scope: { organizationId: string; employeeId: string },
): Promise<Decision[]> {
	const rows = await database
		.select({ review: severeDisabilityLeaveReview, decidedByName: user.name })
		.from(severeDisabilityLeaveReview)
		.leftJoin(user, eq(user.id, severeDisabilityLeaveReview.decidedBy))
		.where(
			and(
				eq(severeDisabilityLeaveReview.organizationId, scope.organizationId),
				eq(severeDisabilityLeaveReview.employeeId, scope.employeeId),
			),
		)
		.orderBy(
			asc(severeDisabilityLeaveReview.earningYear),
			asc(severeDisabilityLeaveReview.decidedAt),
		);
	return rows.map(({ review, decidedByName }) => ({
		earningYear: review.earningYear,
		committedDays: Number(review.committedDays),
		derivedDays: Number(review.derivedDays),
		differenceDays: Number(review.differenceDays),
		view: {
			id: review.id,
			decision: review.decision,
			restoredDays: Number(review.restoredDays),
			restoredIntoYear: review.restoredIntoYear,
			reasonCode: review.reasonCode,
			decidedAt: review.decidedAt.toISOString(),
			decidedBy: review.decidedBy,
			decidedByName,
		},
	}));
}

/**
 * The pending difference of each committed year (or of `years` alone): what the records derive
 * now beyond the baseline and every decided difference. Committed means what the balance and
 * request validation read (`loadCommittedYears`), through the same balance.
 */
async function pendingDifferences(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		timezone: string;
		currentDate: Date;
		decided: readonly Decision[];
		years?: readonly number[];
	},
): Promise<PendingDifference[]> {
	const years = input.years ?? (await loadCandidateCommittedYears(database, input));
	const result: PendingDifference[] = [];
	// One after another: `database` may be one connection.
	for (const year of years) {
		const balances = await loadVacationBalances(database, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			year,
			timezone: input.timezone,
			currentDate: input.currentDate,
		});
		const difference = balances.additionalLeaveDifferences.get(input.employeeId);
		if (!difference) continue;
		const decidedDays = input.decided
			.filter((row) => row.earningYear === year)
			.reduce((sum, row) => sum + row.differenceDays, 0);
		const committedDays = roundLeaveDays(difference.committedDays + decidedDays);
		const derivedDays = roundLeaveDays(difference.derived.days);
		const differenceDays = roundLeaveDays(derivedDays - committedDays);
		if (differenceDays <= 0) continue;
		result.push({
			earningYear: year,
			earningPolicyId: difference.derived.earningPolicyId,
			committedDays,
			derivedDays,
			differenceDays,
		});
	}
	return result;
}
