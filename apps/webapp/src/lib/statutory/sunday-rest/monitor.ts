/**
 * The adult ArbZG § 11 Sunday and holiday rest monitor (#2059). One monitor, two projections:
 *
 * - **Scheduling** (`contributor.ts`) judges recorded work plus draft and published shifts and
 *   Staffing's proposals; the judged schedule is the roster that covers its future days.
 * - **Review inbox** (`views.ts`) judges recorded work and published shifts only (drafts never
 *   count), for the whole roster, so unscheduled Sunday work is caught; the roster covers future
 *   days up to the organization's last published shift.
 *
 * It judges the annual free-Sunday minimum (§ 11 Abs. 1 ArbZG, #2123) for every calendar year the
 * judged window touches, over the whole year, not just the window, and the replacement rest day of
 * every worked Sunday and Werktag public holiday whose window reaches the judged days (§ 11 Abs. 3
 * ArbZG, #2124). A § 12 collective arrangement (#2125) on the work policy version that covers the
 * employee on the judged day replaces the minimum on that Sunday, or the window after that holiday.
 * Where a worked day has a replacement day but none with the § 5 rest directly before or after it, it
 * reports that too (§ 11 Abs. 4 ArbZG, #2126), on its own.
 *
 * Findings are advisory: they never set `blocksPublication`. They carry days only, never wages, and
 * an org admin can acknowledge them with a reason (`arbzg_sunday_rest_review`), which documents a
 * review and never counts as a free Sunday.
 */
