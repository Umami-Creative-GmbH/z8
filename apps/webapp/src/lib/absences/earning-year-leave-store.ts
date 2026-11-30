import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Temporal } from "temporal-polyfill";
import {
	type LeaveExpiryRules,
	vacationAllowance,
	vacationContinuousIncapacityReview,
	vacationEarningYearLeave,
	vacationLeaveReview,
	vacationPolicyExpiryClassification,
} from "@/db/schema";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type { AbsenceDaysDatabase } from "./absence-days-resolver";
import {
	type EarningYearLeave,
	type LeaveExpiryClassification,
	leaveProtection,
} from "./earning-year-leave";
import { leaveItemKey, roundLeaveDays as round2 } from "./leave-item-key";
import { loadCompanyDefaultVacationPolicy } from "./vacation-policy-store";
import type { CarriedEarningYearLeave } from "./vacation-calculator";

/** Each designated policy's leave-expiry classification; unclassified policies are absent. */
export async function loadLeaveExpiryClassifications(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; policyIds: readonly (string | null | undefined)[] },
): Promise<Map<string, LeaveExpiryClassification>> {
	const policyIds = [
		...new Set(input.policyIds.filter((id): id is string => typeof id === "string")),
	];
	if (!policyIds.length) return new Map();
	const rows = await database
		.select({
			policyId: vacationPolicyExpiryClassification.policyId,
			expiryRules: vacationPolicyExpiryClassification.expiryRules,
			extraDaysSeparateTerms: vacationPolicyExpiryClassification.extraDaysSeparateTerms,
		})
		.from(vacationPolicyExpiryClassification)
		.where(
			and(
				eq(vacationPolicyExpiryClassification.organizationId, input.organizationId),
				inArray(vacationPolicyExpiryClassification.policyId, policyIds),
			),
		);
	return new Map(
		rows.map((row) => [
			row.policyId,
			{ expiryRules: row.expiryRules, extraDaysSeparateTerms: row.extraDaysSeparateTerms },
		]),
	);
}

/** Whether HR designated the vacation policy for its own carryover terms (#2080). */
export async function designatedForPolicyTerms(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; policyId: string | null | undefined },
): Promise<boolean> {
	if (!input.policyId) return false;
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: [input.policyId],
	});
	return classifications.get(input.policyId)?.expiryRules === "policy_terms";
}

/**
 * Whether legacy carryover (no committed transfer) into `receivingYear` follows the policy's own
 * cap and deadline: only when HR designated the company default policy of the year the days were
 * earned in, the source year, for them. Writer, readers and the expiry job all ask this (#2080).
 */
export async function legacyCarryoverFollowsPolicyTerms(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; receivingYear: number },
): Promise<boolean> {
	const source = await loadCompanyDefaultVacationPolicy(database, {
		organizationId: input.organizationId,
		year: input.receivingYear - 1,
	});
	return designatedForPolicyTerms(database, {
		organizationId: input.organizationId,
		policyId: source?.id,
	});
}

/**
 * The 15-month deadline of each leave year for which HR confirmed the employee's continuous
 * incapacity (#2085), by employee and leave year. Other findings establish nothing.
 */
export async function loadContinuousIncapacityDeadlines(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[] },
): Promise<Map<string, Map<number, Temporal.Instant>>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select({
			employeeId: vacationContinuousIncapacityReview.employeeId,
			leaveYear: vacationContinuousIncapacityReview.leaveYear,
			deadline: vacationContinuousIncapacityReview.deadline,
		})
		.from(vacationContinuousIncapacityReview)
		.where(
			and(
				eq(vacationContinuousIncapacityReview.organizationId, input.organizationId),
				inArray(vacationContinuousIncapacityReview.employeeId, [...input.employeeIds]),
				eq(vacationContinuousIncapacityReview.finding, "continuous"),
			),
		);
	const result = new Map<string, Map<number, Temporal.Instant>>();
	for (const row of rows) {
		const years = result.get(row.employeeId) ?? new Map<number, Temporal.Instant>();
		years.set(row.leaveYear, instantFromDate(row.deadline));
		result.set(row.employeeId, years);
	}
	return result;
}

