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
 * § 11 Abs. 4 adjacency (#2126) extends it here.
 *
 * Findings are advisory: they never set `blocksPublication`. They carry days only, never wages, and
 * an org admin can acknowledge them with a reason (`arbzg_sunday_rest_review`), which documents a
 * review and never counts as a free Sunday.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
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
import {
	loadStatutoryAcknowledgementStates,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { employeeProposedShifts } from "../employee-time";
import {
	type StatutoryFinding,
	type StatutoryFindingAcknowledgement,
	statutoryFindingId,
} from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { DEFAULT_STATUTORY_PREFERENCES, type StatutoryPreferences } from "../preferences";
import type { StatutoryProposedShift } from "../scheduling/contributor";
import { loadStatutoryThresholds, type StatutoryThresholdTable } from "../thresholds";
import { isMinorOn } from "../youth/age";
import { type AnnualSundayJudgement, type CoveredSunday, judgeAnnualFreeSundays } from "./annual";
import {
	epochDayOf,
	type SundayRestDays,
	type SundayRestPlannedShift,
	sundayRestDays,
} from "./days";
import {
	type SundayRestDocumentedReview,
	sundayRestAcknowledgementStatus,
} from "./documented-review";
import {
	loadFirstRecordedWorkDays,
	loadHolidayContracts,
	loadSundayRestFacts,
	SUNDAY_REST_THRESHOLD_KEYS,
	type SundayRestFacts,
	type SundayRestReader,
	type SundayRestShiftStatus,
} from "./facts";
import {
	judgeReplacementDays,
	type ReplacementJudgement,
	type ReplacementObligation,
	type ReplacementRule,
} from "./replacement";

export const sundayRestFindingKinds = [
	"arbzg_free_sundays_annual",
	"arbzg_sunday_replacement_missing",
	"arbzg_holiday_replacement_missing",
] as const;
export type SundayRestFindingKind = (typeof sundayRestFindingKinds)[number];
export type SundayRestFinding = StatutoryFinding<SundayRestFindingKind>;

export function isSundayRestFindingKind(kind: string): kind is SundayRestFindingKind {
	return (sundayRestFindingKinds as readonly string[]).includes(kind);
}

const ANNUAL_REFERENCE = "§ 11 Abs. 1 ArbZG";
/** Appended where a § 12 collective arrangement sets the free Sundays or the holiday window. */
const ANNUAL_ARRANGEMENT_REFERENCE = " i. V. m. § 12 Satz 1 Nr. 1 ArbZG";
const HOLIDAY_ARRANGEMENT_REFERENCE = " i. V. m. § 12 Satz 1 Nr. 2 ArbZG";
const REPLACEMENT: Record<
	ReplacementRule,
	{ readonly kind: SundayRestFindingKind; readonly reference: string }
> = {
	sunday: { kind: "arbzg_sunday_replacement_missing", reference: "§ 11 Abs. 3 Satz 1 ArbZG" },
	holiday: { kind: "arbzg_holiday_replacement_missing", reference: "§ 11 Abs. 3 Satz 2 ArbZG" },
};

export interface SundayRestEvaluationRequest {
	readonly organizationId: string;
	/** Organization calendar timezone: shifts, "today" and the calendar year. */
	readonly timezone: string;
	/** Organization-local days judged, `[start, endExclusive)`: every calendar year they touch. */
	readonly window: { readonly start: string; readonly endExclusive: string };
	/**
	 * The days whose replacement rest days are judged: every worked Sunday or holiday whose window
	 * reaches them. `window` when left out. The review inbox passes its horizon here, so the 31 March
	 * grace of last year's annual finding never lists last year's replacement days again.
	 */
	readonly replacementWindow?: { readonly start: string; readonly endExclusive: string };
	readonly employeeIds: readonly string[];
	/** Scheduling: draft and published. Review inbox: published only. */
	readonly shiftStatuses: readonly SundayRestShiftStatus[];
	/**
	 * Organization-local days from today on that a roster covers, `[start, endExclusive)`: a future
	 * day without work is free there and unknown elsewhere.
	 */
	readonly coveredFuture: { readonly start: string; readonly endExclusive: string };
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
	const windowDays = thresholds.valueOn(
		rule === "sunday"
			? "de_arbzg_sunday_replacement_window_days"
			: "de_arbzg_holiday_replacement_window_days",
		worked.toString(),
	);
	return windowDays === null || windowDays < 1 ? null : { windowDays, arrangement: null };
}

/** The longest replacement window any loaded baseline of `rule` sets, in days (0 when none). */
function longestStatutoryWindow(
	thresholds: StatutoryThresholdTable,
	rule: ReplacementRule,
): number {
	const key =
		rule === "sunday"
			? "de_arbzg_sunday_replacement_window_days"
			: "de_arbzg_holiday_replacement_window_days";
	return Math.max(0, ...thresholds.rows(key).map((row) => row.value));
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
			},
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
			},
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
		if (!subject) return finding;
		const state = states.get(subject);
		const acknowledgement: StatutoryFindingAcknowledgement = {
			status: sundayRestAcknowledgementStatus(review, state),
			acknowledgedAt: state.latest?.acknowledgedAt ?? null,
			acknowledgedBy: state.latest?.acknowledgedBy ?? null,
			reason: state.latest?.reason ?? null,
		};
		return { ...finding, acknowledgement };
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

/** Days a replacement window reaches either side of the worked day. */
interface WindowReaches {
	/** The longest window of a Sunday (`windowDays - 1`). */
	readonly sunday: number;
	/** The longest window the statute sets for a Sunday or a holiday. */
	readonly statutory: number;
	/** The longest window that can apply to anyone in the organization, on any day. */
	readonly longest: number;
}

/** Employees judged before other work of the process gets its turn: judging them waits on nothing. */
const EMPLOYEES_PER_TURN = 25;

async function* inTurns<T>(items: Iterable<T>): AsyncGenerator<T> {
	let taken = 0;
	for (const item of items) {
		if (taken > 0 && taken % EMPLOYEES_PER_TURN === 0) await nextTurn();
		taken += 1;
		yield item;
	}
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
				judged.endExclusive.add({ days: 2 * MAX_HOLIDAY_WINDOW_DAYS }),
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
	const replacements = new Map<string, readonly ReplacementJudgement[]>();
	for (const { reach, employeeIds } of await employeesByReach(db, request, {
		thresholds,
		judged,
		reaches,
	})) {
		// Days matched. Ahead: room for every worked day whose window reaches the judged days; those
		// whose window ends later never take a day from them. Back: the worked days competing with
		// those, as far as usually decides them; `judgeReplacementsOf` reads further back for employees
		// whose competing worked days form a longer chain. The annual years are read anyway.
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
		// What can be worked on the days before those read and still reach them is known without its
		// work: Sundays and public holidays, with the window each would have.
		const readFacts = (over: DayRange, of: readonly string[]) =>
			loadSundayRestFacts(db, {
				organizationId: request.organizationId,
				timezone: request.timezone,
				employeeIds: of,
				from: over.start.toString(),
				until: over.endExclusive.toString(),
				contractDates: weekdaysOf(
					{ ...over, start: over.start.subtract({ days: reaches.sunday }) },
					7,
				).map(String),
				holidaysFrom: over.start.subtract({ days: reaches.longest }).toString(),
				shiftStatuses: request.shiftStatuses,
				replacesShiftId: request.replacesShiftId ?? null,
				excludedShiftIds: request.excludedShiftIds,
			});
		const facts = await readFacts(
			{ ...matched, endExclusive: later(annual.endExclusive, matched.endExclusive) },
			employeeIds,
		);
		for await (const employeeId of inTurns(facts.employeeIds)) {
			factsOf.set(employeeId, { facts, days: employeeDays(request, facts, employeeId) });
		}
		const ofGroup = await judgeReplacementsOf(db, request, {
			facts,
			daysOf: (employeeId) => factsOf.get(employeeId)?.days as SundayRestDays,
			thresholds,
			matched,
			judged,
			reaches,
			readFacts,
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
		for (const judgement of replacements.get(employeeId) ?? []) {
			const finding = replacementFinding(base, judgement);
			if (finding) findings.push({ finding, review: null });
		}
	}
	return findings;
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
	return (
		comparePlainDates(worked.subtract({ days: windowDays - 1 }), days.endExclusive) < 0 &&
		comparePlainDates(worked.add({ days: windowDays }), days.start) > 0
	);
}

/** What the employee did on each day read: recorded work, plans and Staffing's proposals. */
function employeeDays(
	request: SundayRestEvaluationRequest,
	facts: SundayRestFacts,
	employeeId: string,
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

/**
 * The replacement judgements of each employee's worked days whose window reaches the judged days,
 * their outcomes and evidence the same whatever days are judged: an employee with one that worked
 * days before the days read could still change (`outcomeSettled`) is judged again over twice as many
 * days back, as often as it takes, together with the others like it. It ends where nothing before can
 * change them: usually at some free days to spare, an absence or another gap, at the latest at the
 * first recorded work. The replacement day of a worked day replaced either way is not followed back:
 * only where a judgement is `settled` is it the final one.
 */
async function judgeReplacementsOf(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	input: {
		readonly facts: SundayRestFacts;
		readonly daysOf: (employeeId: string) => SundayRestDays;
		readonly thresholds: StatutoryThresholdTable;
		readonly matched: DayRange;
		readonly judged: DayRange;
		readonly reaches: WindowReaches;
		readonly readFacts: (
			over: DayRange,
			employeeIds: readonly string[],
		) => Promise<SundayRestFacts>;
	},
): Promise<Map<string, readonly ReplacementJudgement[]>> {
	const { thresholds, judged, reaches } = input;
	const judgements = new Map<string, readonly ReplacementJudgement[]>();
	let { facts, matched, daysOf } = input;
	let open: readonly string[] = facts.employeeIds;
	// The first day each open employee's worked days can reach.
	let firstDays: ReadonlyMap<string, PlainDate> | null = null;
	for (;;) {
		const unsettled: string[] = [];
		for await (const employeeId of inTurns(open)) {
			const judgedDays = judgeEmployeeReplacementDays({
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
			judgements.set(employeeId, judgedDays);
			if (judgedDays.some((judgement) => !judgement.outcomeSettled)) unsettled.push(employeeId);
		}
		if (unsettled.length === 0) return judgements;
		firstDays ??= await firstReachedDays(db, request, unsettled, reaches.longest);
		const { start } = matched;
		const reached = (employeeId: string) => firstDays?.get(employeeId) ?? start;
		open = unsettled.filter((employeeId) => comparePlainDates(reached(employeeId), start) < 0);
		const [firstOpen, ...others] = open;
		if (firstOpen === undefined) return judgements;
		const back = start.until(judged.start, { largestUnit: "days" }).days;
		matched = {
			start: later(
				judged.start.subtract({ days: 2 * back }),
				others.map(reached).reduce(earlier, reached(firstOpen)),
			),
			endExclusive: matched.endExclusive,
		};
		facts = await input.readFacts(matched, open);
		const reread = facts;
		daysOf = (employeeId) => employeeDays(request, reread, employeeId);
	}
}

/**
 * The first day a worked day of each employee can reach: one window before their first recorded
 * work, or before today when that is earlier (a day before today without recorded work is free, so
 * only days from today on can be worked by a plan).
 */
async function firstReachedDays(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	employeeIds: readonly string[],
	reach: number,
): Promise<Map<string, PlainDate>> {
	const today = plainDateAt(request.now, request.timezone);
	const firstWork = await loadFirstRecordedWorkDays(db, {
		organizationId: request.organizationId,
		timezone: request.timezone,
		employeeIds,
	});
	return new Map(
		employeeIds.map((employeeId) => [
			employeeId,
			earlier(firstWork.get(employeeId) ?? today, today).subtract({ days: reach }),
		]),
	);
}

/**
 * The replacement rest days of one employee's worked Sundays and Werktag public holidays whose
 * window reaches the judged days (§ 11 Abs. 3 ArbZG): every covered worked day in `range` competes
 * for free days, and the judgements of those reaching the judged days are returned, each with the
 * replacement day it was matched to (#2126 judges the rest around it) and whether worked days
 * before `range` could still change the day or the outcome.
 */
function judgeEmployeeReplacementDays(input: {
	readonly employeeId: string;
	readonly facts: SundayRestFacts;
	readonly thresholds: StatutoryThresholdTable;
	readonly days: SundayRestDays;
	readonly contractOn: (day: PlainDate) => EffectiveContractOnDay | null;
	readonly range: DayRange;
	readonly reaches: WindowReaches;
	readonly judged: DayRange;
	readonly timezone: string;
}): ReplacementJudgement[] {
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
	for (const day of [...weekdaysOf(range, 7), ...holidayDays.filter(inRange)]) {
		if (input.days.statusOn(day) !== "worked") continue;
		const obligation = obligationOn(day);
		// A window ending after the days read ends after every reported one: it takes no day of theirs.
		if (
			!obligation ||
			comparePlainDates(day.add({ days: obligation.windowDays }), range.endExclusive) > 0
		) {
			continue;
		}
		obligations.push(obligation);
		if (reachesDays(day, obligation.windowDays, judged)) reported.add(obligation);
	}
	if (reported.size === 0) return [];

	const before = (reach: number): DayRange => ({
		start: range.start.subtract({ days: reach }),
		endExclusive: range.start,
	});
	const longest = before(input.reaches.longest);
	const unread = [
		...weekdaysOf(before(input.reaches.sunday), 7),
		...holidayDays.filter(
			(day) =>
				comparePlainDates(day, longest.start) >= 0 &&
				comparePlainDates(day, longest.endExclusive) < 0,
		),
	].flatMap((day) => obligationOn(day) ?? []);

	const firstDay = epochDayOf(range.start);
	const endDay = epochDayOf(range.endExclusive);
	const holidaySet = new Set(holidayDays.map(epochDayOf));
	const absenceSet = new Set([...absences].map((date) => epochDayOf(parsePlainDate(date))));
	const judgements = judgeReplacementDays({
		obligations,
		unreadBefore: { day: range.start, obligations: unread },
		dayOn: (day) => {
			const epochDay = epochDayOf(day);
			if (epochDay < firstDay || epochDay >= endDay) return null;
			return {
				status: input.days.statusOn(day),
				publicHoliday: holidaySet.has(epochDay),
				absent: absenceSet.has(epochDay),
				employed: employedOn(day),
			};
		},
	});
	return judgements.filter((_, index) => reported.has(obligations[index] as ReplacementObligation));
}