import { z } from "zod";
import { adultArbzgRegulationOn } from "@/lib/contracts/adult-arbzg-regulation";
import { resolveEmploymentPeriodForDay } from "@/lib/contracts/resolve-contract";
import type { EffectiveContractOnDay } from "@/lib/contracts/types";
import {
	comparePlainDates,
	type Instant,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import type { EngagementStints } from "@/lib/engagement/employee-time";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import {
	type CollectiveArrangement,
	MAX_HOLIDAY_WINDOW_DAYS,
} from "@/lib/work-policy/collective-arrangement";
import { loadLongestHolidayArrangementWindow } from "@/lib/work-policy/longest-holiday-window";
import { loadRestPeriodLengths } from "@/lib/work-policy/rest-period-lengths";
import {
	loadStatutoryAcknowledgementStates,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { employeeProposedShifts } from "../employee-time";
import {
	type StatutoryFinding,
	type StatutoryFindingAcknowledgement,
	type StatutoryFindingAdminDetail,
	statutoryFindingId,
} from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { DEFAULT_STATUTORY_PREFERENCES, type StatutoryPreferences } from "../preferences";
import type { StatutoryProposedShift } from "../scheduling/contributor";
import type { StatutoryThresholdKey } from "../threshold-catalog";
import { loadStatutoryThresholds, type StatutoryThresholdTable } from "../thresholds";
import { isMinorOn } from "../youth/age";
import { couldReplace, judgeReplacementRest, type ReplacementRestJudgement } from "./adjacency";
import { type AnnualSundayJudgement, type CoveredSunday, judgeAnnualFreeSundays } from "./annual";
import {
	dateOf,
	epochDayOf,
	type LocalDays,
	type OrganizationDayStarts,
	organizationDayStarts,
	REST_REACHES_DAYS,
	type SundayRestDays,
	type SundayRestPlannedShift,
	sundayRestDays,
} from "./days";
import {
	type SundayRestDocumentedReview,
	sundayRestAcknowledgementStatus,
} from "./documented-review";
import {
	loadDayContracts,
	loadFirstRecordedWorkDays,
	loadLastPlannedDays,
	loadHolidayContracts,
	loadSundayRestFacts,
	mergeSundayRestFacts,
	SUNDAY_REST_THRESHOLD_KEYS,
	type SundayRestFacts,
	type SundayRestReader,
	type SundayRestShiftStatus,
} from "./facts";
import { once } from "./once";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementJudgement,
	type ReplacementObligation,
	type ReplacementRule,
} from "./replacement";
import {
	couldHaveAdjacentRest,
	hasAdjacentRest,
	type ReplacementRestDay,
} from "./replacement-rest-day";
import { inTurns } from "./turns";

export const sundayRestFindingKinds = [
	"arbzg_free_sundays_annual",
	"arbzg_sunday_replacement_missing",
	"arbzg_holiday_replacement_missing",
	"arbzg_replacement_rest_adjacency",
] as const;
export type SundayRestFindingKind = (typeof sundayRestFindingKinds)[number];
/** Of a rest finding (#2126) also the free days it rests on, with the rest beside them. */
interface SundayRestAdminDetail extends StatutoryFindingAdminDetail {
	readonly replacementDays?: readonly ReplacementRestDay[];
}

export interface SundayRestFinding extends StatutoryFinding<SundayRestFindingKind> {
	readonly adminDetail: SundayRestAdminDetail | null;
}

export function isSundayRestFindingKind(kind: string): kind is SundayRestFindingKind {
	return (sundayRestFindingKinds as readonly string[]).includes(kind);
}

export function isSundayRestFinding(finding: StatutoryFinding): finding is SundayRestFinding {
	return isSundayRestFindingKind(finding.kind);
}

/** An annual finding's `adminDetail.facts`. */
export const annualSundayFacts = z.object({
	requiredFreeSundays: z.number(),
	coveredSundays: z.number(),
	sundaysInYear: z.number(),
	freeSundays: z.number(),
	unknownSundays: z.number(),
	/** The references of the § 12 arrangements it rests on. */
	arrangements: z.array(z.string()).readonly(),
});

/** The `adminDetail.facts` of a finding about a worked day's replacement rest day. */
export const replacementDayFacts = z.object({
	windowDays: z.number(),
	/** The days `[windowStart, windowEndExclusive)` that could replace the worked day. */
	windowStart: z.string(),
	windowEndExclusive: z.string(),
	/** The reference of the § 12 arrangement that sets the window, if any. */
	arrangements: z.array(z.string()).readonly(),
});

const ANNUAL_REFERENCE = "§ 11 Abs. 1 ArbZG";
/** Appended where a § 12 collective arrangement sets the free Sundays or the holiday window. */
const ANNUAL_ARRANGEMENT_REFERENCE = " i. V. m. § 12 Satz 1 Nr. 1 ArbZG";
const HOLIDAY_ARRANGEMENT_REFERENCE = " i. V. m. § 12 Satz 1 Nr. 2 ArbZG";
const REPLACEMENT: Record<
	ReplacementRule,
	{
		readonly kind: SundayRestFindingKind;
		readonly reference: string;
		/** The baseline that sets its statutory window. */
		readonly windowKey: StatutoryThresholdKey;
	}
> = {
	sunday: {
		kind: "arbzg_sunday_replacement_missing",
		reference: "§ 11 Abs. 3 Satz 1 ArbZG",
		windowKey: "de_arbzg_sunday_replacement_window_days",
	},
	holiday: {
		kind: "arbzg_holiday_replacement_missing",
		reference: "§ 11 Abs. 3 Satz 2 ArbZG",
		windowKey: "de_arbzg_holiday_replacement_window_days",
	},
};

export interface SundayRestEvaluationRequest {
	readonly organizationId: string;
	/** Organization calendar timezone: shifts, "today" and the calendar year. */
	readonly timezone: string;
	/** Organization-local days judged, `[start, endExclusive)`: every calendar year they touch. */
	readonly window: LocalDays;
	/**
	 * The days whose replacement rest days are judged: every worked Sunday or holiday whose window
	 * reaches them. `window` when left out. The review inbox passes its horizon here, so the 31 March
	 * grace of last year's annual finding never lists last year's replacement days again.
	 */
	readonly replacementWindow?: LocalDays;
	readonly employeeIds: readonly string[];
	/** Scheduling: draft and published. Review inbox: published only. */
	readonly shiftStatuses: readonly SundayRestShiftStatus[];
	/**
	 * Organization-local days from today on that a roster covers, `[start, endExclusive)`: a future
	 * day without work is free there and unknown elsewhere.
	 */
	readonly coveredFuture: LocalDays;
	readonly proposedShifts?: readonly StatutoryProposedShift[];
	readonly replacesShiftId?: string | null;
	readonly excludedShiftIds?: readonly string[];
	readonly preferences?: StatutoryPreferences;
	readonly now: Instant;
}

/**
 * Whether the employee is judged on `day`: an adult employee under the ArbZG. Not an External
 * Contractor day, not outside the employment, not `executive_exempt` (§ 18 Abs. 1 Nr. 1 ArbZG) and
 * not a minor (JArbSchG judges minors' Sundays, also before an 18th birthday within the year).
 */
export function isSundayRestCovered(
	contract: EffectiveContractOnDay | undefined,
	birthday: PlainDate | null,
	day: PlainDate,
): boolean {
	return (
		contract !== undefined &&
		contract.isEmployedOnDay &&
		contract.engagementKind === "employee" &&
		contract.arbzgScope !== "executive_exempt" &&
		!isMinorOn(birthday, day)
	);
}

/**
 * The § 12 collective arrangement covering the employee on a day, through the effective contract of
 * that day: null without a policy, with regulations disabled or for `executive_exempt` terms.
 */
function arrangementOn(contract: EffectiveContractOnDay | undefined): CollectiveArrangement | null {
	return adultArbzgRegulationOn(contract)?.collectiveArrangement ?? null;
}

/**
 * The free Sundays per calendar year that apply on `sunday`: the agreed minimum of the arrangement
 * covering it, else the statutory baseline.
 */
function annualMinimumOn(
	thresholds: StatutoryThresholdTable,
	sunday: PlainDate,
	arrangement: CollectiveArrangement | null,
): Pick<CoveredSunday, "minimum" | "arrangement"> {
	const baseline = thresholds.valueOn("de_arbzg_min_free_sundays_per_year", sunday.toString());
	if (!arrangement || arrangement.minFreeSundays === baseline) {
		return { minimum: baseline, arrangement: null };
	}
	return { minimum: arrangement.minFreeSundays, arrangement: arrangement.reference };
}

/**
 * The calendar days of the replacement window after a worked day under `rule`, the worked day
 * included, and the arrangement that sets it. The statutory baseline in force on the worked day,
 * unless the arrangement covering a worked holiday has a window of its own or owes no replacement
 * day. Null when none is owed. The Sunday window never changes.
 */
function replacementWindowOn(
	thresholds: StatutoryThresholdTable,
	rule: ReplacementRule,
	worked: PlainDate,
	arrangement: CollectiveArrangement | null,
): { readonly windowDays: number; readonly arrangement: string | null } | null {
	if (rule === "holiday" && arrangement) {
		const { holidayRule, holidayWindowDays, reference } = arrangement;
		if (holidayRule === "none") return null;
		if (holidayRule === "own_window" && holidayWindowDays !== null) {
			return { windowDays: holidayWindowDays, arrangement: reference };
		}
	}
	const windowDays = thresholds.valueOn(REPLACEMENT[rule].windowKey, worked.toString());
	return windowDays === null || windowDays < 1 ? null : { windowDays, arrangement: null };
}

/** The longest replacement window any loaded baseline of `rule` sets, in days (0 when none). */
function longestStatutoryWindow(
	thresholds: StatutoryThresholdTable,
	rule: ReplacementRule,
): number {
	const rows = thresholds.rows(REPLACEMENT[rule].windowKey);
	return Math.max(0, ...rows.map((row) => row.value));
}

/**
 * Employed as an employee on a day (organization calendar), as the contract resolver decides it: no
 * day before the hire or after the departure, and no External Contractor day, replaces anything.
 * Only the days around a stint's start or end are resolved one by one: between two of those every day
 * compares with each stint the same.
 */
function employedDays(stints: EngagementStints, timezone: string): (day: PlainDate) => boolean {
	const { periods } = stints;
	if (periods.length === 0) return () => stints.employeeEngagementKind === "employee";
	const resolve = (day: PlainDate) => {
		const { isEmployed, period } = resolveEmploymentPeriodForDay(periods, day, timezone);
		return isEmployed && period?.engagementKind === "employee";
	};
	const changes = periods
		.flatMap(({ startedAt, endedAt }) => [startedAt, endedAt])
		.flatMap((at) => (at ? [epochDayOf(plainDateAt(at, timezone))] : []));
	const between = new Map<number, boolean>();
	return (day) => {
		const epochDay = epochDayOf(day);
		if (changes.some((change) => Math.abs(change - epochDay) <= 1)) return resolve(day);
		const passed = changes.filter((change) => change < epochDay).length;
		const known = between.get(passed);
		if (known !== undefined) return known;
		const employed = resolve(day);
		between.set(passed, employed);
		return employed;
	};
}

/** The table, looking each date up once: every employee asks for the same ones. */
function memoizedThresholds(table: StatutoryThresholdTable): StatutoryThresholdTable {
	const values = new Map<string, number | null>();
	return {
		...table,
		valueOn(key, date) {
			const asked = `${key} ${date}`;
			let value = values.get(asked);
			if (value === undefined) {
				value = table.valueOn(key, date);
				values.set(asked, value);
			}
			return value;
		},
	};
}

function yearsOf(window: SundayRestEvaluationRequest["window"]): number[] {
	const first = parsePlainDate(window.start).year;
	const last = parsePlainDate(window.endExclusive).subtract({ days: 1 }).year;
	const years: number[] = [];
	for (let year = first; year <= last; year += 1) years.push(year);
	return years;
}

interface Base {
	readonly organizationId: string;
	readonly employeeId: string;
}

/** The references of the § 12 arrangements a finding rests on, from its admin detail. */
export function sundayRestArrangementsOf(finding: StatutoryFinding): readonly string[] {
	const references = finding.adminDetail?.facts?.arrangements;
	return Array.isArray(references) ? references : [];
}

/** A free day as a rest finding's fingerprint hashes it: date, rest needed, before, after. */
function restDayInput(day: ReplacementRestDay): string {
	return [day.date, day.requiredMinutes, day.before ?? "unknown", day.after ?? "unknown"].join(" ");
}

/** The free days a rest finding (#2126) rests on with the rest beside them, from its admin detail. */
export function sundayRestReplacementRestDaysOf(
	finding: SundayRestFinding,
): readonly ReplacementRestDay[] {
	return finding.adminDetail?.replacementDays ?? [];
}

function annualFinding(base: Base, judgement: AnnualSundayJudgement): SundayRestFinding | null {
	if (!judgement.severity) return null;
	const subjectKey = String(judgement.year);
	const kind = "arbzg_free_sundays_annual";
	return {
		id: statutoryFindingId(kind, base.employeeId, subjectKey),
		organizationId: base.organizationId,
		employeeId: base.employeeId,
		domain: "sunday_holiday_rest",
		kind,
		severity: judgement.severity,
		subjectKey,
		periodStart: `${judgement.year}-01-01`,
		periodEnd: `${judgement.year + 1}-01-01`,
		legalReference:
			judgement.arrangements.length > 0
				? ANNUAL_REFERENCE + ANNUAL_ARRANGEMENT_REFERENCE
				: ANNUAL_REFERENCE,
		// `used` worked Sundays against `limit`, the Sundays that may be worked so that the
		// required free Sundays stay reachable.
		summary: {
			tier: judgement.tier,
			usedPercent: judgement.usedPercent,
			used: { unit: "days", value: judgement.workedSundays },
			limit: { unit: "days", value: judgement.workableSundays },
			remaining: {
				unit: "days",
				value: Math.max(0, judgement.workableSundays - judgement.workedSundays),
			},
		},
		adminDetail: {
			facts: {
				requiredFreeSundays: judgement.requiredFreeSundays,
				coveredSundays: judgement.coveredSundays,
				sundaysInYear: judgement.sundaysInYear,
				freeSundays: judgement.freeSundays,
				unknownSundays: judgement.unknownSundays,
				arrangements: judgement.arrangements,
			} satisfies z.infer<typeof annualSundayFacts>,
		},
		// What the decision rests on: which Sundays are worked, of how many covered, against which
		// minimum. An arrangement counts by the requirement it leads to, not by its reference: a new
		// agreement with the same figures changes nothing documented. Not `now`, and not which Sundays
		// are still unknown: a roster covering them with free days changes nothing documented. Fewer
		// worked Sundays change it too, but leave the
		// acknowledgement current (`sundayRestAcknowledgementStatus`). Scheduling also counts draft
		// shifts and proposals as worked, so a Sunday planned there is new evidence: an
		// acknowledgement given in the review inbox (published shifts only) shows stale in
		// Scheduling until it is documented again.
		inputFingerprint: statutoryInputFingerprint({
			kind,
			employeeId: base.employeeId,
			year: judgement.year,
			coveredSundays: judgement.coveredSundays,
			requiredFreeSundays: judgement.requiredFreeSundays,
			worked: judgement.worked.map(String),
		}),
		acknowledgementKind: "arbzg_sunday_rest_review",
		provisional: judgement.provisional,
		evidence: judgement.evidence,
	};
}

function replacementFinding(base: Base, judgement: ReplacementJudgement): SundayRestFinding | null {
	if (judgement.outcome === "replaced") return null;
	const { kind, reference } = REPLACEMENT[judgement.rule];
	const subjectKey = judgement.worked.toString();
	const missing = judgement.outcome === "missing";
	return {
		id: statutoryFindingId(kind, base.employeeId, subjectKey),
		organizationId: base.organizationId,
		employeeId: base.employeeId,
		domain: "sunday_holiday_rest",
		kind,
		// Missing: no free Werktag is left in the window. Provisional: none is planned yet, but days
		// no roster covers could still hold one.
		severity: missing ? "critical" : "warning",
		subjectKey,
		periodStart: subjectKey,
		periodEnd: judgement.worked.add({ days: 1 }).toString(),
		legalReference: judgement.arrangement ? reference + HOLIDAY_ARRANGEMENT_REFERENCE : reference,
		summary: { tier: missing ? "exceeded" : "warning" },
		adminDetail: {
			facts: {
				windowDays: judgement.windowDays,
				windowStart: judgement.window.start,
				windowEndExclusive: judgement.window.endExclusive,
				arrangements: judgement.arrangement ? [judgement.arrangement] : [],
			} satisfies z.infer<typeof replacementDayFacts>,
		},
		// What the decision rests on: the worked day, its window (an arrangement counts by the days it
		// sets), and whether a day no roster covers could still replace it. Which free days other worked days took is not documented: a
		// review documents the missing day itself.
		inputFingerprint: statutoryInputFingerprint({
			kind,
			employeeId: base.employeeId,
			worked: subjectKey,
			windowDays: judgement.windowDays,
			outcome: judgement.outcome,
		}),
		acknowledgementKind: "arbzg_sunday_rest_review",
		provisional: !missing,
		evidence: judgement.evidence,
	};
}

/**
 * A worked day that has its replacement day, but none with the § 5 rest directly before or after it.
 * Its documentation gives the employer's technical or organizational reason (§ 11 Abs. 4 ArbZG).
 */
function replacementRestFinding(
	base: Base,
	judgement: ReplacementJudgement,
	rest: ReplacementRestJudgement,
): SundayRestFinding | null {
	if (judgement.outcome !== "replaced" || rest.outcome === "adjacent") return null;
	const kind = "arbzg_replacement_rest_adjacency";
	const subjectKey = judgement.worked.toString();
	const provisional = rest.outcome === "provisional";
	const days = rest.days();
	// None is listed where the only days without rest are still undecided.
	const limit = days.length > 0 && {
		unit: "minutes" as const,
		value: Math.max(...days.map(({ requiredMinutes }) => requiredMinutes)),
	};
	return {
		id: statutoryFindingId(kind, base.employeeId, subjectKey),
		organizationId: base.organizationId,
		employeeId: base.employeeId,
		domain: "sunday_holiday_rest",
		kind,
		// A warning also when definite: technical or organizational reasons may allow it, and Z8 knows
		// them only once documented.
		severity: "warning",
		subjectKey,
		periodStart: subjectKey,
		periodEnd: judgement.worked.add({ days: 1 }).toString(),
		legalReference: "§ 11 Abs. 4 ArbZG",
		summary: {
			tier: provisional ? "warning" : "exceeded",
			...(limit ? { limit, limitDirection: "floor" as const } : {}),
		},
		adminDetail: {
			facts: {
				windowDays: judgement.windowDays,
				windowStart: judgement.window.start,
				windowEndExclusive: judgement.window.endExclusive,
				arrangements: judgement.arrangement ? [judgement.arrangement] : [],
			} satisfies z.infer<typeof replacementDayFacts>,
			replacementDays: days,
		},
		// What the decision rests on: the worked day and every day without rest that could replace it, with
		// the rest on either side and the rest needed. Another replacement day or another rest is another
		// decision. Days with rest are taken by other worked days. A definite finding is the same whatever
		// days a schedule judges, so only days too short on both sides count for it: one with a side still
		// open changes nothing about it, and drops out or not once a roster covers that side, while a day
		// without a roster that is too short on both counts like a free one.
		inputFingerprint: statutoryInputFingerprint({
			kind,
			employeeId: base.employeeId,
			worked: subjectKey,
			outcome: rest.outcome,
			replacementDays: days
				.filter((day) => (provisional ? !hasAdjacentRest(day) : !couldHaveAdjacentRest(day)))
				.map(restDayInput),
		}),
		acknowledgementKind: "arbzg_sunday_rest_review",
		provisional,
		evidence: rest.evidence,
	};
}

function proposedPlans(
	proposals: readonly StatutoryProposedShift[],
	timezone: string,
): SundayRestPlannedShift[] {
	return proposals.map((proposal) => ({
		id: null,
		...shiftInterval(
			{
				date: parsePlainDate(proposal.date),
				startTime: proposal.startTime,
				endTime: proposal.endTime,
			},
			timezone,
		),
	}));
}

/** A finding with the figures an acknowledgement of it documents. */
export interface JudgedSundayRestFinding {
	readonly finding: SundayRestFinding;
	/** What an acknowledgement of an annual finding documents; null for other findings. */
	readonly review: SundayRestDocumentedReview | null;
}

/**
 * The monitor's findings with their acknowledgement state, judged beyond the fingerprint
 * (`sundayRestAcknowledgementStatus`), so Scheduling, Staffing and the review inbox all agree.
 */
export async function evaluateSundayRestFindings(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
): Promise<SundayRestFinding[]> {
	return (await evaluateJudgedSundayRestFindings(db, request)).map(({ finding }) => finding);
}

/** As `evaluateSundayRestFindings`, each finding with what an acknowledgement of it documents. */
export async function evaluateJudgedSundayRestFindings(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
): Promise<JudgedSundayRestFinding[]> {
	const judged = await judgeSundayRestFindings(db, request);
	const states = await loadStatutoryAcknowledgementStates(db, {
		organizationId: request.organizationId,
		subjects: judged.flatMap(({ finding }) => {
			const subject = statutoryAcknowledgementSubjectOf(finding);
			return subject ? [{ ...subject, inputFingerprint: finding.inputFingerprint }] : [];
		}),
	});
	return judged.map(({ finding, review }) => {
		const subject = statutoryAcknowledgementSubjectOf(finding);
		if (!subject) return { finding, review };
		const state = states.get(subject);
		const acknowledgement: StatutoryFindingAcknowledgement = {
			status: sundayRestAcknowledgementStatus(review, state),
			acknowledgedAt: state.latest?.acknowledgedAt ?? null,
			acknowledgedBy: state.latest?.acknowledgedBy ?? null,
			reason: state.latest?.reason ?? null,
		};
		return { finding: { ...finding, acknowledgement }, review };
	});
}

/** The ArbZG's first day: nothing before it is judged, so every baseline since is loaded. */
const ARBZG_IN_FORCE = "1994-07-01";

/**
 * How many times the longest statutory window (55 days) the days matched reach back before the
 * judged days: two that the reported windows span themselves, two for days to spare to absorb what
 * came before. Where a window of an arrangement reaches further than two of them, the last two lie
 * before the first worked day it can reach the judged days from; it needs no more, for a free day
 * after that worked day replaces it as well.
 */
const MATCHED_REACHES_BACK = 4;
const ABSORBING_REACHES = 2;

/** Days up to this many times as far as those read are read at once instead of twice as far. */
const ALL_THE_WAY_WITHIN = 3;

/** Days a replacement window reaches either side of the worked day. */
interface WindowReaches {
	/** The longest window of a Sunday (`windowDays - 1`). */
	readonly sunday: number;
	/** The longest window the statute sets for a Sunday or a holiday. */
	readonly statutory: number;
	/** The longest window that can apply to anyone in the organization, on any day. */
	readonly longest: number;
}

/** Days `[start, endExclusive)` as plain dates. */
interface DayRange {
	readonly start: PlainDate;
	readonly endExclusive: PlainDate;
}

const earlier = (a: PlainDate, b: PlainDate) => (comparePlainDates(a, b) <= 0 ? a : b);
const later = (a: PlainDate, b: PlainDate) => (comparePlainDates(a, b) >= 0 ? a : b);

/** Every date of `range` with the given ISO weekday (7 = Sunday), in order. */
function weekdaysOf(range: DayRange, dayOfWeek: number): PlainDate[] {
	const days: PlainDate[] = [];
	const offset = (dayOfWeek - range.start.dayOfWeek + 7) % 7;
	for (
		let day = range.start.add({ days: offset });
		comparePlainDates(day, range.endExclusive) < 0;
		day = day.add({ days: 7 })
	) {
		days.push(day);
	}
	return days;
}

/** The monitor's findings, without acknowledgement states. */
export async function judgeSundayRestFindings(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
): Promise<JudgedSundayRestFinding[]> {
	if (request.employeeIds.length === 0) return [];
	const years = yearsOf(request.window);
	const first = years[0] as number;
	const last = years.at(-1) as number;
	const annual: DayRange = {
		start: parsePlainDate(`${first}-01-01`),
		endExclusive: parsePlainDate(`${last + 1}-01-01`),
	};
	const judged: DayRange = {
		start: parsePlainDate((request.replacementWindow ?? request.window).start),
		endExclusive: parsePlainDate((request.replacementWindow ?? request.window).endExclusive),
	};
	// The baselines over every day a window can reach from the days read below, however far back
	// competing worked days lead.
	const thresholds = memoizedThresholds(
		await loadStatutoryThresholds(db, {
			keys: SUNDAY_REST_THRESHOLD_KEYS,
			from: ARBZG_IN_FORCE,
			until: later(
				annual.endExclusive,
				judged.endExclusive.add({ days: 4 * MAX_HOLIDAY_WINDOW_DAYS }),
			).toString(),
		}),
	);
	const sundayReach = Math.max(0, longestStatutoryWindow(thresholds, "sunday") - 1);
	const statutoryReach = Math.max(sundayReach, longestStatutoryWindow(thresholds, "holiday") - 1);
	const reaches: WindowReaches = {
		sunday: sundayReach,
		statutory: statutoryReach,
		longest: Math.max(
			statutoryReach,
			(await loadLongestHolidayArrangementWindow(db, request.organizationId)) - 1,
		),
	};
	const factsOf = new Map<
		string,
		{ readonly facts: SundayRestFacts; readonly days: SundayRestDays }
	>();
	const replacements = new Map<string, readonly EmployeeReplacement[]>();
	const dayStarts = organizationDayStarts(request.timezone);
	const restLengths = once(() => loadRestPeriodLengths(db, request.organizationId));
	for (const { reach, employeeIds } of await employeesByReach(db, request, {
		thresholds,
		judged,
		reaches,
	})) {
		// Days matched. Ahead: room for every worked day whose window reaches the judged days; those
		// whose window ends later never take a day from them, though they can cost one the rest beside it.
		// Back: the worked days competing with those, as far as usually decides them. `judgeReplacementsOf`
		// reads further for employees whose competing worked days form a longer chain. The annual years are
		// read anyway.
		const matched: DayRange = {
			start: earlier(
				annual.start,
				judged.start.subtract({
					days: Math.max(
						MATCHED_REACHES_BACK * reaches.statutory,
						reach + ABSORBING_REACHES * reaches.statutory,
					),
				}),
			),
			endExclusive: judged.endExclusive.add({ days: 2 * reach }),
		};
		const read = await readFacts(
			db,
			request,
			{
				...matched,
				endExclusive: later(annual.endExclusive, matched.endExclusive),
			},
			{ reaches, employeeIds },
		);
		const { facts } = read;
		for await (const employeeId of inTurns(facts.employeeIds)) {
			factsOf.set(employeeId, {
				facts,
				days: employeeDays(request, facts, employeeId, dayStarts),
			});
		}
		const ofGroup = await judgeReplacementsOf(db, request, {
			read,
			daysOf: (employeeId) => factsOf.get(employeeId)?.days as SundayRestDays,
			thresholds,
			matched,
			judged,
			reaches,
			dayStarts,
			restLengths,
		});
		for (const [employeeId, judgement] of ofGroup) replacements.set(employeeId, judgement);
	}
	const tiers = request.preferences ?? DEFAULT_STATUTORY_PREFERENCES;

	const findings: JudgedSundayRestFinding[] = [];
	const inOrder = [...factsOf].sort(([a], [b]) => (a < b ? -1 : 1));
	for await (const [employeeId, { facts, days }] of inTurns(inOrder)) {
		const contractOn = coveredContracts(facts, employeeId);
		const base = { organizationId: request.organizationId, employeeId };
		for (const year of years) {
			const judgement = judgeAnnualFreeSundays({
				year,
				tiers,
				sundayOn: (sunday) => {
					const contract = contractOn(sunday);
					if (!contract) return null;
					return {
						...annualMinimumOn(thresholds, sunday, arrangementOn(contract)),
						status: days.statusOn(sunday),
					};
				},
			});
			const finding = judgement ? annualFinding(base, judgement) : null;
			if (judgement && finding) {
				findings.push({
					finding,
					review: {
						workedSundayDates: judgement.worked.map(String),
						coveredSundays: judgement.coveredSundays,
						requiredFreeSundays: judgement.requiredFreeSundays,
					},
				});
			}
		}
		// Each is worked out here, once it is final.
		for await (const { judgement, rest } of inTurns(replacements.get(employeeId) ?? [])) {
			const missing = replacementFinding(base, judgement);
			if (missing) findings.push({ finding: missing, review: null });
			const restless = rest && replacementRestFinding(base, judgement, rest);
			if (restless) findings.push({ finding: restless, review: null });
		}
	}
	return findings;
}

/** The facts of some employees and the days they were read over. */
interface ReadFacts {
	readonly facts: SundayRestFacts;
	readonly over: DayRange;
}

/**
 * The facts of `employeeIds` over the days `over`: each day is read once, also where they reach beyond
 * those `known`. What can be worked on the days before and after those read and still reach them is known
 * without its work: Sundays and public holidays, with the window each would have.
 */
async function readFacts(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	over: DayRange,
	input: {
		readonly reaches: WindowReaches;
		readonly employeeIds: readonly string[];
		readonly known?: ReadFacts;
	},
): Promise<ReadFacts> {
	const { reaches, employeeIds, known } = input;
	const back = (day: PlainDate, days: number) => day.subtract({ days });
	const ahead = (day: PlainDate, days: number) => day.add({ days });
	const judgedUntil = known ? later(over.endExclusive, known.over.endExclusive) : over.endExclusive;
	/** Those of `over` before or after the known ones, by how far what is read of each reaches. */
	const read = (
		start: (reach: number, rest: number) => PlainDate,
		endExclusive: (reach: number, rest: number) => PlainDate,
	) =>
		loadSundayRestFacts(db, {
			organizationId: request.organizationId,
			timezone: request.timezone,
			employeeIds,
			from: start(0, REST_REACHES_DAYS).toString(),
			// The rest after the last day matched is read with the days it reaches.
			until: endExclusive(0, REST_REACHES_DAYS).toString(),
			judgedUntil: ahead(judgedUntil, REST_REACHES_DAYS).toString(),
			contractDates: weekdaysOf(
				{ start: start(reaches.sunday, 0), endExclusive: endExclusive(reaches.sunday, 0) },
				7,
			).map(String),
			holidaysFrom: start(reaches.longest, 0).toString(),
			holidaysUntil: endExclusive(reaches.longest, 0).toString(),
			shiftStatuses: request.shiftStatuses,
			replacesShiftId: request.replacesShiftId ?? null,
			excludedShiftIds: request.excludedShiftIds,
		});
	const first = (reach: number) => back(over.start, reach);
	const last = (reach: number, rest: number) => ahead(over.endExclusive, reach + rest);
	if (!known) return { facts: await read(first, last), over };
	const parts = [known.facts];
	if (comparePlainDates(over.start, known.over.start) < 0) {
		parts.unshift(await read(first, (reach) => back(known.over.start, reach)));
	}
	if (comparePlainDates(over.endExclusive, known.over.endExclusive) > 0) {
		parts.push(
			// Only work was read with the rest after it, so only work starts that much later.
			await read((reach, rest) => ahead(known.over.endExclusive, reach + rest), last),
		);
	}
	return {
		facts: await mergeSundayRestFacts(employeeIds, parts),
		over: { start: earlier(over.start, known.over.start), endExclusive: judgedUntil },
	};
}

/**
 * The employees with the longest window that can reach the judged days from a holiday of theirs, in
 * days either side of it, at least the statute's: an arrangement's own window counts for those it
 * covers on such a holiday only, whoever else it covers or once covered. Those whose reach is within
 * the same doubling of the statute's are judged together, so few reads serve everyone and a year-long
 * window never widens those of others.
 */
async function employeesByReach(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	input: {
		readonly thresholds: StatutoryThresholdTable;
		readonly judged: DayRange;
		readonly reaches: WindowReaches;
	},
): Promise<{ readonly reach: number; readonly employeeIds: readonly string[] }[]> {
	const { thresholds, judged, reaches } = input;
	if (reaches.longest === reaches.statutory) {
		return [{ reach: reaches.statutory, employeeIds: request.employeeIds }];
	}
	const contracts = await loadHolidayContracts(db, {
		organizationId: request.organizationId,
		timezone: request.timezone,
		employeeIds: request.employeeIds,
		from: judged.start.subtract({ days: reaches.longest }).toString(),
		until: judged.endExclusive.add({ days: reaches.longest }).toString(),
	});
	const reachOf = (employeeId: string) => {
		let longest = reaches.statutory;
		for (const [date, contract] of contracts.get(employeeId) ?? []) {
			const day = parsePlainDate(date);
			const window =
				day.dayOfWeek === 7
					? null
					: replacementWindowOn(thresholds, "holiday", day, arrangementOn(contract));
			if (window && reachesDays(day, window.windowDays, judged)) {
				longest = Math.max(longest, window.windowDays - 1);
			}
		}
		return longest;
	};
	const groups = new Map<number, { reach: number; employeeIds: string[] }>();
	for (const employeeId of request.employeeIds) {
		const reach = reachOf(employeeId);
		let doubled = Math.max(1, reaches.statutory);
		while (doubled < reach) doubled *= 2;
		const group = groups.get(doubled) ?? { reach, employeeIds: [] };
		group.reach = Math.max(group.reach, reach);
		group.employeeIds.push(employeeId);
		groups.set(doubled, group);
	}
	return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group);
}