/** A stored earning-year row with the protection its earning policy's designation gives it. */
export interface StoredEarningYearLeave extends EarningYearLeave {
	transferId: string;
	days: number;
	expiredDays: number;
	expiredAt: Date | null;
	timezone: string;
	/** Carried again at a later year-end: the successor row now holds the unused days. */
	carriedForward: boolean;
	/**
	 * Days returned to HR review after the deadline (#2081) and not expired by HR: part of
	 * `capacity`, but without the row's deadline.
	 */
	reviewDays: number;
	/** Days that never take the configured deadline (restored, carried review days). */
	undatedDays: number;
	/** Of `undatedDays`, restored § 208 days that never expire automatically (#2141). */
	neverExpiringDays: number;
}

/**
 * The earning-year leave each employee's committed transfers carried into `receivingYear`, with
 * the protection resolved from the earning policy's current designation (designations are final,
 * so leave earned under a policy keeps it).
 */
export async function loadCarriedEarningYearLeave(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[]; receivingYear: number },
): Promise<Map<string, StoredEarningYearLeave[]>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select()
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, input.organizationId),
				inArray(vacationEarningYearLeave.employeeId, [...input.employeeIds]),
				eq(vacationEarningYearLeave.receivingYear, input.receivingYear),
			),
		)
		// A stable order: an expiry debit rewrites a row, which must not reorder the balance's years.
		.orderBy(
			asc(vacationEarningYearLeave.earningYear),
			asc(vacationEarningYearLeave.portion),
			asc(vacationEarningYearLeave.id),
		);
	if (!rows.length) return new Map();
	const successors = await database
		.select({ carriedFromId: vacationEarningYearLeave.carriedFromId })
		.from(vacationEarningYearLeave)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, input.organizationId),
				inArray(
					vacationEarningYearLeave.carriedFromId,
					rows.map((row) => row.id),
				),
			),
		);
	const carriedForward = new Set(successors.map((row) => row.carriedFromId));
	const reviews = await database
		.select({
			leaveId: vacationLeaveReview.leaveId,
			days: vacationLeaveReview.days,
			expiredDays: vacationLeaveReview.expiredDays,
		})
		.from(vacationLeaveReview)
		.where(
			and(
				eq(vacationLeaveReview.organizationId, input.organizationId),
				inArray(
					vacationLeaveReview.leaveId,
					rows.map((row) => row.id),
				),
				// Reviews held in a later open year count there (`loadReviewsHeldInYear`).
				isNull(vacationLeaveReview.heldInYear),
			),
		);
	const reviewed = new Map<string, { open: number; expired: number }>();
	for (const review of reviews) {
		const sum = reviewed.get(review.leaveId) ?? { open: 0, expired: 0 };
		const expired = Number(review.expiredDays);
		reviewed.set(review.leaveId, {
			open: sum.open + Number(review.days) - expired,
			expired: sum.expired + expired,
		});
	}
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: rows.map((row) => row.earningPolicyId),
	});
	const incapacity = await loadContinuousIncapacityDeadlines(database, {
		organizationId: input.organizationId,
		employeeIds: [...new Set(rows.map((row) => row.employeeId))],
	});
	const result = new Map<string, StoredEarningYearLeave[]>();
	for (const row of rows) {
		const days = Number(row.days);
		const expiredDays = Number(row.expiredDays);
		const review = reviewed.get(row.id);
		const leave: StoredEarningYearLeave = {
			key: row.id,
			transferId: row.transferId,
			earningYear: row.earningYear,
			earningPolicyId: row.earningPolicyId,
			portion: row.portion,
			protection: leaveProtection(
				row.portion,
				row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
			),
			days,
			expiredDays,
			expiredAt: row.expiredAt,
			capacity: round2(days - expiredDays - (review?.expired ?? 0)),
			configuredExpiry: row.configuredExpiryDate ? instantFromDate(row.configuredExpiryDate) : null,
			incapacityExpiry: incapacity.get(row.employeeId)?.get(row.earningYear) ?? null,
			timezone: row.timezone,
			carriedForward: carriedForward.has(row.id),
			reviewDays: round2(review?.open ?? 0),
			undatedDays: Number(row.undatedDays),
			neverExpiringDays: Number(row.neverExpiringDays),
		};
		result.set(row.employeeId, [...(result.get(row.employeeId) ?? []), leave]);
	}
	return result;
}

