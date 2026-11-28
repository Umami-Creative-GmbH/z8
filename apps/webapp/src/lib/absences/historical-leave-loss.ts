/**
 * Historical leave loss review (#2087, spec #2057; Absences CONTEXT "Historical leave loss review").
 *
 * Before #2080, year-end carried only what the policy allowed and the expiry job debited carried
 * days at the policy's deadline, without asking whether the earning policy let them lapse. This
 * module identifies those losses where Z8 still has evidence of them, from before the earning
 * policy was classified:
 *
 * - `expired`: an earning-year row the expiry job debited (`vacation_earning_year_leave`, including
 *   transfers migration 0346 kept as debited rows) before its earning policy was classified.
 * - `carryover_not_allowed` / `carryover_capped`: a committed year-end transfer that carried less
 *   than the source year's unused days because the source policy (on 31 December) disallowed or
 *   capped carryover, committed before the source policy was classified. The unused days are
 *   recalculated from the source year's balance at its last instant.
 *
 * Legacy carryover (no transfer row) and expiries that left no row are not identifiable.
 *
 * HR decides each loss once (`vacation_leave_loss_review`, unique per loss): restore the days to
 * their earning year, or document why the expiry stands. Restored days count as leave of their
 * earning year and earning policy in the organization-local year of the decision
 * (`restored-leave-store.ts`), so they are requestable at once.
 */
import "server-only";
import { and, eq, gt, inArray, isNull, or, type SQL } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import {
	auditLog,
	type EarningYearLeavePortion,
	employee,
	type HistoricalLeaveLossDecision,
	type HistoricalLeaveLossReason,
	vacationAllowance,
	vacationCarryoverTransfer,
	vacationEarningYearLeave,
	vacationLeaveLossReview,
	vacationPolicyExpiryClassification,
} from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import {
	calendarYearAt,
	dateFromInstant,
	type Instant,
	instantFromDate,
} from "@/lib/datetime/temporal-core";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import { planYearEndCarryover } from "./earning-year-leave";
import { loadVacationBalances } from "./vacation-balance-store";
import { roundLeaveDays as round2 } from "./leave-item-key";

/** HR's recorded decision on a loss. */
export interface HistoricalLeaveLossReviewRecord {
	decision: HistoricalLeaveLossDecision;
	/** Why the expiry stands (required), or HR's note on a restoration. */
	reason: string | null;
	restoredDays: number;
	/** The organization-local year the restored days count in; null unless restored. */
	restoredIntoYear: number | null;
	decidedAt: Date;
	decidedBy: string | null;
	decidedByName: string | null;
}

/** One identifiable loss of an employee's leave from before its earning policy was classified. */
export interface HistoricalLeaveLoss {
	/** `expired:<earning-year leave id>` or `year_end:<transfer id>`. */
	lossKey: string;
	employeeId: string;
	employeeName: string;
	/** The leave year the lost days were earned in. */
	earningYear: number;
	earningPolicyId: string | null;
	earningPolicyName: string | null;
	portion: EarningYearLeavePortion;
	days: number;
	reason: HistoricalLeaveLossReason;
	/** The last valid instant before the loss: the deadline, or the source year's last instant. */
	lostAt: Date | null;
	/** The organization timezone the loss was recorded in. */
	timezone: string | null;
	/** The source policy's carryover cap when the loss is a capped year-end. */
	maxCarryoverDays: number | null;
	review: HistoricalLeaveLossReviewRecord | null;
}

type IdentifiedLoss = Omit<HistoricalLeaveLoss, "employeeName" | "earningPolicyName" | "review">;

