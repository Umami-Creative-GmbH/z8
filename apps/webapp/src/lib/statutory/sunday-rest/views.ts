/**
 * The review-inbox projection of the ArbZG § 11 Sunday and holiday rest monitor (#2123): recorded
 * work and published shifts of the organization's current roster, drafts never counted, so a
 * Sunday worked without any shift is caught too. A future day is covered by a roster up to the
 * organization's last published shift ("roster published through"); later days are unknown.
 * Through 31 March it also judges the previous calendar year, whose annual finding is final then;
 * replacement rest days are judged over the horizon alone: each is its own finding, dated by its
 * worked day, and drops out of the inbox a week after its window closed, like any other day.
 * Org admins only: what it judges are full findings with their input fingerprints.
 */
import { type Instant, type PlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { StatutoryFinding, StatutoryQuantity } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import type { StatutoryReviewProjection } from "../review-projection";
import { statutoryReviewWindow } from "../review-window";
import type { LocalDays } from "./days";
import { loadRosterPublishedThrough, type SundayRestReader } from "./facts";
import {
	annualSundayFacts,
	evaluateJudgedSundayRestFindings,
	isSundayRestFinding,
	type JudgedSundayRestFinding,
	judgeSundayRestFindings,
	replacementDayFacts,
	type SundayRestEvaluationRequest,
	type SundayRestFindingKind,
	sundayRestReplacementRestDaysOf,
} from "./monitor";
import type { ReplacementRestDay } from "./replacement-rest-day";

/** The last month (March) in which the previous calendar year's annual finding is still judged. */
const ANNUAL_REVIEW_GRACE_LAST_MONTH = 3;

/**
 * The days the review projection judges: the inbox's horizon, and through 31 March also the
 * previous calendar year, so its final annual finding stays listed and can be documented.
 */
function sundayRestReviewWindow(today: PlainDate): LocalDays {
	const window = statutoryReviewWindow(today);
	if (today.month > ANNUAL_REVIEW_GRACE_LAST_MONTH) return window;
	return { ...window, start: today.with({ year: today.year - 1, month: 1, day: 1 }).toString() };
}

interface SundayRestReviewInput {
	readonly organizationId: string;
	readonly timezone: string;
	readonly now: Instant;
	/** Today in `timezone`, when the caller knows it (the review inbox); else from `now`. */
	readonly today?: PlainDate;
	readonly employeeIds: readonly string[];
}

/** The review projection's findings, without acknowledgement states, with what a review documents. */
export async function judgeSundayRestReviewFindings(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<JudgedSundayRestFinding[]> {
	const request = await sundayRestReviewRequest(db, input);
	return request ? judgeSundayRestFindings(db, request) : [];
}

/** The review list's findings with their acknowledgement states and what a review documents. */
export async function judgeSundayRestReviewList(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<JudgedSundayRestFinding[]> {
	const request = await sundayRestReviewRequest(db, input);
	return request ? evaluateJudgedSundayRestFindings(db, request) : [];
}

/** One Sunday rest finding, as the admin was shown it. */
export interface SundayRestReviewTarget {
	readonly employeeId: string;
	readonly findingKind: string;
	readonly subjectKey: string;
}

/**
 * Judges one employee's Sunday rest findings again as the review list does (the horizon, the
 * published roster, through 31 March the previous year) and picks the one named; null when there
 * is nothing to review.
 */
export const sundayRestReviewProjection: StatutoryReviewProjection<
	SundayRestReviewTarget,
	JudgedSundayRestFinding
> = {
	reviewDomain: "sunday_holiday_rest",
	async rejudge(ctx, target) {
		const judged = await judgeSundayRestReviewFindings(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			now: ctx.now,
			employeeIds: [target.employeeId],
		});
		return (
			judged.find(
				({ finding }) =>
					finding.kind === target.findingKind && finding.subjectKey === target.subjectKey,
			) ?? null
		);
	},
};

async function sundayRestReviewRequest(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<SundayRestEvaluationRequest | null> {
	if (input.employeeIds.length === 0) return null;
	const today = input.today ?? plainDateAt(input.now, input.timezone);
	const publishedThrough = await loadRosterPublishedThrough(db, input);
	const coveredEnd =
		publishedThrough && publishedThrough.until(today).sign <= 0
			? publishedThrough.add({ days: 1 })
			: today;
	return {
		organizationId: input.organizationId,
		timezone: input.timezone,
		window: sundayRestReviewWindow(today),
		replacementWindow: statutoryReviewWindow(today),
		employeeIds: input.employeeIds,
		shiftStatuses: ["published"],
		coveredFuture: { start: today.toString(), endExclusive: coveredEnd.toString() },
		preferences: await loadOrganizationStatutoryPreferences(db, input.organizationId),
		now: input.now,
	};
}

interface SundayRestDetailBase {
	/** What the review form submits. */
	readonly target: SundayRestReviewTarget & { readonly findingKind: SundayRestFindingKind };
	/** References of the § 12 collective arrangements it rests on (#2125). */
	readonly arrangements: readonly string[];
}

/** A year's free Sundays at risk or out of reach (#2123). */
export interface AnnualSundayReviewDetail extends SundayRestDetailBase {
	readonly type: "arbzg_free_sundays";
	readonly workedSundays: number;
	/** The Sundays that may be worked while the minimum stays reachable. */
	readonly workableSundays: number;
	readonly requiredFreeSundays: number;
}

/** A worked Sunday or public holiday without its own replacement rest day (#2124). */
export interface ReplacementDayReviewDetail extends SundayRestDetailBase {
	readonly type: "arbzg_replacement_day";
	/** The days `[start, endExclusive)` that could replace the worked day. */
	readonly window: LocalDays;
}

/** A worked day whose replacement rest days have no daily rest beside them (#2126). */
export interface ReplacementRestReviewDetail extends SundayRestDetailBase {
	readonly type: "arbzg_replacement_rest";
	readonly window: LocalDays;
	/** The rest needed, in minutes; null while no day without it is certain. */
	readonly requiredRestMinutes: number | null;
	/** The free days that could replace the worked day, with the rest beside them. */
	readonly replacementDays: readonly ReplacementRestDay[];
}

/** A Sunday rest finding as Reviews & Conflicts shows it: days and dates only. */
export type SundayRestReviewDetail =
	| AnnualSundayReviewDetail
	| ReplacementDayReviewDetail
	| ReplacementRestReviewDetail;

function quantity(
	of: StatutoryQuantity | undefined,
	unit: StatutoryQuantity["unit"],
): number | null {
	return of?.unit === unit ? of.value : null;
}

/** Null when the finding does not carry a Sunday rest finding's facts. */
export function sundayRestReviewDetail(finding: StatutoryFinding): SundayRestReviewDetail | null {
	if (!isSundayRestFinding(finding)) return null;
	const target = {
		employeeId: finding.employeeId,
		findingKind: finding.kind,
		subjectKey: finding.subjectKey,
	};
	if (finding.kind === "arbzg_free_sundays_annual") {
		const facts = annualSundayFacts.safeParse(finding.adminDetail?.facts).data;
		const workedSundays = quantity(finding.summary.used, "days");
		const workableSundays = quantity(finding.summary.limit, "days");
		if (!facts || workedSundays === null || workableSundays === null) return null;
		return {
			type: "arbzg_free_sundays",
			target,
			arrangements: facts.arrangements,
			workedSundays,
			workableSundays,
			requiredFreeSundays: facts.requiredFreeSundays,
		};
	}
	const facts = replacementDayFacts.safeParse(finding.adminDetail?.facts).data;
	if (!facts) return null;
	const replacement = {
		target,
		arrangements: facts.arrangements,
		window: { start: facts.windowStart, endExclusive: facts.windowEndExclusive },
	};
	if (finding.kind !== "arbzg_replacement_rest_adjacency") {
		return { type: "arbzg_replacement_day", ...replacement };
	}
	return {
		type: "arbzg_replacement_rest",
		...replacement,
		requiredRestMinutes: quantity(finding.summary.limit, "minutes"),
		replacementDays: sundayRestReplacementRestDaysOf(finding),
	};
}