/**
 * Days under HR review held in `year` because their row's receiving year was already closed by its
 * year-end when a timely request released them (#2081): requestable undated leave of their
 * original earning year, one item per row, until HR decides.
 */
export async function loadReviewsHeldInYear(
	database: AbsenceDaysDatabase,
	input: { organizationId: string; employeeIds: readonly string[]; year: number },
): Promise<Map<string, CarriedEarningYearLeave[]>> {
	if (!input.employeeIds.length) return new Map();
	const rows = await database
		.select({
			employeeId: vacationLeaveReview.employeeId,
			leaveId: vacationLeaveReview.leaveId,
			days: vacationLeaveReview.days,
			expiredDays: vacationLeaveReview.expiredDays,
			earningYear: vacationEarningYearLeave.earningYear,
			earningPolicyId: vacationEarningYearLeave.earningPolicyId,
			portion: vacationEarningYearLeave.portion,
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
				inArray(vacationLeaveReview.employeeId, [...input.employeeIds]),
				eq(vacationLeaveReview.heldInYear, input.year),
			),
		)
		.orderBy(asc(vacationLeaveReview.leaveId));
	if (!rows.length) return new Map();
	const classifications = await loadLeaveExpiryClassifications(database, {
		organizationId: input.organizationId,
		policyIds: rows.map((row) => row.earningPolicyId),
	});
	const result = new Map<string, CarriedEarningYearLeave[]>();
	for (const row of rows) {
		const items = result.get(row.employeeId) ?? [];
		const key = leaveItemKey({ kind: "review", rowId: row.leaveId });
		const open = round2(Number(row.days) - Number(row.expiredDays));
		const existing = items.find((item) => item.key === key);
		if (existing) existing.capacity = round2(existing.capacity + open);
		else
			items.push({
				key,
				earningYear: row.earningYear,
				earningPolicyId: row.earningPolicyId,
				portion: row.portion,
				protection: leaveProtection(
					row.portion,
					row.earningPolicyId ? classifications.get(row.earningPolicyId) : undefined,
				),
				capacity: open,
				configuredExpiry: null,
				incapacityExpiry: null,
				undated: true,
				debited: false,
				underReview: true,
			});
		result.set(row.employeeId, items);
	}
	return result;
}

/** A deactivated vacation policy whose carried leave is still unclassified (#2080). */
export interface RetiredPolicyAwaitingDesignation {
	id: string;
	name: string;
	/** The earning years of carried leave earned under it, oldest first. */
	earningYears: number[];
}

/**
 * Deactivated policies of the organization still named as the earning policy of carried leave and
 * not yet designated. Their leave stays outstanding until HR designates them; the policies table
 * lists only active policies, so these need their own place.
 */
