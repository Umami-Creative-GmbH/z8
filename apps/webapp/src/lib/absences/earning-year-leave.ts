/**
 * Earning-year leave (#2080, spec #2057): vacation days keep the leave year and the vacation policy
 * they were earned under, so the earning policy's designation decides whether they may lapse.
 *
 * This module is pure. The year-end writer (`vacation-carryover.ts`), the balance reader
 * (`vacation-calculator.ts`) and the expiry job all describe a year's leave as `EarningYearLeave`
 * items and use the one charge order below, so they agree on which days are used and unused.
 */
import { Temporal } from "temporal-polyfill";
import type { EarningYearLeavePortion, LeaveExpiryRules } from "@/db/schema/vacation";
import { parseLeaveItemKey, roundLeaveDays as round2 } from "./leave-item-key";

/** HR's designation of an earning policy; undefined when the policy is unclassified. */
export interface LeaveExpiryClassification {
	expiryRules: LeaveExpiryRules;
	extraDaysSeparateTerms: boolean;
}

/**
 * How expiry treats a piece of earning-year leave:
 * - `unclassified`: the earning policy has no designation; the days stay outstanding.
 * - `german_protection`: German leave-expiry rules; the policy's cap and deadline alone never
 *   establish lapse. HR's confirmation of continuous incapacity establishes the 15-month deadline
 *   (#2085); notice-based expiry follows separately.
 * - `policy_terms`: HR chose the policy's own terms; cap, permission and deadline apply.
 * - `separate_terms`: extra contractual days for which HR recorded separate terms; they follow the
 *   policy's cap, permission and deadline.
 */
export type LeaveProtection =
	| "unclassified"
	| "german_protection"
	| "policy_terms"
	| "separate_terms";

export function leaveProtection(
	portion: EarningYearLeavePortion,
	classification: LeaveExpiryClassification | undefined,
): LeaveProtection {
	if (!classification) return "unclassified";
	if (classification.expiryRules === "policy_terms") return "policy_terms";
	return portion === "extra" && classification.extraDaysSeparateTerms
		? "separate_terms"
		: "german_protection";
}

/** Whether the policy's configured deadline establishes this leave's expiry. */
export function establishesExpiry(protection: LeaveProtection): boolean {
	return protection === "policy_terms" || protection === "separate_terms";
}

/** One earning year's (or portion's) leave available in a vacation year. */
export interface EarningYearLeave {
	/** The stored row id, or a synthetic key for the vacation year's own allowance. */
	key: string;
	earningYear: number;
	earningPolicyId: string | null;
	portion: EarningYearLeavePortion;
	protection: LeaveProtection;
	/** Days still available to charge: carried days minus days already expired. */
	capacity: number;
	/** The policy's frozen deadline (last valid instant); applies only where established. */
	configuredExpiry: Temporal.Instant | null;
	/**
	 * The 15-month deadline of the earning year, set only once HR confirmed the employee's
	 * continuous incapacity through it (#2085). Establishes the expiry of German-protected leave.
	 */
	incapacityExpiry?: Temporal.Instant | null;
	/**
	 * German-protected days a leave notice covers with a documented opportunity to take them
	 * (#2084): the notice's deadline establishes their expiry (`notice-based-expiry.ts`).
	 */
	notice?: NoticeDeadline;
	/**
	 * Leave that never takes a configured deadline: restored leave (#2086, #2087), days under HR
	 * review (#2081) and the undated part of a row a year-end carried them into. A year-end carries
	 * it in full, whatever the cap or permission.
	 */
	undated?: boolean;
	/**
	 * Restored § 208 days (#2141): undated leave that never expires automatically, neither by a
	 * leave notice nor by the 15-month rule, also after later year-ends carry it on.
	 */
	neverExpires?: boolean;
	/**
	 * Organization-local date (`YYYY-MM-DD`) from which charges may use this leave: a notice covers
	 * only days outstanding when it was delivered (#2084).
	 */
	availableFrom?: string;
}

