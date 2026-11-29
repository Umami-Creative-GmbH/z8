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
 * ArbZG, #2124). § 12 collective arrangements (#2125) and § 11 Abs. 4 adjacency (#2126) extend it
 * here.
 *
 * Findings are advisory: they never set `blocksPublication`. They carry days only, never wages, and
 * an org admin can acknowledge them with a reason (`arbzg_sunday_rest_review`), which documents a
 * review and never counts as a free Sunday.
 */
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
import { type AnnualSundayJudgement, judgeAnnualFreeSundays } from "./annual";
import { type SundayRestDays, type SundayRestPlannedShift, sundayRestDays } from "./days";
import {
	type SundayRestDocumentedReview,
	sundayRestAcknowledgementStatus,
} from "./documented-review";
import {
	loadFirstRecordedWorkDays,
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

/** The free Sundays per calendar year that apply on `sunday`: the statutory baseline. */
function annualMinimumOn(thresholds: StatutoryThresholdTable, sunday: PlainDate): number | null {
	return thresholds.valueOn("de_arbzg_min_free_sundays_per_year", sunday.toString());
}

/**
 * The calendar days of the replacement window after a worked day under `rule`, the worked day
 * included: the statutory baseline in force on the worked day. Null when no replacement day is owed
 * (#2125: a § 12 arrangement may set its own holiday window or none; the Sunday window never
 * changes).
 */
function replacementWindowDaysOn(
	thresholds: StatutoryThresholdTable,
	rule: ReplacementRule,
	worked: PlainDate,
): number | null {
	return thresholds.valueOn(
		rule === "sunday"
			? "de_arbzg_sunday_replacement_window_days"
			: "de_arbzg_holiday_replacement_window_days",
		worked.toString(),
	);
}

/** The longest replacement window any loaded baseline sets, in days (0 when none is loaded). */
function longestReplacementWindow(thresholds: StatutoryThresholdTable): number {
	return Math.max(
		0,
		...thresholds.rows("de_arbzg_sunday_replacement_window_days").map((row) => row.value),
		...thresholds.rows("de_arbzg_holiday_replacement_window_days").map((row) => row.value),
	);
}

/**
 * Employed as an employee on `day` (organization calendar), as the contract resolver decides it: no
 * day before the hire or after the departure, and no External Contractor day, replaces anything.
 */
function employedOn(stints: EngagementStints, day: PlainDate, timezone: string): boolean {
	if (stints.periods.length === 0) return stints.employeeEngagementKind === "employee";
	const { isEmployed, period } = resolveEmploymentPeriodForDay(stints.periods, day, timezone);
	return isEmployed && period?.engagementKind === "employee";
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
		legalReference: ANNUAL_REFERENCE,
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
			},
		},
		// What the decision rests on: which Sundays are worked, of how many covered, against which
		// minimum. Not `now`, and not which Sundays are still unknown: a roster covering them with
		// free days changes nothing documented. Fewer worked Sundays change it too, but leave the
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
		legalReference: reference,
		summary: { tier: missing ? "exceeded" : "warning" },
		adminDetail: {
			facts: {
				windowDays: judgement.windowDays,
				windowStart: judgement.window.start,
				windowEndExclusive: judgement.window.endExclusive,
			},
		},
		// What the decision rests on: the worked day, its window, and whether a day no roster covers
		// could still replace it. Which free days other worked days took is not documented: a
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
 * How many times the longest window (55 days) the days matched reach back before the judged days:
 * two that the reported windows span themselves, two for days to spare to absorb what came before.
 */