/** Days the expiry job debited before the earning policy was classified. */
async function identifyExpiredLosses(
	database: AbsenceDaysDatabase,
	organizationId: string,
	employeeFilter: SQL | undefined,
): Promise<IdentifiedLoss[]> {
	const rows = await database
		.select({
			id: vacationEarningYearLeave.id,
			employeeId: vacationEarningYearLeave.employeeId,
			earningYear: vacationEarningYearLeave.earningYear,
			earningPolicyId: vacationEarningYearLeave.earningPolicyId,
			portion: vacationEarningYearLeave.portion,
			expiredDays: vacationEarningYearLeave.expiredDays,
			configuredExpiryDate: vacationEarningYearLeave.configuredExpiryDate,
			expiredAt: vacationEarningYearLeave.expiredAt,
			timezone: vacationEarningYearLeave.timezone,
		})
		.from(vacationEarningYearLeave)
		.leftJoin(
			vacationPolicyExpiryClassification,
			and(
				eq(vacationPolicyExpiryClassification.organizationId, organizationId),
				eq(vacationPolicyExpiryClassification.policyId, vacationEarningYearLeave.earningPolicyId),
			),
		)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, organizationId),
				employeeFilter,
				gt(vacationEarningYearLeave.expiredDays, "0"),
				or(
					isNull(vacationPolicyExpiryClassification.classifiedAt),
					gt(vacationPolicyExpiryClassification.classifiedAt, vacationEarningYearLeave.expiredAt),
				),
			),
		);
	return rows.map((row) => ({
		lossKey: `expired:${row.id}`,
		employeeId: row.employeeId,
		earningYear: row.earningYear,
		earningPolicyId: row.earningPolicyId,
		portion: row.portion,
		days: round2(Number(row.expiredDays)),
		reason: "expired",
		lostAt: row.configuredExpiryDate ?? row.expiredAt,
		timezone: row.timezone,
		maxCarryoverDays: null,
	}));
}

/**
 * Unused days a year-end transfer did not carry because the source policy disallowed or capped
 * carryover, before the source policy was classified. Transfers the earning-year planner wrote
 * with forfeited rows (#2080) are governed by a designation and never historical losses.
 */