/** The leave notice whose deadline establishes the expiry of German-protected days (#2084). */
export interface NoticeDeadline {
	source: "external" | "z8";
	noticeId: string;
	/** The notice's deadline: its last valid instant. */
	deadline: Temporal.Instant;
	/** The expiry job already debited the covered days still unused after the deadline. */
	debited: boolean;
}

/** Absence days charged on one organization-local calendar day (`YYYY-MM-DD`). */
export interface LeaveCharge {
	date: string;
	days: number;
	/**
	 * When the vacation request was submitted (#2081). A request submitted after an established
	 * deadline never uses that leave, even for its days on or before it. Without it (historical
	 * usage) only the day counts.
	 */
	submittedAt?: Temporal.Instant;
}

/** The deadline that applies to this leave, or null when none is established. */
export function establishedExpiry(leave: EarningYearLeave): Temporal.Instant | null {
	if (establishesExpiry(leave.protection)) return leave.configuredExpiry;
	if (leave.notice) return leave.notice.deadline;
	if (leave.protection === "german_protection") return leave.incapacityExpiry ?? null;
	return null;
}

/**
 * The German 15-month rule (#2085): leave of a year the employee was continuously unable to work
 * through lapses 15 months after that year ended, so it is valid through the last instant of
 * 31 March two years later, in the organization's timezone.
 */
/** The last instant of a leave year in the organization's timezone: the year-end evaluation point. */
export function leaveYearEnd(year: number, timezone: string): Temporal.Instant {
	return Temporal.PlainDate.from({ year: year + 1, month: 1, day: 1 })
		.toZonedDateTime(timezone)
		.toInstant()
		.subtract({ milliseconds: 1 });
}

export function continuousIncapacityDeadline(
	leaveYear: number,
	timezone: string,
): Temporal.Instant {
	return Temporal.PlainDate.from({ year: leaveYear + 2, month: 4, day: 1 })
		.toZonedDateTime(timezone)
		.toInstant()
		.subtract({ milliseconds: 1 });
}

const PORTION_ORDER: Record<EarningYearLeavePortion, number> = {
	extra: 0,
	all: 1,
	statutory: 2,
};

/**
 * Absences CONTEXT charge order: the earliest established expiry first, then leave without an
 * established expiry; equal dates and undated leave use the older leave year first. Within one
 * year, separately termed extra days go before statutory days.
 */
export function compareChargeOrder(left: EarningYearLeave, right: EarningYearLeave): number {
	const leftExpiry = establishedExpiry(left);
	const rightExpiry = establishedExpiry(right);
	if (leftExpiry && !rightExpiry) return -1;
	if (!leftExpiry && rightExpiry) return 1;
	if (leftExpiry && rightExpiry) {
		const byExpiry = Temporal.Instant.compare(leftExpiry, rightExpiry);
		if (byExpiry !== 0) return byExpiry;
	}
	return (
		left.earningYear - right.earningYear ||
		PORTION_ORDER[left.portion] - PORTION_ORDER[right.portion] ||
		left.key.localeCompare(right.key)
	);
}

/**
 * Charges absence days, day by day, to the leave in charge order. A day after an established
 * deadline (in the deadline's organization-local date) can never use that leave, and neither can a
 * request submitted after it (#2081): only a timely request protects its days. Days of one date go
 * in submission order. Days beyond every capacity stay `unallocated` (overdrawn).
 */
