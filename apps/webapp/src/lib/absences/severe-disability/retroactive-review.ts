import "server-only";

import { and, asc, eq, gte } from "drizzle-orm";
import { db as applicationDatabase } from "@/db";
import { user } from "@/db/auth-schema";
import { employee, vacationCarryoverTransfer } from "@/db/schema";
import { severeDisabilityLeaveReview } from "@/db/schema/severe-disability";
import { AuditAction } from "@/lib/audit-logger";
import { withAuditTrail } from "@/lib/audit-trail";
import {
	type Clock,
	dateFromInstant,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isUuid } from "@/lib/validations/uuid";
import type { AbsenceDaysDatabase } from "../absence-days-resolver";
import { roundLeaveDays } from "../leave-item-key";
import { FIRST_WORKING_WEEK_YEAR } from "../prorated-allowance";
import { loadVacationBalances } from "../vacation-balance-store";
import { holdsSevereDisabilityPermission } from "./access";
import { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } from "./audit-entity";
import {
	type SevereDisabilityLeaveDifferenceView,
	SevereDisabilityLeaveReviewRefusal,
	type SevereDisabilityLeaveReviewView,
} from "./types";

/**
 * Retroactive recognition of severe disability in committed leave years (#2141, spec #2062 Part B
 * items 6 and 7; Absences CONTEXT "Severe disability difference review").
 *
 * A committed leave year (its year-end carryover transfer exists) keeps the additional leave it
 * was committed with (ADR 0005, `loadAdditionalLeave`). When a record entered or changed later
 * derives more for that year, the surplus is a historical difference: listed here for holders of
 * the severe disability permission, pending until HR decides, and meanwhile neither outstanding
 * nor spendable. HR restores it, which credits the days once as leave of their earning year,
 * German-protected and without a deadline, in the organization-local year of the decision
 * (`restored-leave-store.ts`), or documents why no restoration is made. Each difference is decided
 * once: the decision stores the year's committed days plus every decided difference through it
 * (`reviewedThroughDays`), unique per employee and year. A lower derivation never rewrites the
 * committed year and raises nothing.
 *
 * Follows the shape of the Historical leave loss review (`../historical-leave-loss.ts`). The
 * decisions are audited under the severe disability record's entity type, with years and day
 * counts only, so they share its restrictions: never forwarded, exported or reported.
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
	dependencies: Pick<RetroactiveReviewDependencies, "database"> = {},
): Promise<SevereDisabilityLeaveDifferenceView[] | null> {
	const database = dependencies.database ?? applicationDatabase;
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
	const pending = await pendingDifferences(database, { ...input, timezone, decided });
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
 * it once, in the organization-local year of the decision; `not_restored` needs the reason. The
 * difference is derived again under the employee's row lock: a stale `differenceDays` is refused
 * as changed, and the unique `reviewedThroughDays` refuses a second decision however requests race.
 */
export async function reviewSevereDisabilityLeaveDifference(
	input: Scope & {
		earningYear: number;
		/** The days HR was shown. */
		differenceDays: number;
		decision: "restored" | "not_restored";
		reason: string | null;
	},
	dependencies: RetroactiveReviewDependencies = {},
): Promise<{ id: string; restoredDays: number; restoredIntoYear: number | null }> {
	const database = dependencies.database ?? applicationDatabase;
	const clock = dependencies.clock ?? systemClock;
	const reason = input.reason?.trim() || null;
	if (input.decision === "not_restored" && !reason)
		throw new SevereDisabilityLeaveReviewRefusal(
			"reason_required",
			"Document why no restoration is made.",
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
			const [target] = await tx
				.select({ id: employee.id })
				.from(employee)
				.where(
					and(eq(employee.organizationId, input.organizationId), eq(employee.id, input.employeeId)),
				)
				.for("update");
			if (!target) throw notFound();
			const timezone = await loadOrganizationTimezone(tx, input.organizationId);
			const decided = await loadDecisions(tx, input);
			const pending = (
				await pendingDifferences(tx, { ...input, timezone, decided, year: input.earningYear })
			)[0];
			if (!pending) {
				if (decided.some((row) => row.earningYear === input.earningYear))
					throw new SevereDisabilityLeaveReviewRefusal(
						"already_reviewed",
						"HR already decided this difference.",
					);
				throw notFound();
			}
			if (roundLeaveDays(input.differenceDays) !== pending.differenceDays)
				throw new SevereDisabilityLeaveReviewRefusal(
					"difference_changed",
					"The difference changed since you opened it. Review it again.",
				);
			const restored = input.decision === "restored";
			const restoredIntoYear = restored ? plainDateAt(now, timezone).year : null;
			if (restoredIntoYear !== null && restoredIntoYear <= pending.earningYear) throw notFound();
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
					decisionReason: reason,
					decidedBy: input.actorUserId,
					decidedAt: dateFromInstant(now),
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
				// Years and day counts only: never the reason.
				metadata: {
					earningYear: pending.earningYear,
					committedDays: pending.committedDays,
					derivedDays: pending.derivedDays,
					differenceDays: pending.differenceDays,
					decision: input.decision,
					restoredDays: restored ? pending.differenceDays : 0,
					restoredIntoYear,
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
			reason: review.decisionReason,
			decidedAt: review.decidedAt.toISOString(),
			decidedBy: review.decidedBy,
			decidedByName,
		},
	}));
}

/**
 * The pending difference of each committed year from 2026 (or of `year` alone): what the records
 * derive now beyond the committed days and every decided difference.
 */
async function pendingDifferences(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		employeeId: string;
		timezone: string;
		decided: readonly Decision[];
		year?: number;
	},
): Promise<PendingDifference[]> {
	const committed = await database
		.select({ year: vacationCarryoverTransfer.sourceYear })
		.from(vacationCarryoverTransfer)
		.where(
			and(
				eq(vacationCarryoverTransfer.organizationId, input.organizationId),
				eq(vacationCarryoverTransfer.employeeId, input.employeeId),
				input.year === undefined
					? gte(vacationCarryoverTransfer.sourceYear, FIRST_WORKING_WEEK_YEAR)
					: eq(vacationCarryoverTransfer.sourceYear, input.year),
			),
		)
		.orderBy(asc(vacationCarryoverTransfer.sourceYear));
	const result: PendingDifference[] = [];
	// One after another: `database` may be one connection.
	for (const { year } of committed) {
		const balances = await loadVacationBalances(database, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
			year,
			timezone: input.timezone,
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