async function identifyYearEndLosses(
	database: AbsenceDaysDatabase,
	organizationId: string,
	employeeFilter: SQL | undefined,
): Promise<IdentifiedLoss[]> {
	const transfers = await database
		.select({
			id: vacationCarryoverTransfer.id,
			employeeId: vacationCarryoverTransfer.employeeId,
			sourceYear: vacationCarryoverTransfer.sourceYear,
			days: vacationCarryoverTransfer.days,
			timezone: vacationCarryoverTransfer.timezone,
			sourcePolicyId: vacationCarryoverTransfer.sourcePolicyId,
		})
		.from(vacationCarryoverTransfer)
		.leftJoin(
			vacationPolicyExpiryClassification,
			and(
				eq(vacationPolicyExpiryClassification.organizationId, organizationId),
				eq(vacationPolicyExpiryClassification.policyId, vacationCarryoverTransfer.sourcePolicyId),
			),
		)
		.where(
			and(
				eq(vacationCarryoverTransfer.organizationId, organizationId),
				employeeFilter,
				eq(vacationCarryoverTransfer.outcome, "generated"),
				// The earning-year planner (#2080) never lost unclassified leave.
				eq(vacationCarryoverTransfer.earningYearPlan, false),
				or(
					isNull(vacationPolicyExpiryClassification.classifiedAt),
					gt(vacationPolicyExpiryClassification.classifiedAt, vacationCarryoverTransfer.createdAt),
				),
			),
		);
	if (!transfers.length) return [];
	const planned = await database
		.select({ transferId: vacationEarningYearLeave.transferId })
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, organizationId),
				inArray(
					vacationEarningYearLeave.transferId,
					transfers.map((transfer) => transfer.id),
				),
				gt(vacationEarningYearLeave.forfeitedDays, "0"),
			),
		);
	const plannedTransfers = new Set(planned.map((row) => row.transferId));
	const candidates = transfers.filter((transfer) => !plannedTransfers.has(transfer.id));
	const losses: IdentifiedLoss[] = [];
	const groups = Map.groupBy(
		candidates,
		(transfer) => `${transfer.sourceYear}|${transfer.timezone}`,
	);
	// Sequential: a transaction client runs one query at a time.
	for (const group of groups.values()) {
		const { sourceYear, timezone } = group[0];
		const yearEnd = Temporal.PlainDate.from({ year: sourceYear + 1, month: 1, day: 1 })
			.toZonedDateTime(timezone)
			.toInstant()
			.subtract({ milliseconds: 1 });
		const balances = await loadVacationBalances(database, {
			organizationId,
			employeeIds: [...new Set(group.map((transfer) => transfer.employeeId))],
			year: sourceYear,
			timezone,
			currentDate: dateFromInstant(yearEnd),
		});
		for (const transfer of group) {
			const yearLeave = balances.yearLeave.get(transfer.employeeId);
			const resolution = balances.periods
				.get(transfer.employeeId)
				?.find(
					(period) =>
						period.startDate <= `${sourceYear}-12-31` && period.endDate >= `${sourceYear}-12-31`,
				)?.resolution;
			const policy =
				resolution?.status === "resolved" || resolution?.status === "legacy"
					? resolution.policy
					: undefined;
			if (!yearLeave || !policy) continue;
			// Everything unused at year-end, as if neither permission nor cap applied.
			const { remaining } = planYearEndCarryover({
				sourceYear,
				leave: yearLeave.leave,
				used: yearLeave.settledUsed,
				yearEnd,
				allowCarryover: true,
				maxCarryoverDays: null,
				receivingExpiry: null,
			});
			const carried = Number(transfer.days);
			const lost = round2(remaining - carried);
			if (lost <= 0) continue;
			const cap = policy.maxCarryoverDays === null ? null : Number(policy.maxCarryoverDays);
			// Only a loss the source policy's own rule explains is identifiable.
			const reason: HistoricalLeaveLossReason | null =
				!policy.allowCarryover && carried === 0
					? "carryover_not_allowed"
					: policy.allowCarryover && cap !== null && carried === cap
						? "carryover_capped"
						: null;
			if (!reason) continue;
			losses.push({
				lossKey: `year_end:${transfer.id}`,
				employeeId: transfer.employeeId,
				earningYear: sourceYear,
				earningPolicyId: transfer.sourcePolicyId ?? policy.id ?? null,
				portion: "all",
				days: lost,
				reason,
				lostAt: dateFromInstant(yearEnd),
				timezone,
				maxCarryoverDays: reason === "carryover_capped" ? cap : null,
			});
		}
	}
	return losses;
}

async function identifyLosses(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeId?: string },
): Promise<IdentifiedLoss[]> {
	const expired = await identifyExpiredLosses(
		database,
		input.organizationId,
		input.employeeId ? eq(vacationEarningYearLeave.employeeId, input.employeeId) : undefined,
	);
	const yearEnd = await identifyYearEndLosses(
		database,
		input.organizationId,
		input.employeeId ? eq(vacationCarryoverTransfer.employeeId, input.employeeId) : undefined,
	);
	return [...expired, ...yearEnd];
}

/**
 * Every identifiable historical leave loss of the organization with HR's decision, if any, ordered
 * by employee, leave year and reason. A decided loss stays listed with its decision.
 */