/** Whether a day that could replace a worked day lies within `days`. */
function reachesDays(worked: PlainDate, windowDays: number, days: DayRange): boolean {
	const day = epochDayOf(worked);
	return (
		day - (windowDays - 1) < epochDayOf(days.endExclusive) &&
		day + windowDays > epochDayOf(days.start)
	);
}

/** What the employee did on each day read: recorded work, plans and Staffing's proposals. */
function employeeDays(
	request: SundayRestEvaluationRequest,
	facts: SundayRestFacts,
	employeeId: string,
	dayStarts: OrganizationDayStarts,
): SundayRestDays {
	const proposals = employeeProposedShifts(
		facts.employeeTime,
		(request.proposedShifts ?? []).filter((proposal) => proposal.employeeId === employeeId),
		request.timezone,
	);
	return sundayRestDays({
		work: facts.workByEmployee.get(employeeId) ?? [],
		shifts: [
			...(facts.shiftsByEmployee.get(employeeId) ?? []),
			...proposedPlans(proposals, request.timezone),
		],
		now: request.now,
		timezone: request.timezone,
		coveredFuture: request.coveredFuture,
		dayStarts,
	});
}

/**
 * The effective contract on a day the employee is judged on (`isSundayRestCovered`) and whose
 * contract was read; null on any other day.
 */