export function allocateLeaveCharges(
	leave: readonly EarningYearLeave[],
	charges: readonly LeaveCharge[],
	timezone: string,
): { used: Map<string, number>; unallocated: number } {
	const ordered = leave.toSorted(compareChargeOrder);
	const lastDay = new Map(
		ordered.map((item) => {
			const expiry = establishedExpiry(item);
			return [
				item.key,
				expiry ? expiry.toZonedDateTimeISO(timezone).toPlainDate().toString() : null,
			];
		}),
	);
	const used = new Map<string, number>();
	let unallocated = 0;
	const bySubmission = (a: LeaveCharge, b: LeaveCharge) =>
		a.submittedAt && b.submittedAt
			? Temporal.Instant.compare(a.submittedAt, b.submittedAt)
			: Number(Boolean(a.submittedAt)) - Number(Boolean(b.submittedAt));
	for (const charge of charges.toSorted(
		(a, b) => a.date.localeCompare(b.date) || bySubmission(a, b),
	)) {
		let open = charge.days;
		for (const item of ordered) {
			if (open <= 0) break;
			const deadline = lastDay.get(item.key);
			if (deadline && charge.date > deadline) continue;
			if (item.availableFrom && charge.date < item.availableFrom) continue;
			const expiry = deadline ? establishedExpiry(item) : null;
			if (expiry && charge.submittedAt && Temporal.Instant.compare(charge.submittedAt, expiry) > 0)
				continue;
			const free = round2(item.capacity - (used.get(item.key) ?? 0));
			if (free <= 0) continue;
			const take = Math.min(free, open);
			used.set(item.key, round2((used.get(item.key) ?? 0) + take));
			open = round2(open - take);
		}
		unallocated = round2(unallocated + open);
	}
	return { used, unallocated };
}

/** The carried part of one leave item at year-end. */
export interface CarriedLeave {
	key: string;
	earningYear: number;
	earningPolicyId: string | null;
	portion: EarningYearLeavePortion;
	days: number;
	/** Days the policy's cap or disallowed carryover removed at year-end. */
	forfeitedDays: number;
	/** Of `days`, those that never take `configuredExpiry` (undated leave). */
	undatedDays: number;
	/** Of `undatedDays`, those that never expire automatically (restored § 208 days, #2141). */
	neverExpiringDays?: number;
	configuredExpiry: Temporal.Instant | null;
}

/**
 * Year-end for one employee: each leave item's unused days carry into the next year under their own
 * earning year and policy. Only leave governed by the policy terms (`policy_terms`,
 * `separate_terms`) is subject to the source policy's permission and cap, and leave whose
 * established deadline ends within the source year lapses through the expiry job instead.
 * Protected leave carries in full. The source year's own leave takes `receivingExpiry`; older leave
 * keeps its frozen deadline.
 */
export function planYearEndCarryover(input: {
	sourceYear: number;
	leave: readonly EarningYearLeave[];
	/** Days of each item already charged with settled usage. */
	used: ReadonlyMap<string, number>;
	/** The source year's last instant in the organization timezone. */
	yearEnd: Temporal.Instant;
	allowCarryover: boolean;
	maxCarryoverDays: number | null;
	receivingExpiry: Temporal.Instant | null;
}): { carried: CarriedLeave[]; remaining: number; applied: number; capped: boolean } {
	const unused = input.leave.toSorted(compareChargeOrder).flatMap((item) => {
		const expiry = establishedExpiry(item);
		if (expiry && Temporal.Instant.compare(expiry, input.yearEnd) <= 0) return [];
		const days = round2(Math.max(0, item.capacity - (input.used.get(item.key) ?? 0)));
		return [{ item, days }];
	});
	// Undated leave (restored, under review) is never capped or disallowed.
	const governed = unused.filter(({ item }) => establishesExpiry(item.protection) && !item.undated);
	const governedDays = governed.reduce((sum, row) => sum + row.days, 0);
	const keep = !input.allowCarryover
		? 0
		: input.maxCarryoverDays === null
			? governedDays
			: Math.min(governedDays, input.maxCarryoverDays);
	// The cap removes the leave that would be charged last.
	let toForfeit = round2(governedDays - keep);
	const forfeited = new Map<string, number>();
	for (const { item, days } of governed.toReversed()) {
		if (toForfeit <= 0) break;
		const cut = Math.min(days, toForfeit);
		forfeited.set(item.key, cut);
		toForfeit = round2(toForfeit - cut);
	}
	const carried = mergeEarningYearRows(
		unused
			.map(({ item, days }) => {
				const forfeitedDays = forfeited.get(item.key) ?? 0;
				return {
					key: item.key,
					earningYear: item.earningYear,
					earningPolicyId: item.earningPolicyId,
					portion: item.portion,
					days: round2(days - forfeitedDays),
					forfeitedDays,
					undatedDays: item.undated ? round2(days - forfeitedDays) : 0,
					neverExpiringDays: item.neverExpires ? round2(days - forfeitedDays) : 0,
					configuredExpiry: item.undated
						? null
						: item.earningYear === input.sourceYear
							? input.receivingExpiry
							: item.configuredExpiry,
				};
			})
			.filter((row) => row.days > 0 || row.forfeitedDays > 0),
	).toSorted(
		(a, b) => a.earningYear - b.earningYear || PORTION_ORDER[a.portion] - PORTION_ORDER[b.portion],
	);
	const remaining = round2(unused.reduce((sum, row) => sum + row.days, 0));
	const applied = round2(carried.reduce((sum, row) => sum + row.days, 0));
	return {
		carried,
		remaining,
		applied,
		capped: input.allowCarryover && round2(governedDays - keep) > 0,
	};
}