export async function loadHistoricalLeaveLosses(
	database: AbsenceDaysDatabase,
	input: { organizationId: string },
): Promise<HistoricalLeaveLoss[]> {
	const identified = await identifyLosses(database, input);
	const reviews = await database
		.select({
			review: vacationLeaveLossReview,
			decidedByName: user.name,
		})
		.from(vacationLeaveLossReview)
		.leftJoin(user, eq(user.id, vacationLeaveLossReview.decidedBy))
		.where(eq(vacationLeaveLossReview.organizationId, input.organizationId));
	const reviewByKey = new Map(reviews.map((row) => [row.review.lossKey, row]));
	const identifiedKeys = new Set(identified.map((loss) => loss.lossKey));
	// A decided loss stays visible with its recorded facts even if it is no longer identified.
	const decidedOnly: IdentifiedLoss[] = reviews
		.filter((row) => !identifiedKeys.has(row.review.lossKey))
		.map(({ review }) => ({
			lossKey: review.lossKey,
			employeeId: review.employeeId,
			earningYear: review.earningYear,
			earningPolicyId: review.earningPolicyId,
			portion: review.portion,
			days: Number(review.lostDays),
			reason: review.lossReason,
			lostAt: null,
			timezone: null,
			maxCarryoverDays: null,
		}));
	const losses = [...identified, ...decidedOnly];
	if (!losses.length) return [];
	const people = await database
		.select({ id: employee.id, name: user.name })
		.from(employee)
		.innerJoin(user, eq(user.id, employee.userId))
		.where(
			and(
				eq(employee.organizationId, input.organizationId),
				inArray(employee.id, [...new Set(losses.map((loss) => loss.employeeId))]),
			),
		);
	const policyIds = [
		...new Set(losses.flatMap((loss) => (loss.earningPolicyId ? [loss.earningPolicyId] : []))),
	];
	const policies = policyIds.length
		? await database
				.select({ id: vacationAllowance.id, name: vacationAllowance.name })
				.from(vacationAllowance)
				.where(
					and(
						eq(vacationAllowance.organizationId, input.organizationId),
						inArray(vacationAllowance.id, policyIds),
					),
				)
		: [];
	const names = new Map(people.map((person) => [person.id, person.name]));
	const policyNames = new Map(policies.map((policy) => [policy.id, policy.name]));
	return losses
		.map((loss): HistoricalLeaveLoss => {
			const decided = reviewByKey.get(loss.lossKey);
			return {
				...loss,
				employeeName: names.get(loss.employeeId) ?? "",
				earningPolicyName: loss.earningPolicyId
					? (policyNames.get(loss.earningPolicyId) ?? null)
					: null,
				review: decided
					? {
							decision: decided.review.decision,
							reason: decided.review.decisionReason,
							restoredDays: Number(decided.review.restoredDays),
							restoredIntoYear: decided.review.restoredIntoYear,
							decidedAt: decided.review.decidedAt,
							decidedBy: decided.review.decidedBy,
							decidedByName: decided.decidedByName,
						}
					: null,
			};
		})
		.toSorted(
			(a, b) =>
				a.employeeName.localeCompare(b.employeeName) ||
				a.employeeId.localeCompare(b.employeeId) ||
				a.earningYear - b.earningYear ||
				a.lossKey.localeCompare(b.lossKey),
		);
}

export type HistoricalLeaveLossRefusalCode =
	| "loss_not_found"
	| "loss_changed"
	| "already_reviewed"
	| "reason_required";

/** A historical leave loss decision HR cannot record as given. */
export class HistoricalLeaveLossReviewRefused extends Error {
	constructor(
		readonly code: HistoricalLeaveLossRefusalCode,
		message: string,
	) {
		super(message);
	}
}

const LOSS_KEY =
	/^(expired|year_end):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The employee of a loss key inside the organization, or undefined. */
async function lossEmployee(
	database: AbsenceDaysDatabase,
	organizationId: string,
	lossKey: string,
): Promise<string | undefined> {
	const match = LOSS_KEY.exec(lossKey);
	if (!match) return undefined;
	const [, kind, id] = match;
	const [row] =
		kind === "expired"
			? await database
					.select({ employeeId: vacationEarningYearLeave.employeeId })
					.from(vacationEarningYearLeave)
					.where(
						and(
							eq(vacationEarningYearLeave.organizationId, organizationId),
							eq(vacationEarningYearLeave.id, id),
						),
					)
			: await database
					.select({ employeeId: vacationCarryoverTransfer.employeeId })
					.from(vacationCarryoverTransfer)
					.where(
						and(
							eq(vacationCarryoverTransfer.organizationId, organizationId),
							eq(vacationCarryoverTransfer.id, id),
						),
					);
	return row?.employeeId;
}