function coveredContracts(
	facts: SundayRestFacts,
	employeeId: string,
): (day: PlainDate) => EffectiveContractOnDay | null {
	const contracts = facts.contracts.get(employeeId);
	const birthday = facts.birthdays.get(employeeId) ?? null;
	return (day) => {
		const contract = contracts?.get(day.toString());
		return contract && isSundayRestCovered(contract, birthday, day) ? contract : null;
	};
}

/** A worked day's replacement judgement, and that of the rest beside it once it is replaced. */
interface EmployeeReplacement {
	readonly judgement: ReplacementJudgement;
	readonly rest: ReplacementRestJudgement | null;
}

/** What is settled of a worked day, and stays the same over more days: its rest only where it is here. */
interface SettledReplacement {
	readonly judgement: ReplacementJudgement;
	readonly rest?: ReplacementRestJudgement | null;
}

/** Whether another rest length could lead to another judgement of the rest. */
const dependsOnLength = ({ rest }: EmployeeReplacement) => rest !== null && !rest.certain;

/**
 * The replacement judgements of each employee's worked days whose window reaches the judged days,
 * their outcomes and evidence the same whatever days are judged: an employee with one that worked
 * days before the days read could still change (`outcomeSettled`, of the replacement or of the rest
 * beside it) is judged again over twice as many days back, and where that is not enough over all of them,
 * together with the others like it: what is settled stays, only the others are judged again. It ends where nothing before can change them: usually at some free days to spare, an
 * absence or another gap, at the latest at the first recorded work. Which day replaces a worked day
 * replaced either way is not followed back, also not for the rest beside it: that asks for whom an
 * allocation leaves a replacement day with rest, never which day it is matched to. The rest alone can also
 * depend on worked days after those read, which may need the day with rest to be replaced at all: it is
 * followed ahead in the same way, at the latest to the last planned work.
 */