const MATCHED_REACHES_BACK = 4;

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
	const thresholds = await loadStatutoryThresholds(db, {
		keys: SUNDAY_REST_THRESHOLD_KEYS,
		from: ARBZG_IN_FORCE,
		until: later(annual.endExclusive, judged.endExclusive.add({ years: 1 })).toString(),
	});
	// Days matched. Ahead: room for every worked day whose window reaches the judged days; those
	// whose window ends later never take a day from them. Back: the worked days competing with those,
	// as far as usually decides them; `judgeReplacementsOf` reads further back for employees whose
	// competing worked days form a longer chain. Days read: those and the annual years.
	const reach = Math.max(0, longestReplacementWindow(thresholds) - 1);
	const matched: DayRange = {
		start: judged.start.subtract({ days: MATCHED_REACHES_BACK * reach }),
		endExclusive: judged.endExclusive.add({ days: 2 * reach }),
	};
	const range: DayRange = {
		start: earlier(annual.start, matched.start),
		endExclusive: later(annual.endExclusive, matched.endExclusive),
	};
	const readFacts = (over: DayRange, employeeIds: readonly string[]) =>
		loadSundayRestFacts(db, {
			organizationId: request.organizationId,
			timezone: request.timezone,
			employeeIds,
			from: over.start.toString(),
			until: over.endExclusive.toString(),
			contractDates: weekdaysOf(over, 7).map(String),
			shiftStatuses: request.shiftStatuses,
			replacesShiftId: request.replacesShiftId ?? null,
			excludedShiftIds: request.excludedShiftIds,
		});
	const facts = await readFacts(range, request.employeeIds);
	const daysByEmployee = new Map(
		facts.employeeIds.map((employeeId) => [employeeId, employeeDays(request, facts, employeeId)]),
	);
	const replacements = await judgeReplacementsOf(db, request, {
		facts,
		daysByEmployee,
		thresholds,
		matched,
		judged,
		reach,
		readFacts,
	});
	const tiers = request.preferences ?? DEFAULT_STATUTORY_PREFERENCES;

	const findings: JudgedSundayRestFinding[] = [];
	for (const employeeId of facts.employeeIds) {
		const days = daysByEmployee.get(employeeId) as SundayRestDays;
		const covered = coveredDays(facts, employeeId);
		const base = { organizationId: request.organizationId, employeeId };
		for (const year of years) {
			const judgement = judgeAnnualFreeSundays({
				year,
				tiers,
				sundayOn: (sunday) =>
					covered(sunday)
						? {
								minimum: annualMinimumOn(thresholds, sunday),
								status: days.statusOn(sunday),
							}
						: null,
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

/** Whether the employee is judged on a day whose contract was read (`isSundayRestCovered`). */
function coveredDays(facts: SundayRestFacts, employeeId: string): (day: PlainDate) => boolean {
	const contracts = facts.contracts.get(employeeId);
	const birthday = facts.birthdays.get(employeeId) ?? null;
	return (day) => isSundayRestCovered(contracts?.get(day.toString()), birthday, day);
}

/**
 * The replacement judgements of each employee's worked days whose window reaches the judged days,
 * the same whatever days are judged: an employee with one that worked days before the days read
 * could still change (`settled`) is judged again over twice as many days back, as often as it
 * takes, together with the others like it. It ends where nothing before can compete: usually at
 * some free days to spare, an absence or another gap, at the latest at the first recorded work.
 */
async function judgeReplacementsOf(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
	input: {
		readonly facts: SundayRestFacts;
		readonly daysByEmployee: ReadonlyMap<string, SundayRestDays>;
		readonly thresholds: StatutoryThresholdTable;
		readonly matched: DayRange;
		readonly judged: DayRange;
		/** Days the longest window reaches either side of a worked day. */
		readonly reach: number;
		readonly readFacts: (
			over: DayRange,
			employeeIds: readonly string[],
		) => Promise<SundayRestFacts>;
	},
): Promise<Map<string, readonly ReplacementJudgement[]>> {
	const { thresholds, judged, reach } = input;
	const judgements = new Map<string, readonly ReplacementJudgement[]>();
	let { facts, matched } = input;
	let daysOf = (employeeId: string) =>
		input.daysByEmployee.get(employeeId) ?? employeeDays(request, facts, employeeId);
	let open: readonly string[] = facts.employeeIds;
	// The first day each open employee's worked days can reach.
	let firstDays: ReadonlyMap<string, PlainDate> | null = null;
	for (;;) {
		const unsettled: string[] = [];
		for (const employeeId of open) {
			const judgedDays = judgeEmployeeReplacementDays({
				employeeId,
				facts,
				thresholds,
				days: daysOf(employeeId),
				covered: coveredDays(facts, employeeId),
				range: matched,
				reach,
				judged,
				timezone: request.timezone,
			});
			judgements.set(employeeId, judgedDays);
			if (judgedDays.some((judgement) => !judgement.settled)) unsettled.push(employeeId);
		}
		if (unsettled.length === 0) return judgements;
		firstDays ??= await firstReachedDays(db, request, unsettled, reach);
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
 * before `range` could still change it.
 */
function judgeEmployeeReplacementDays(input: {
	readonly employeeId: string;
	readonly facts: SundayRestFacts;
	readonly thresholds: StatutoryThresholdTable;
	readonly days: SundayRestDays;
	readonly covered: (day: PlainDate) => boolean;
	readonly range: DayRange;
	readonly reach: number;
	readonly judged: DayRange;
	readonly timezone: string;
}): ReplacementJudgement[] {
	const { range, judged } = input;
	const holidays = input.facts.publicHolidaysByEmployee.get(input.employeeId) ?? new Set<string>();
	const absences = input.facts.absenceDaysByEmployee.get(input.employeeId) ?? new Set<string>();
	const stints = input.facts.employeeTime.stintsOf(input.employeeId);
	const inRange = (day: PlainDate) =>
		comparePlainDates(day, range.start) >= 0 && comparePlainDates(day, range.endExclusive) < 0;

	// A Sunday holiday is a Sunday: only the Sunday rule applies to it.
	const workedDays = [
		...weekdaysOf(range, 7),
		...[...holidays].map(parsePlainDate).filter((day) => day.dayOfWeek !== 7 && inRange(day)),
	].filter((day) => input.covered(day) && input.days.statusOn(day) === "worked");
	const obligations: ReplacementObligation[] = [];
	const reported = new Set<ReplacementObligation>();
	for (const worked of workedDays) {
		const rule: ReplacementRule = worked.dayOfWeek === 7 ? "sunday" : "holiday";
		const windowDays = replacementWindowDaysOn(input.thresholds, rule, worked);
		if (windowDays === null || windowDays < 1) continue;
		const start = worked.subtract({ days: windowDays - 1 });
		const endExclusive = worked.add({ days: windowDays });
		// A window ending after the days read ends after every reported one: it takes no day of theirs.
		if (comparePlainDates(endExclusive, range.endExclusive) > 0) continue;
		const obligation = { worked, rule, windowDays };
		obligations.push(obligation);
		if (
			comparePlainDates(start, judged.endExclusive) < 0 &&
			comparePlainDates(endExclusive, judged.start) > 0
		) {
			reported.add(obligation);
		}
	}
	if (reported.size === 0) return [];

	const judgements = judgeReplacementDays({
		obligations,
		unreadBefore: { day: range.start, windowDays: input.reach + 1 },
		dayOn: (day) =>
			inRange(day)
				? {
						status: input.days.statusOn(day),
						publicHoliday: holidays.has(day.toString()),
						absent: absences.has(day.toString()),
						employed: employedOn(stints, day, input.timezone),
					}
				: null,
	});
	return judgements.filter((_, index) => reported.has(obligations[index] as ReplacementObligation));
}