/**
 * Records HR's final decision on one identifiable loss of the organization. `restored` credits the
 * lost days to their earning year in the organization-local year of `decidedAt`; `expiry_stands`
 * needs the reason. The loss is identified again under the employee's row lock, so a stale or
 * foreign key is refused as not found, and the unique loss key refuses any second decision,
 * however many requests race.
 */
export async function reviewHistoricalLeaveLoss(
	database: typeof db,
	input: {
		organizationId: string;
		lossKey: string;
		/** The days HR was shown: a loss whose days changed since is refused, not recorded. */
		lostDays?: number;
		decision: HistoricalLeaveLossDecision;
		reason: string | null;
		decidedBy: string;
		decidedAt: Instant;
	},
) {
	const decidedAt = dateFromInstant(input.decidedAt);
	const reason = input.reason?.trim() || null;
	if (input.decision === "expiry_stands" && !reason)
		throw new HistoricalLeaveLossReviewRefused(
			"reason_required",
			"Document why the expiry stands.",
		);
	const notFound = () =>
		new HistoricalLeaveLossReviewRefused("loss_not_found", "Historical leave loss not found.");
	const employeeId = await lossEmployee(database, input.organizationId, input.lossKey);
	if (!employeeId) throw notFound();
	const timezone = await loadOrganizationTimezone(database, input.organizationId);
	const restoredIntoYear = calendarYearAt(input.decidedAt, timezone);
	return database.transaction(async (tx) => {
		const [target] = await tx
			.select({ id: employee.id })
			.from(employee)
			.where(and(eq(employee.organizationId, input.organizationId), eq(employee.id, employeeId)))
			.for("update");
		if (!target) throw notFound();
		const loss = (
			await identifyLosses(tx, { organizationId: input.organizationId, employeeId })
		).find((candidate) => candidate.lossKey === input.lossKey);
		if (!loss) throw notFound();
		if (input.lostDays !== undefined && round2(input.lostDays) !== round2(loss.days))
			throw new HistoricalLeaveLossReviewRefused(
				"loss_changed",
				"The days of this loss changed since you opened it. Review it again.",
			);
		const restored = input.decision === "restored";
		const [recorded] = await tx
			.insert(vacationLeaveLossReview)
			.values({
				organizationId: input.organizationId,
				employeeId,
				lossKey: loss.lossKey,
				lossReason: loss.reason,
				earningYear: loss.earningYear,
				earningPolicyId: loss.earningPolicyId,
				portion: loss.portion,
				lostDays: String(loss.days),
				decision: input.decision,
				restoredDays: restored ? String(loss.days) : "0",
				restoredIntoYear: restored ? restoredIntoYear : null,
				decisionReason: reason,
				decidedBy: input.decidedBy,
				decidedAt,
			})
			.onConflictDoNothing({
				target: [vacationLeaveLossReview.organizationId, vacationLeaveLossReview.lossKey],
			})
			.returning();
		if (!recorded)
			throw new HistoricalLeaveLossReviewRefused(
				"already_reviewed",
				"HR already decided this historical leave loss.",
			);
		await tx.insert(auditLog).values({
			organizationId: input.organizationId,
			entityId: employeeId,
			entityType: "employee",
			employeeId,
			performedBy: input.decidedBy,
			action: AuditAction.VACATION_LEAVE_LOSS_REVIEWED,
			timestamp: decidedAt,
			metadata: JSON.stringify({
				lossKey: loss.lossKey,
				lossReason: loss.reason,
				earningYear: loss.earningYear,
				earningPolicyId: loss.earningPolicyId,
				lostDays: loss.days,
				decision: input.decision,
				restoredDays: restored ? loss.days : 0,
				restoredIntoYear: restored ? restoredIntoYear : null,
				reason,
			}),
		});
		return {
			lossKey: recorded.lossKey,
			employeeId,
			earningYear: recorded.earningYear,
			decision: recorded.decision,
			restoredDays: Number(recorded.restoredDays),
			restoredIntoYear: recorded.restoredIntoYear,
			reason: recorded.decisionReason,
			decidedAt: recorded.decidedAt,
		};
	});
}