async function judgeReplacementsOf(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	input: {
		readonly read: ReadFacts;
		readonly daysOf: (employeeId: string) => SundayRestDays;
		readonly thresholds: StatutoryThresholdTable;
		readonly matched: DayRange;
		readonly judged: DayRange;
		readonly reaches: WindowReaches;
		readonly dayStarts: OrganizationDayStarts;
		readonly restLengths: () => ReturnType<typeof loadRestPeriodLengths>;
	},
): Promise<Map<string, readonly EmployeeReplacement[]>> {
	const { thresholds, judged, reaches } = input;
	const judgements = new Map<string, readonly EmployeeReplacement[]>();
	// What is settled of each employee, by worked date.
	const settledOf = new Map<string, Map<string, SettledReplacement>>();
	const keepSettled = (employeeId: string, kept: readonly SettledReplacement[]) => {
		const ofEmployee = settledOf.get(employeeId) ?? new Map<string, SettledReplacement>();
		for (const each of kept) {
			if (!each.judgement.outcomeSettled) continue;
			const { judgement, rest } = each;
			ofEmployee.set(
				judgement.worked.toString(),
				rest === null || rest?.outcomeSettled ? { judgement, rest } : { judgement },
			);
		}
		settledOf.set(employeeId, ofEmployee);
	};
	let { read, matched, daysOf } = input;
	let open: readonly string[] = read.facts.employeeIds;
	// The days each open employee's worked days can reach.
	let reachedDays: ReadonlyMap<string, DayRange> | null = null;
	for (let reads = 1; ; reads += 1) {
		const { facts } = read;
		// The rest is judged once the replacement it is beside is settled, or nothing is left to read back.
		const settled = new Map<string, JudgedMatching>();
		const deferred = new Map<string, JudgedMatching>();
		for await (const employeeId of inTurns(open)) {
			const matching = employeeReplacementMatching({
				employeeId,
				facts,
				thresholds,
				days: daysOf(employeeId),
				contractOn: coveredContracts(facts, employeeId),
				range: matched,
				reaches,
				judged,
				timezone: request.timezone,
			});
			if (!matching) continue;
			const known = settledOf.get(employeeId);
			const judgedDays: JudgedMatching = {
				matching,
				replaced: judgeReplacementDays(matching).map(
					(judgement) => known?.get(judgement.worked.toString())?.judgement ?? judgement,
				),
				settledRest: (worked) => known?.get(worked.toString())?.rest,
			};
			const reported = reportedOf(judgedDays).map(({ judgement, rest }) => ({ judgement, rest }));
			keepSettled(employeeId, reported);
			const outcomesSettled = reported.every(({ judgement }) => judgement.outcomeSettled);
			(outcomesSettled ? settled : deferred).set(employeeId, judgedDays);
		}
		const judgeRest = async (of: ReadonlyMap<string, JudgedMatching>) => {
			for (const [employeeId, judgedDays] of await judgeRestOf(db, request, {
				thresholds,
				restLengths: input.restLengths,
				of,
			})) {
				judgements.set(employeeId, judgedDays);
				keepSettled(employeeId, judgedDays);
			}
		};
		await judgeRest(settled);
		// What the rest of an employee needs: days before those read, after them, or both.
		const needs = (employeeId: string, side: "before" | "after") =>
			!deferred.has(employeeId) &&
			(judgements.get(employeeId) ?? []).some(({ rest }) => rest?.unread[side]);
		const unsettled = open.filter(
			(employeeId) =>
				deferred.has(employeeId) || needs(employeeId, "before") || needs(employeeId, "after"),
		);
		if (unsettled.length === 0) return judgements;
		reachedDays ??= await reachableDays(db, request, unsettled, reaches.longest);
		const { start, endExclusive } = matched;
		const reached = (employeeId: string) => reachedDays?.get(employeeId) ?? matched;
		const readsBack = (employeeId: string) =>
			comparePlainDates(reached(employeeId).start, start) < 0;
		const last = new Map([...deferred].filter(([employeeId]) => !readsBack(employeeId)));
		for (const employeeId of last.keys()) deferred.delete(employeeId);
		await judgeRest(last);
		const leftBefore = unsettled.filter(
			(employeeId) =>
				(deferred.has(employeeId) || needs(employeeId, "before")) && readsBack(employeeId),
		);
		const leftAfter = unsettled.filter(
			(employeeId) =>
				needs(employeeId, "after") &&
				comparePlainDates(reached(employeeId).endExclusive, endExclusive) > 0,
		);
		open = [...new Set([...leftBefore, ...leftAfter])].sort();
		if (open.length === 0) return judgements;
		// Twice as far; all the way where that was not enough, or not much is left.
		const reach = {
			start: leftBefore.map((employeeId) => reached(employeeId).start).reduce(earlier, start),
			endExclusive: leftAfter
				.map((employeeId) => reached(employeeId).endExclusive)
				.reduce(later, endExclusive),
		};
		const daysBack = (from: PlainDate) => epochDayOf(judged.start) - epochDayOf(from);
		const daysAhead = (to: PlainDate) => epochDayOf(to) - epochDayOf(judged.endExclusive);
		const allTheWay = (toReach: number, done: number) =>
			reads > 1 || toReach <= ALL_THE_WAY_WITHIN * done;
		const [back, ahead] = [daysBack(start), daysAhead(endExclusive)];
		matched = {
			start: allTheWay(daysBack(reach.start), back)
				? reach.start
				: judged.start.subtract({ days: 2 * back }),
			endExclusive: allTheWay(daysAhead(reach.endExclusive), ahead)
				? reach.endExclusive
				: judged.endExclusive.add({ days: 2 * ahead }),
		};
		read = await readFacts(db, request, matched, { reaches, employeeIds: open, known: read });
		const reread = read.facts;
		daysOf = (employeeId) => employeeDays(request, reread, employeeId, input.dayStarts);
	}
}

