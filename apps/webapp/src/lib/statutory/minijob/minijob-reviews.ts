/**
 * Minijob exceedance months for Settings → Contracts → Reviews & Conflicts (#1989). Org-admin
 * data: amounts are EUR cents. Covers the last 12 months through every month the statutory review
 * inbox's planning horizon touches (`review-window.ts`), so planned shifts that would exceed the
 * cap appear before they are worked, and the inbox never leaves a month to a list that skips it.
 */
import { type Instant, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StatutoryAcknowledgementReviewStatus } from "../acknowledgement-history";
import type { JudgedFinding } from "../documenting/define-documentation";
import type { StatutoryFinding } from "../finding";
import type { StatutoryPreferences } from "../preferences";
import { statutoryReviewWindow } from "../review-window";
import type { MinijobMonthEvaluation } from "./acknowledge-minijob-exceedance";
import { evaluateMinijobEarnings, type MinijobEvaluation } from "./evaluate-minijob";
import {
	addMonths,
	firstDayOf,
	MINIJOB_MONTHLY_FINDING,
	type MinijobExceedanceStatus,
} from "./minijob-months";
import { loadMinijobCandidates } from "./minijob-terms";

type Reader = Pick<DatabaseClient, "select">;

/**
 * The months the review list covers around `today`, `[from, until)` as `YYYY-MM`: the last 12
 * months through every month the planning horizon touches.
 */
export function minijobReviewMonths(today: PlainDate): {
	readonly from: string;
	readonly until: string;
} {
	const lastDay = parsePlainDate(statutoryReviewWindow(today).endExclusive).subtract({ days: 1 });
	return {
		from: addMonths(today.toString().slice(0, 7), -11),
		until: addMonths(lastDay.toString().slice(0, 7), 1),
	};
}

/**
 * Every Minijob finding of the review list's months (`minijobReviewMonths`), with each employee's
 * judged months: exceedances with their acknowledgement state, usage tiers and the rolling 12-month
 * cap. The statutory review inbox reads both its Minijob review subjects and its other Minijob
 * findings from this one evaluation.
 */
export async function evaluateMinijobReviewMonths(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly today: PlainDate;
		readonly now: Instant;
		readonly preferences: StatutoryPreferences;
	},
): Promise<MinijobEvaluation> {
	const months = minijobReviewMonths(input.today);
	// Findings only exist for months on Minijob terms: long-departed Minijobbers are not evaluated.
	const employeeIds = await loadMinijobCandidates(db, {
		organizationId: input.organizationId,
		from: firstDayOf(months.from),
		until: firstDayOf(months.until),
	});
	if (employeeIds.length === 0) return { findings: [], employees: new Map() };
	return evaluateMinijobEarnings(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		employeeIds,
		months,
		preferences: input.preferences,
		now: input.now,
	});
}

/** Whether a Minijob finding is an exceedance month the review list carries. */
export function isMinijobExceedanceReviewFinding(finding: StatutoryFinding): boolean {
	return finding.kind === MINIJOB_MONTHLY_FINDING && finding.acknowledgementKind !== null;
}

/**
 * Whether the month's acknowledgement documents it, as the evaluation judged it by fingerprint and
 * total. A month that can no longer be acknowledged (a third exceedance, or above twice the cap)
 * reports any earlier acknowledgement as `no_longer_applies`, whether or not its figures changed
 * since, never `stale`: acknowledging it again is not possible, so it is not one to renew.
 */
export function minijobAcknowledgementReviewStatus({
	finding,
	month,
}: MinijobMonthEvaluation): StatutoryAcknowledgementReviewStatus {
	const status = finding.acknowledgement?.status ?? "none";
	return status === "none" || month.exceedance?.acknowledgeable ? status : "no_longer_applies";
}

/** An exceedance month as Reviews & Conflicts shows it, with the figures the monitor judged. */
export interface MinijobExceedanceDetail {
	readonly type: "minijob_exceedance";
	readonly exceedance: MinijobExceedanceStatus;
	/** The judged total: documenting the month sends it back, and the write compares it again. */
	readonly totalCents: number;
	readonly capCents: number;
	readonly doubleCapCents: number | null;
	readonly externalCents: number;
	/** Exceeded months among the 11 before this one, `YYYY-MM`. */
	readonly priorExceedanceMonths: readonly string[];
	/** The latest acknowledgement's reason, whether or not it still documents the month. */
	readonly documentedReason: string | null;
}

/** Null when the evaluation carries no judged exceedance month. */
export function minijobExceedanceDetail(
	evaluation: JudgedFinding | MinijobMonthEvaluation,
): MinijobExceedanceDetail | null {
	if (!("month" in evaluation)) return null;
	const { finding, month } = evaluation;
	if (!month.exceedance || month.capCents === null) return null;
	return {
		type: "minijob_exceedance",
		exceedance: month.exceedance.status,
		totalCents: month.totalCents,
		capCents: month.capCents,
		doubleCapCents: month.doubleCapCents,
		externalCents: month.externalCents,
		priorExceedanceMonths: month.priorExceedanceMonths,
		documentedReason: finding.acknowledgement?.reason ?? null,
	};
}