/** Which carried item names a merged row: a stored row first, so the successor chain holds. */
function keyRank(key: string): number {
	const kind = parseLeaveItemKey(key).kind;
	return kind === "row"
		? 0
		: kind === "notice" || kind === "review" || kind === "undated" || kind === "never_expiring"
			? 1
			: 2;
}

/**
 * A year-end carries one row per earning year and portion. Items of the same earning year and
 * portion (a stored row, its days under review or its undated part, restored leave) join one row:
 * it keeps the stored row's key and deadline, and the undated items' days stay undated in it.
 */
function mergeEarningYearRows(carried: CarriedLeave[]): CarriedLeave[] {
	const merged: CarriedLeave[] = [];
	for (const row of carried) {
		const index = merged.findIndex(
			(other) => other.earningYear === row.earningYear && other.portion === row.portion,
		);
		if (index < 0) {
			merged.push(row);
			continue;
		}
		const other = merged[index];
		const kept = keyRank(row.key) < keyRank(other.key) ? row : other;
		const dated = [kept, row, other].find((item) => item.days > item.undatedDays);
		merged[index] = {
			...kept,
			days: round2(other.days + row.days),
			forfeitedDays: round2(other.forfeitedDays + row.forfeitedDays),
			undatedDays: round2(other.undatedDays + row.undatedDays),
			neverExpiringDays: round2((other.neverExpiringDays ?? 0) + (row.neverExpiringDays ?? 0)),
			configuredExpiry: dated?.configuredExpiry ?? null,
		};
	}
	return merged;
}

/**
 * The vacation days of each organization-local calendar day of a year, from absences of the given
 * statuses. `countDays` counts one absence clipped to one day.
 */
export function chargesByDay<T extends { startDate: string; endDate: string }>(
	absences: readonly T[],
	year: number,
	countDay: (absence: T, date: string) => number,
): LeaveCharge[] {
	const first = `${year}-01-01`;
	const last = `${year}-12-31`;
	const byDay = new Map<string, number>();
	for (const absence of absences) {
		const start = Temporal.PlainDate.from(absence.startDate > first ? absence.startDate : first);
		const end = Temporal.PlainDate.from(absence.endDate < last ? absence.endDate : last);
		for (let day = start; Temporal.PlainDate.compare(day, end) <= 0; day = day.add({ days: 1 })) {
			const date = day.toString();
			const days = countDay(absence, date);
			if (days > 0) byDay.set(date, round2((byDay.get(date) ?? 0) + days));
		}
	}
	return [...byDay].map(([date, days]) => ({ date, days }));
}