/** The § 5 rest the statute sets on a day, in minutes. */
function restBaselineOn(thresholds: StatutoryThresholdTable, day: PlainDate): number | null {
	return thresholds.valueOn("de_arbzg_min_daily_rest_minutes", day.toString());
}

/**
 * Whether it matters by whose policy any of `days` (`YYYY-MM-DD`) is measured: a work policy of the
 * organization sets another rest than the statute on it, or the statute sets none, which leaves an
 * employee without a policy of their own nothing to need.
 */
function restLengthVaries(
	thresholds: StatutoryThresholdTable,
	lengths: Awaited<ReturnType<typeof loadRestPeriodLengths>>,
	days: () => readonly string[],
): boolean {
	if (!lengths) return false;
	return days().some((day) => {
		const baseline = restBaselineOn(thresholds, parsePlainDate(day));
		return baseline !== lengths.shortest || baseline !== lengths.longest;
	});
}

/** An employee's matching with the replacement judgements of its obligations, in their order. */
interface JudgedMatching {
	readonly matching: ReplacementMatching;
	readonly replaced: readonly ReplacementJudgement[];
	/** The rest of a worked day where it is settled, null where there is none to judge. */
	readonly settledRest: (worked: PlainDate) => ReplacementRestJudgement | null | undefined;
}