export async function loadRetiredPoliciesAwaitingDesignation(
	database: AbsenceDaysDatabase,
	input: { organizationId: string },
): Promise<RetiredPolicyAwaitingDesignation[]> {
	const rows = await database
		.selectDistinct({
			id: vacationAllowance.id,
			name: vacationAllowance.name,
			earningYear: vacationEarningYearLeave.earningYear,
		})
		.from(vacationEarningYearLeave)
		.innerJoin(
			vacationAllowance,
			and(
				eq(vacationAllowance.id, vacationEarningYearLeave.earningPolicyId),
				eq(vacationAllowance.organizationId, vacationEarningYearLeave.organizationId),
			),
		)
		.leftJoin(
			vacationPolicyExpiryClassification,
			and(
				eq(vacationPolicyExpiryClassification.policyId, vacationAllowance.id),
				eq(vacationPolicyExpiryClassification.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(vacationEarningYearLeave.organizationId, input.organizationId),
				eq(vacationAllowance.isActive, false),
				isNull(vacationPolicyExpiryClassification.id),
			),
		)
		.orderBy(asc(vacationAllowance.name), asc(vacationEarningYearLeave.earningYear));
	const result = new Map<string, RetiredPolicyAwaitingDesignation>();
	for (const row of rows) {
		const policy = result.get(row.id) ?? { id: row.id, name: row.name, earningYears: [] };
		policy.earningYears.push(row.earningYear);
		result.set(row.id, policy);
	}
	return [...result.values()];
}

export type LeaveExpiryClassificationRefusalCode =
	| "policy_not_found"
	| "already_classified"
	| "separate_terms_need_german_rules"
	| "separate_terms_need_basis";

/** A designation HR cannot record as given. */
export class LeaveExpiryClassificationRefused extends Error {
	constructor(
		readonly code: LeaveExpiryClassificationRefusalCode,
		message: string,
	) {
		super(message);
	}
}

/**
 * Records HR's final designation of a vacation policy of the organization. Refuses another
 * organization's policy as not found, a second designation, and separate terms for extra days
 * without German rules or without a basis.
 */
export async function recordLeaveExpiryClassification(
	database: AbsenceDaysDatabase,
	input: {
		organizationId: string;
		policyId: string;
		expiryRules: LeaveExpiryRules;
		extraDaysSeparateTerms: boolean;
		extraDaysTermsBasis: string | null;
		classifiedBy: string;
		classifiedAt: Date;
	},
) {
	const basis = input.extraDaysTermsBasis?.trim() || null;
	if (input.extraDaysSeparateTerms && input.expiryRules !== "german")
		throw new LeaveExpiryClassificationRefused(
			"separate_terms_need_german_rules",
			"Separate terms for extra days apply only under German leave-expiry rules.",
		);
	if (input.extraDaysSeparateTerms && !basis)
		throw new LeaveExpiryClassificationRefused(
			"separate_terms_need_basis",
			"Record where the separate terms for extra days are agreed.",
		);
	const [policy] = await database
		.select({ id: vacationAllowance.id })
		.from(vacationAllowance)
		.where(
			and(
				eq(vacationAllowance.organizationId, input.organizationId),
				eq(vacationAllowance.id, input.policyId),
			),
		);
	if (!policy)
		throw new LeaveExpiryClassificationRefused("policy_not_found", "Vacation policy not found.");
	const [recorded] = await database
		.insert(vacationPolicyExpiryClassification)
		.values({
			organizationId: input.organizationId,
			policyId: policy.id,
			expiryRules: input.expiryRules,
			extraDaysSeparateTerms: input.extraDaysSeparateTerms,
			extraDaysTermsBasis: input.extraDaysSeparateTerms ? basis : null,
			classifiedBy: input.classifiedBy,
			classifiedAt: input.classifiedAt,
		})
		.onConflictDoNothing({ target: vacationPolicyExpiryClassification.policyId })
		.returning();
	if (!recorded)
		throw new LeaveExpiryClassificationRefused(
			"already_classified",
			"This vacation policy's leave-expiry rules are already designated.",
		);
	return {
		policyId: recorded.policyId,
		expiryRules: recorded.expiryRules,
		extraDaysSeparateTerms: recorded.extraDaysSeparateTerms,
		extraDaysTermsBasis: recorded.extraDaysTermsBasis,
		classifiedAt: recorded.classifiedAt,
	};
}