/** The replacement judgements reported, with the index of their obligation and their rest if settled. */
function reportedOf({ matching, replaced, settledRest }: JudgedMatching) {
	return replaced.flatMap((judgement, index) =>
		matching.reported.has(matching.obligations[index] as ReplacementObligation)
			? [{ judgement, index, rest: settledRest(judgement.worked) }]
			: [],
	);
}

/**
 * The reported worked days of `of`, each replaced one with the judgement of the rest beside it, by the
 * rest that applies to the employee on each day: the minimum rest period of the adult ArbZG regulation
 * covering them on it, else the statute's; with neither, no length says what they need, so a replacement
 * day needs none beside it and nothing is reported. Where a policy sets another length than the statute's,
 * or the statute none, only those who are not certain of their rest by the longest one need their
 * contracts: read together, on the days that could replace a worked day.
 */
async function judgeRestOf(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	input: {
		readonly thresholds: StatutoryThresholdTable;
		readonly restLengths: () => ReturnType<typeof loadRestPeriodLengths>;
		readonly of: ReadonlyMap<string, JudgedMatching>;
	},
): Promise<Map<string, readonly EmployeeReplacement[]>> {
	const { thresholds } = input;
	const judgements = new Map<string, readonly EmployeeReplacement[]>();
	const byPolicy = new Map<string, JudgedMatching>();
	for await (const [employeeId, judged] of inTurns(input.of)) {
		const reported = reportedOf(judged);
		if (!reported.some(({ judgement }) => judgement.outcome === "replaced")) {
			judgements.set(
				employeeId,
				reported.map(({ judgement }) => ({ judgement, rest: null })),
			);
			continue;
		}
		const lengths = await input.restLengths();
		// Whoever is certain of rest by the longest length that can apply to anyone has it under any policy.
		const byLongest = withRest(judged, (day) => {
			const baseline = restBaselineOn(thresholds, day);
			return lengths ? Math.max(lengths.longest, baseline ?? 0) : baseline;
		});
		judgements.set(employeeId, byLongest);
		if (
			byLongest.some(dependsOnLength) &&
			restLengthVaries(thresholds, lengths, judged.matching.possibleDays)
		) {
			byPolicy.set(employeeId, judged);
		}
	}
	if (byPolicy.size === 0) return judgements;
	const contracts = await loadDayContracts(db, {
		organizationId: request.organizationId,
		timezone: request.timezone,
		datesByEmployee: new Map(
			[...byPolicy].map(([employeeId, { matching }]) => [employeeId, matching.possibleDays()]),
		),
	});
	for await (const [employeeId, judged] of inTurns(byPolicy)) {
		const ofEmployee = contracts.get(employeeId);
		judgements.set(
			employeeId,
			withRest(
				judged,
				(day) =>
					adultArbzgRegulationOn(ofEmployee?.get(day.toString()))?.minRestPeriodMinutes ??
					restBaselineOn(thresholds, day),
			),
		);
	}
	return judgements;
}

/** The reported worked days, each replaced one with the judgement of the rest beside it. */
function withRest(
	judged: JudgedMatching,
	requiredOn: (day: PlainDate) => number | null,
): EmployeeReplacement[] {
	const reported = reportedOf(judged);
	const asked = new Map(
		reported.flatMap(({ judgement, index, rest }) =>
			rest === undefined ? [[index, judgement] as const] : [],
		),
	);
	const rests = judgeReplacementRest({
		...judged.matching,
		replaced: judged.replaced.map((_, index) => asked.get(index) ?? null),
		requiredOn,
	});
	return reported.map(({ judgement, index, rest }) => {
		if (rest !== undefined) return { judgement, rest };
		return { judgement, rest: judgement.outcome === "replaced" ? (rests[index] ?? null) : null };
	});
}

/**
 * The days a worked day of each employee can reach. From one window before their first recorded work, or
 * before today when that is earlier: a day before today without recorded work is free, so only days from
 * today on can be worked by a plan. To one window after their last planned work, or after today when that
 * is later.
 */
async function reachableDays(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	employeeIds: readonly string[],
	reach: number,
): Promise<Map<string, DayRange>> {
	const today = plainDateAt(request.now, request.timezone);
	const of = { organizationId: request.organizationId, timezone: request.timezone, employeeIds };
	const firstWork = await loadFirstRecordedWorkDays(db, of);
	const lastPlan = await loadLastPlannedDays(db, { ...of, shiftStatuses: request.shiftStatuses });
	const proposed = (request.proposedShifts ?? []).map(({ employeeId, date }) => ({
		employeeId,
		date: parsePlainDate(date),
	}));
	return new Map(
		employeeIds.map((employeeId) => {
			const lastDay = proposed
				.filter((proposal) => proposal.employeeId === employeeId)
				.map(({ date }) => date)
				.reduce(later, later(lastPlan.get(employeeId) ?? today, today));
			return [
				employeeId,
				{
					start: earlier(firstWork.get(employeeId) ?? today, today).subtract({ days: reach }),
					// It may end the day after, and an event-local day may sit up to a day off.
					endExclusive: lastDay.add({ days: 2 + reach + 1 }),
				},
			];
		}),
	);
}

/** The worked days that may exist beyond the days read; see `judgeReplacementRest`. */
type Unread = NonNullable<Parameters<typeof judgeReplacementRest>[0]["unreadAfter"]>;

/**
 * What an employee's worked Sundays and Werktag public holidays are matched from (§ 11 Abs. 3 ArbZG):
 * every covered worked day read competes for the free days read.
 */
interface ReplacementMatching {
	readonly obligations: readonly ReplacementObligation[];
	/** Those whose window reaches the judged days: what is reported. */
	readonly reported: ReadonlySet<ReplacementObligation>;
	readonly unreadBefore: Unread;
	readonly unreadAfter: Unread;
	readonly dayOn: (day: PlainDate) => ReplacementDayFacts | null;
	readonly restBeside: SundayRestDays["restBeside"];
	readonly firstWithoutRoster: SundayRestDays["firstWithoutRoster"];
	/** The days read that could replace a worked day, given or on a day not read (`YYYY-MM-DD`), in order. */
	readonly possibleDays: () => string[];
}

/** An employee's matching; null when no worked day of theirs is reported. */
function employeeReplacementMatching(input: {
	readonly employeeId: string;
	readonly facts: SundayRestFacts;
	readonly thresholds: StatutoryThresholdTable;
	readonly days: SundayRestDays;
	readonly contractOn: (day: PlainDate) => EffectiveContractOnDay | null;
	readonly range: DayRange;
	readonly reaches: WindowReaches;
	readonly judged: DayRange;
	readonly timezone: string;
}): ReplacementMatching | null {
	const { range, judged } = input;
	const holidays = input.facts.publicHolidaysByEmployee.get(input.employeeId) ?? new Set<string>();
	const absences = input.facts.absenceDaysByEmployee.get(input.employeeId) ?? new Set<string>();
	const employedOn = employedDays(
		input.facts.employeeTime.stintsOf(input.employeeId),
		input.timezone,
	);
	const inRange = (day: PlainDate) =>
		comparePlainDates(day, range.start) >= 0 && comparePlainDates(day, range.endExclusive) < 0;

	// A Sunday holiday is a Sunday: only the Sunday rule applies to it, and no Sunday replaces anything.
	const holidayDays = [...holidays].map(parsePlainDate).filter((day) => day.dayOfWeek !== 7);
	/** The window of `day`, were it worked; null when the employee owes no replacement day for it. */
	const obligationOn = (day: PlainDate): ReplacementObligation | null => {
		const contract = input.contractOn(day);
		if (!contract) return null;
		const rule: ReplacementRule = day.dayOfWeek === 7 ? "sunday" : "holiday";
		const window = replacementWindowOn(input.thresholds, rule, day, arrangementOn(contract));
		return window && { worked: day, rule, ...window };
	};
	const obligations: ReplacementObligation[] = [];
	const reported = new Set<ReplacementObligation>();
	const endingAfter: ReplacementObligation[] = [];
	for (const day of [...weekdaysOf(range, 7), ...holidayDays.filter(inRange)]) {
		if (input.days.statusOn(day) !== "worked") continue;
		const obligation = obligationOn(day);
		if (!obligation) continue;
		// A window ending after the days read ends after every reported one: it takes no day of theirs.
		if (comparePlainDates(day.add({ days: obligation.windowDays }), range.endExclusive) > 0) {
			endingAfter.push(obligation);
			continue;
		}
		obligations.push(obligation);
		if (reachesDays(day, obligation.windowDays, judged)) reported.add(obligation);
	}
	if (reported.size === 0) return null;

	/** What could be worked on the days not read `beside` gives for a window's reach. */
	const unread = (beside: (reach: number) => DayRange): ReplacementObligation[] => {
		const longest = beside(input.reaches.longest);
		return [
			...weekdaysOf(beside(input.reaches.sunday), 7),
			...holidayDays.filter(
				(day) =>
					comparePlainDates(day, longest.start) >= 0 &&
					comparePlainDates(day, longest.endExclusive) < 0,
			),
		].flatMap((day) => obligationOn(day) ?? []);
	};
	const unreadBefore = unread((reach) => ({
		start: range.start.subtract({ days: reach }),
		endExclusive: range.start,
	}));
	const unreadAfter = unread((reach) => ({
		start: range.endExclusive,
		endExclusive: range.endExclusive.add({ days: reach }),
	}));

	const firstDay = epochDayOf(range.start);
	const endDay = epochDayOf(range.endExclusive);
	const holidaySet = new Set(holidayDays.map(epochDayOf));
	const absenceSet = new Set([...absences].map((date) => epochDayOf(parsePlainDate(date))));
	// Each day is worked out once: the rest beside replacement days is matched from them again.
	const known = new Map<number, ReplacementDayFacts | null>();
	const dayFacts = (day: PlainDate, epochDay: number): ReplacementDayFacts | null => {
		if (epochDay < firstDay || epochDay >= endDay) return null;
		return {
			status: input.days.statusOn(day),
			publicHoliday: holidaySet.has(epochDay),
			absent: absenceSet.has(epochDay),
			employed: employedOn(day),
		};
	};
	const dayOn = (day: PlainDate): ReplacementDayFacts | null => {
		const epochDay = epochDayOf(day);
		let facts = known.get(epochDay);
		if (facts === undefined) {
			facts = dayFacts(day, epochDay);
			known.set(epochDay, facts);
		}
		return facts;
	};
	return {
		obligations,
		reported,
		unreadBefore: { day: range.start, obligations: unreadBefore },
		unreadAfter: { day: range.endExclusive, obligations: [...endingAfter, ...unreadAfter] },
		dayOn,
		restBeside: input.days.restBeside,
		firstWithoutRoster: input.days.firstWithoutRoster,
		possibleDays: () => {
			const reached = new Set<number>();
			for (const { worked, windowDays } of [
				...obligations,
				...unreadBefore,
				...endingAfter,
				...unreadAfter,
			]) {
				const day = epochDayOf(worked);
				const last = Math.min(day + windowDays, endDay);
				for (let each = Math.max(day - windowDays + 1, firstDay); each < last; each += 1) {
					reached.add(each);
				}
			}
			return [...reached]
				.sort((a, b) => a - b)
				.flatMap((epochDay) => {
					const day = dateOf(epochDay);
					return couldReplace(day, dayOn(day)) ? [day.toString()] : [];
				});
		},
	};
}
