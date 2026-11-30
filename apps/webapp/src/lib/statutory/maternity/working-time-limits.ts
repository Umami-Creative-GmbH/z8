/**
 * Maternity working-time limits (§ 4 MuSchG, #2117, #2118, spec #2058): 8.5 hours on a local day, 90 hours
 * in any 14 consecutive days (under 18: 8 and 80) and 11 hours of uninterrupted rest, on the days of
 * a limits period. Pure: judges one employee's planned and recorded work.
 *
 * Days are local days of the organization's calendar zone, like the shifts they judge. Work across
 * midnight is split into its days, time is real elapsed time (a DST change counts the hours really
 * worked), compared with the limits exactly (only the reported minutes are rounded, to the breach's
 * side of the limit), and work at the same time counts once. Where a break lies is not known, neither in
 * a planned shift nor in recorded work, so it is taken in the middle of the work. Planned shifts carry
 * wall times only: the minimum break of § 4 ArbZG (a minor's: § 11 JArbSchG) is assumed to be taken.
 *
 * What a period covers (CONTEXT.md): the daily limit judges its days. The 14-day limit judges the 14
 * days up to and including each of its days, so work before the period counts and work after it does
 * not. Rest is owed when the work before or after it lies on one of its days.
 *
 * The calendar month's average (#2118) is judged from the contractual weekly hours in force on each
 * day: the month's work up to its last protected day worked against a seventh of the weekly hours for
 * each employed day of the month. It only warns: one finding for the month, which blocks nothing.
 *
 * Every rule is a function in `rules`, with its operative limit in `work-restriction.ts`; night work
 * (§ 5, #2119), judged shift by shift, is in `night-work.ts`. Apart from the month's, a breach is one finding on each
 * piece of work of the day, critical and not acknowledgeable; only planned work blocks publication. An
 * authorization for overtime covers a breach of hours (`authorization.ts`, #2121), never of the rest.
 */
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	type Instant,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { isMinorOn } from "../youth/age";
import type { YouthWorkInterval } from "../youth/jarbschg-rules";
import { authorizationOn, type MaternityAuthorization } from "./authorization";

export const MATERNITY_DAILY_HOURS_KIND = "muschg_daily_hours";
export const MATERNITY_14_DAY_HOURS_KIND = "muschg_14_day_hours";
export const MATERNITY_REST_KIND = "muschg_rest";
export const MATERNITY_MONTHLY_AVERAGE_KIND = "muschg_monthly_average";
export const maternityWorkingTimeKinds = [
	MATERNITY_DAILY_HOURS_KIND,
	MATERNITY_14_DAY_HOURS_KIND,
	MATERNITY_REST_KIND,
	MATERNITY_MONTHLY_AVERAGE_KIND,
] as const;
export type MaternityWorkingTimeKind = (typeof maternityWorkingTimeKinds)[number];

export const MATERNITY_MONTHLY_AVERAGE_REFERENCE = "§ 4 Abs. 1 Satz 4 MuSchG";

/** Days in the window of the 14-day limit. */
export const MATERNITY_WINDOW_DAYS = 14;

/** An active limits period; first and last day, `YYYY-MM-DD`, both inclusive. */
export interface LimitsPeriod {
	readonly id: string;
	readonly startsOn: string;
	readonly endsOn: string;
}

/** The `maternity_protection` baselines in force on a day. */
export interface MaternityLimits {
	readonly maxDailyMinutes: number;
	readonly maxDailyMinorMinutes: number;
	readonly max14DayMinutes: number;
	readonly max14DayMinorMinutes: number;
	readonly minRestMinutes: number;
}

/** The minimum breaks of § 4 ArbZG, as baselines. */
export interface PlannedBreaks {
	/** Due after more than six hours of work. */
	readonly after360Minutes: number;
	/** Due after more than nine hours of work. */
	readonly after540Minutes: number;
}

/** The work in `grossMinutes` of a planned shift: the most that fits with its minimum break. */
export function plannedWorkMinutes(grossMinutes: number, breaks: PlannedBreaks | null): number {
	if (!breaks || grossMinutes <= 360) return grossMinutes;
	const afterFirst = Math.max(360, grossMinutes - breaks.after360Minutes);
	return afterFirst <= 540 ? afterFirst : Math.max(540, grossMinutes - breaks.after540Minutes);
}

/**
 * The contractual weekly minutes on a local day, by the effective terms; null when they have none,
 * undefined on a day she is not employed (or whose terms were not read).
 */
export type WeeklyMinutesOn = (day: string) => number | null | undefined;

interface Span {
	readonly start: number;
	readonly end: number;
}

interface LocatedWork extends YouthWorkInterval {
	/** Local day the work starts on. */
	readonly startDay: string;
	/** Local days the work touches, with the working time on each (epoch milliseconds). */
	readonly days: ReadonlyMap<string, readonly Span[]>;
}

interface Breach {
	readonly kind: MaternityWorkingTimeKind;
	/** The local day judged; the first one of a month. */
	readonly day: string;
	/** The calendar month judged as one, `YYYY-MM`: a warning on the month, not on its work. */
	readonly month?: string;
	/** The work that carries the finding; for a month, the work counted. */
	readonly work: readonly LocatedWork[];
	/** The time in which work breaks the limit; left out for a month, which blocks nothing. */
	readonly during?: { readonly start: Instant; readonly end: Instant };
	/**
	 * The work that breaks the limit, all of it: what an overtime authorization must cover on each protected
	 * day. Left out: none covers the breach.
	 */
	readonly overtime?: readonly LocatedWork[];
	/** Days whose work the breach depends on, or would if there were any. */
	readonly involves: ReadonlySet<string>;
	/** Exact, in milliseconds. */
	readonly actual: number;
	/** In minutes. */
	readonly limit: number;
	/** What the verdict was reached on, for the fingerprint. */
	readonly evidence: readonly (string | number)[];
}

/** What the rules judge. */
interface Facts {
	/** In start order. */
	readonly work: readonly LocatedWork[];
	readonly byDay: ReadonlyMap<string, readonly LocatedWork[]>;
	/** Working time of a local day, in milliseconds. */
	readonly timeOn: (day: string) => number;
	/** The instants of a local day. */
	readonly instantsOf: (day: string) => { readonly start: Instant; readonly end: Instant };
	readonly isLimited: (day: string) => boolean;
	readonly isMinor: (day: string) => boolean;
	readonly limitsOn: (day: string) => MaternityLimits | null;
	readonly weeklyMinutesOn: WeeklyMinutesOn;
}

const MILLISECONDS_PER_MINUTE = 60_000;
const MINUTES_PER_DAY = 24 * 60;

const addDays = (day: string, days: number) => parsePlainDate(day).add({ days }).toString();

/**
 * The working time of an interval: all of it, less its break in the middle. A work record stores its
 * elapsed time in whole minutes: what that drops (less than a minute) is work, not a break.
 */
function workingSpans(interval: YouthWorkInterval): Span[] {
	const start = interval.start.epochMilliseconds;
	const end = interval.end.epochMilliseconds;
	const working = Math.max(0, Math.round(interval.workMinutes * MILLISECONDS_PER_MINUTE));
	const unworked = end - start - working;
	if (unworked <= 0 || (interval.recorded && unworked < MILLISECONDS_PER_MINUTE)) {
		return [{ start, end }];
	}
	const half = working / 2;
	return [
		{ start, end: start + half },
		{ start: end - half, end },
	];
}

function daysBetween(first: PlainDate, last: PlainDate): string[] {
	const days: string[] = [];
	for (let day = first; last.since(day).sign >= 0; day = day.add({ days: 1 })) {
		days.push(day.toString());
	}
	return days;
}

/** Milliseconds covered by `spans`, time covered twice counted once. */
function covered(spans: readonly Span[]): number {
	let total = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const span of spans.toSorted((a, b) => a.start - b.start)) {
		const start = Math.max(span.start, reach);
		if (span.end > start) total += span.end - start;
		reach = Math.max(reach, span.end);
	}
	return total;
}

function locate(interval: YouthWorkInterval, timezone: string): LocatedWork {
	const spans = workingSpans(interval);
	const first = plainDateAt(interval.start, timezone);
	const last = plainDateAt(interval.end.subtract({ nanoseconds: 1 }), timezone);
	const days = new Map<string, Span[]>();
	for (const day of daysBetween(first, last)) {
		const range = localDayRange(day, timezone);
		const from = range.start.epochMilliseconds;
		const until = range.endExclusive.epochMilliseconds;
		days.set(
			day,
			spans
				.map((span) => ({ start: Math.max(span.start, from), end: Math.min(span.end, until) }))
				.filter((span) => span.end > span.start),
		);
	}
	return { ...interval, startDay: first.toString(), days };
}

/** The work in start order, located in its local days. */
const locateAll = (intervals: readonly YouthWorkInterval[], timezone: string) =>
	intervals
		.filter((interval) => compareInstants(interval.end, interval.start) > 0)
		.toSorted((a, b) => compareInstants(a.start, b.start) || compareInstants(a.end, b.end))
		.map((interval) => locate(interval, timezone));

const touchedDays = (work: readonly LocatedWork[]) =>
	new Set(work.flatMap((piece) => [...piece.days.keys()]));

const evidenceOf = (work: readonly LocatedWork[]) =>
	work.flatMap((piece) => [
		piece.ref,
		piece.start.toString(),
		piece.end.toString(),
		piece.workMinutes,
	]);

/** § 4 Abs. 1 Satz 1: the hours of a local day. */
function dailyHours(facts: Facts): Breach[] {
	return [...facts.byDay].flatMap(([day, work]) => {
		const limits = facts.isLimited(day) ? facts.limitsOn(day) : null;
		if (!limits) return [];
		const limit = facts.isMinor(day) ? limits.maxDailyMinorMinutes : limits.maxDailyMinutes;
		const actual = facts.timeOn(day);
		if (actual <= limit * MILLISECONDS_PER_MINUTE) return [];
		return [
			{
				kind: MATERNITY_DAILY_HOURS_KIND,
				day,
				work,
				during: facts.instantsOf(day),
				overtime: work,
				involves: touchedDays(work),
				actual,
				limit,
				evidence: evidenceOf(work),
			},
		];
	});
}

/**
 * § 4 Abs. 1 Satz 1: the hours of the 14 days up to and including a limited day. A window that ends
 * on a day without work holds no more than the one ending on the last day worked in it, so every
 * window over the limit is found on a day worked.
 */
function fourteenDayHours(facts: Facts): Breach[] {
	return [...facts.byDay].flatMap(([day, work]) => {
		const limits = facts.isLimited(day) ? facts.limitsOn(day) : null;
		if (!limits) return [];
		const limit = facts.isMinor(day) ? limits.max14DayMinorMinutes : limits.max14DayMinutes;
		const first = addDays(day, 1 - MATERNITY_WINDOW_DAYS);
		const days = daysBetween(parsePlainDate(first), parsePlainDate(day));
		const actual = days.reduce((total, other) => total + facts.timeOn(other), 0);
		if (actual <= limit * MILLISECONDS_PER_MINUTE) return [];
		const inWindow = facts.work.filter((piece) => days.some((other) => piece.days.has(other)));
		return [
			{
				kind: MATERNITY_14_DAY_HOURS_KIND,
				day,
				work,
				during: facts.instantsOf(day),
				overtime: inWindow,
				involves: touchedDays(inWindow),
				actual,
				limit,
				evidence: evidenceOf(inWindow),
			},
		];
	});
}

interface WorkingDay {
	/** In start order. */
	readonly work: LocatedWork[];
	/** The rest before it, when it is cut short. */
	readonly cutRest: {
		readonly before: LocatedWork;
		/** The working day before it, in start order: what makes the gap a cut rest. */
		readonly preceding: readonly LocatedWork[];
		/** In milliseconds. */
		readonly rest: number;
		readonly limits: MaternityLimits;
	} | null;
}

/**
 * The working days of work in start order. A gap shorter than the rest is a break while both sides
 * belong to one working day: work without a gap (planned, running or recorded, across midnight too),
 * pieces of one shift, or work starting on the local day the working day started on and ending within
 * 24 hours less the rest (13 hours) of its first start, which leaves room for the rest within 24
 * hours. Any other shorter gap is a rest cut short.
 */
function workingDaysOf(
	work: readonly LocatedWork[],
	limitsOn: Facts["limitsOn"],
): readonly WorkingDay[] {
	const days: WorkingDay[] = [];
	/** The work so far that ends last. */
	let reach: LocatedWork | undefined;
	for (const piece of work) {
		const limits = limitsOn(piece.startDay);
		const before = reach;
		if (!before || compareInstants(piece.end, before.end) > 0) reach = piece;
		const rest = before ? timeBetween(before.end, piece.start) : Number.POSITIVE_INFINITY;
		const current = days.at(-1);
		if (!before || !current || !limits || rest >= limits.minRestMinutes * MILLISECONDS_PER_MINUTE) {
			days.push({ work: [piece], cutRest: null });
		} else if (rest <= 0 || continuesWorkingDay(current.work, piece, limits)) {
			current.work.push(piece);
		} else {
			days.push({ work: [piece], cutRest: { before, preceding: current.work, rest, limits } });
		}
	}
	return days;
}

const timeBetween = (from: Instant, to: Instant) => to.epochMilliseconds - from.epochMilliseconds;

/** The shift a piece of work belongs to, else the work itself. */
export const shiftRefOf = (piece: YouthWorkInterval) => piece.plannedShift?.ref ?? piece.ref;

/**
 * The part of a piece of work that is still planned, and so what a publication can let go live: all of
 * a shift, the time still ahead of one she is clocked in on, nothing of other work.
 */
export function stillScheduledOf(
	piece: YouthWorkInterval,
): { readonly start: Instant; readonly end: Instant } | null {
	if (piece.recorded) return null;
	return piece.inProgress ? (piece.stillScheduled ?? null) : piece;
}

/** The time of a piece of work, and that of its whole shift while some of it is still planned. */
export function scheduledSpansOf(
	piece: YouthWorkInterval,
): readonly { readonly start: Instant; readonly end: Instant }[] {
	return piece.plannedShift && stillScheduledOf(piece) ? [piece, piece.plannedShift] : [piece];
}

function isScheduledDuring(piece: YouthWorkInterval, during: Breach["during"]): boolean {
	const ahead = stillScheduledOf(piece);
	return (
		!!ahead &&
		!!during &&
		compareInstants(ahead.start, during.end) < 0 &&
		compareInstants(during.start, ahead.end) < 0
	);
}

/** Whether `piece`, after a gap shorter than the rest, belongs to the working day so far. */
function continuesWorkingDay(
	workingDay: readonly LocatedWork[],
	piece: LocatedWork,
	limits: MaternityLimits,
): boolean {
	if (workingDay.some((other) => shiftRefOf(other) === shiftRefOf(piece))) return true;
	const first = workingDay[0];
	return (
		first.startDay === piece.startDay &&
		timeBetween(first.start, piece.end) <=
			(MINUTES_PER_DAY - limits.minRestMinutes) * MILLISECONDS_PER_MINUTE
	);
}

/** The work, in start order, of the working days that hold any of `refs`, each with its local start day. */
export function workOfWorkingDays(input: {
	readonly refs: ReadonlySet<string>;
	readonly intervals: readonly YouthWorkInterval[];
	readonly timezone: string;
	readonly limitsOn: (day: PlainDate) => MaternityLimits | null;
}): readonly (YouthWorkInterval & { readonly startDay: string })[] {
	return workingDaysOf(locateAll(input.intervals, input.timezone), (day) =>
		input.limitsOn(parsePlainDate(day)),
	).flatMap(({ work }) => (work.some((piece) => input.refs.has(piece.ref)) ? work : []));
}

/**
 * § 4 Abs. 2: uninterrupted rest after the end of the day's work. A breach is on the work that cuts it.
 * It is owed by the days of the work next to it, but depends on the whole working day before it. Work
 * of the day before that may go on into it and move its start: it is involved even when there is none,
 * so a judgement with such work and one without it judge the same rests.
 */
function uninterruptedRest(facts: Facts): Breach[] {
	return workingDaysOf(facts.work, facts.limitsOn).flatMap(
		({ work: [piece, ...others], cutRest }) => {
			if (!cutRest) return [];
			const { before, preceding, rest, limits } = cutRest;
			if (![...touchedDays([before, piece])].some(facts.isLimited)) return [];
			const during = { start: before.end, end: before.end.add({ minutes: limits.minRestMinutes }) };
			// Already worked into the rest, its shift is still planned in it: that is found on the shift too.
			const restOfShift = others.filter(
				(other) => shiftRefOf(other) === shiftRefOf(piece) && isScheduledDuring(other, during),
			);
			return [
				{
					kind: MATERNITY_REST_KIND,
					day: piece.startDay,
					work: [piece, ...restOfShift],
					during,
					involves: new Set([
						addDays(preceding[0].startDay, -1),
						...touchedDays([...preceding, before, piece]),
					]),
					actual: rest,
					limit: limits.minRestMinutes,
					evidence: [
						...preceding.flatMap((other) => [
							other.ref,
							other.start.toString(),
							other.end.toString(),
						]),
						before.ref,
						before.end.toString(),
						piece.start.toString(),
					],
				},
			];
		},
	);
}

const DAYS_PER_WEEK = 7;

/** The first day of a calendar month (`YYYY-MM`) and of the one after it. */
function monthBounds(month: string): { readonly first: PlainDate; readonly next: PlainDate } {
	const first = parsePlainDate(`${month}-01`);
	return { first, next: first.add({ months: 1 }) };
}

/**
 * The contractual weekly minutes summed over the employed days of a calendar month (`YYYY-MM`): its
 * allowance in minutes, times seven. Null when an employed day has none, or no day is employed.
 */
function contractualMinutesOfMonth(month: string, weeklyMinutesOn: WeeklyMinutesOn): number | null {
	const { first, next } = monthBounds(month);
	const employed = daysBetween(first, next.subtract({ days: 1 }))
		.map((day) => weeklyMinutesOn(day))
		.filter((minutes) => minutes !== undefined);
	if (employed.length === 0) return null;
	return employed.reduce<number | null>(
		(total, minutes) => (total === null || minutes === null ? null : total + minutes),
		0,
	);
}

/**
 * § 4 Abs. 1 Satz 4: the contractual weekly hours on the average of the calendar month. The month's
 * work up to the last limited day worked counts, so as in the 14 days work before the period does
 * and work after it does not; it is held against the whole month's contractual hours.
 */
function monthlyAverage(facts: Facts): Breach[] {
	// Work on a day outside her employment is none of it, as the day gives no contractual hours.
	const worked = [...facts.byDay.keys()].filter((day) => facts.weeklyMinutesOn(day) !== undefined);
	const lastLimited = new Map<string, string>();
	for (const day of worked.filter(facts.isLimited).sort()) lastLimited.set(day.slice(0, 7), day);
	return [...lastLimited].flatMap(([month, last]) => {
		const contractual = contractualMinutesOfMonth(month, facts.weeklyMinutesOn);
		if (contractual === null) return [];
		const days = worked.filter((day) => day.startsWith(month) && day <= last);
		const actual = days.reduce((total, day) => total + facts.timeOn(day), 0);
		if (actual * DAYS_PER_WEEK <= contractual * MILLISECONDS_PER_MINUTE) return [];
		const work = facts.work.filter((piece) => days.some((day) => piece.days.has(day)));
		return [
			{
				kind: MATERNITY_MONTHLY_AVERAGE_KIND,
				day: `${month}-01`,
				month,
				work,
				overtime: work,
				involves: touchedDays(work),
				actual,
				limit: Math.floor(contractual / DAYS_PER_WEEK),
				evidence: [contractual, ...evidenceOf(work)],
			},
		];
	});
}

const rules: readonly ((facts: Facts) => Breach[])[] = [
	dailyHours,
	fourteenDayHours,
	uninterruptedRest,
	monthlyAverage,
];

const LEGAL_REFERENCE: Record<MaternityWorkingTimeKind, string> = {
	muschg_daily_hours: "§ 4 Abs. 1 MuSchG",
	muschg_14_day_hours: "§ 4 Abs. 1 MuSchG",
	muschg_rest: "§ 4 Abs. 2 MuSchG",
	muschg_monthly_average: MATERNITY_MONTHLY_AVERAGE_REFERENCE,
};

/** The minutes a breach reports, never rounded back to the limit: hours up, a shortened rest down. */
const reportedMinutes = ({ kind, actual }: Breach) =>
	(kind === MATERNITY_REST_KIND ? Math.floor : Math.ceil)(actual / MILLISECONDS_PER_MINUTE);

export function workingTimeFindingsOf(input: {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly timezone: string;
	/** Null when unknown: judged as an adult. */
	readonly birthday: PlainDate | null;
	readonly periods: readonly LimitsPeriod[];
	readonly intervals: readonly YouthWorkInterval[];
	readonly limitsOn: (day: PlainDate) => MaternityLimits | null;
	/** Left out: no month is judged. */
	readonly weeklyMinutesOn?: WeeklyMinutesOn;
	/** The active authorizations (#2121); left out: none. */
	readonly authorizations?: readonly MaternityAuthorization[];
	/** Organization-local days judged, `[start, endExclusive)`: report what work on them helps cause. */
	readonly judged: { readonly start: string; readonly endExclusive: string };
}): StatutoryFinding<MaternityWorkingTimeKind>[] {
	if (input.periods.length === 0) return [];
	const work = locateAll(input.intervals, input.timezone);
	const byDay = new Map<string, LocatedWork[]>();
	for (const piece of work) {
		for (const [day, spans] of piece.days) {
			if (spans.length === 0) continue;
			const pieces = byDay.get(day);
			if (pieces) pieces.push(piece);
			else byDay.set(day, [piece]);
		}
	}
	const time = new Map(
		[...byDay].map(([day, pieces]) => [
			day,
			covered(pieces.flatMap((piece) => piece.days.get(day) ?? [])),
		]),
	);
	const facts: Facts = {
		work,
		byDay,
		timeOn: (day) => time.get(day) ?? 0,
		instantsOf: (day) => {
			const { start, endExclusive } = localDayRange(day, input.timezone);
			return { start, end: endExclusive };
		},
		isLimited: (day) =>
			input.periods.some((period) => period.startsOn <= day && day <= period.endsOn),
		isMinor: (day) => isMinorOn(input.birthday, parsePlainDate(day)),
		limitsOn: (day) => input.limitsOn(parsePlainDate(day)),
		weeklyMinutesOn: input.weeklyMinutesOn ?? (() => undefined),
	};
	const piecesOfShift = Map.groupBy(work, shiftRefOf);
	// The days of a breach's work, with the whole of each shift it belongs to, as for night work.
	const shiftDaysOf = (breach: Breach) =>
		new Set(
			[...new Set((breach.overtime ?? []).map(shiftRefOf))]
				.flatMap((ref) => piecesOfShift.get(ref) ?? [])
				.flatMap(scheduledSpansOf)
				.flatMap(({ start, end }) =>
					daysBetween(
						plainDateAt(start, input.timezone),
						plainDateAt(end.subtract({ nanoseconds: 1 }), input.timezone),
					),
				),
		);
	const isJudged = (day: string) => day >= input.judged.start && day < input.judged.endExclusive;

	return rules
		.flatMap((rule) => rule(facts))
		.map((breach) => ({ ...breach, coverageDays: shiftDaysOf(breach) }))
		.filter((breach) => [...breach.involves, ...breach.coverageDays].some(isJudged))
		.flatMap((breach) => {
			const periodEnd = breach.month
				? monthBounds(breach.month).next.toString()
				: addDays(breach.day, 1);
			const recordIds = input.periods
				.filter((period) => period.startsOn < periodEnd && breach.day <= period.endsOn)
				.map((period) => period.id);
			const authorization = authorizationOn(
				input.authorizations ?? [],
				"overtime",
				[...breach.coverageDays].filter(facts.isLimited),
			);
			return subjectsOf(breach).map(
				({ subjectKey, blocksPublication }): StatutoryFinding<MaternityWorkingTimeKind> => ({
					// A shift through two days may break a limit on each.
					id: `${statutoryFindingId(breach.kind, input.employeeId, subjectKey)}:${breach.day}`,
					organizationId: input.organizationId,
					employeeId: input.employeeId,
					domain: "maternity_protection",
					kind: breach.kind,
					severity: breach.month ? "warning" : "critical",
					subjectKey,
					// The day or calendar month judged, never the period's dates.
					periodStart: breach.day,
					periodEnd,
					legalReference: LEGAL_REFERENCE[breach.kind],
					summary: {
						tier: "exceeded",
						used: { unit: "minutes", value: reportedMinutes(breach) },
						limit: { unit: "minutes", value: breach.limit },
						...(breach.kind === MATERNITY_REST_KIND ? { limitDirection: "floor" as const } : {}),
					},
					adminDetail: { facts: { protectionRecordIds: recordIds.sort().join(",") } },
					inputFingerprint: statutoryInputFingerprint({
						kind: breach.kind,
						subjectKey,
						day: breach.day,
						actual: reportedMinutes(breach),
						limit: breach.limit,
						evidence: [...breach.evidence],
					}),
					// Nothing acknowledges it; an overtime authorization covers the breach whole (#2121).
					acknowledgementKind: null,
					...(authorization ? { acknowledgement: authorization } : {}),
					blocksPublication,
				}),
			);
		});
}

/**
 * What a breach is found on: each piece of its work, or its month, which blocks nothing. A shift she is
 * clocked in on carries it itself while its time ahead breaks the limit: the publication is about it.
 */
function subjectsOf(
	breach: Breach,
): readonly { readonly subjectKey: string; readonly blocksPublication: boolean }[] {
	if (breach.month) return [{ subjectKey: breach.month, blocksPublication: false }];
	return breach.work.map((piece) => {
		// Recorded or running work cannot be unpublished; only planned work blocks publication.
		const blocksPublication = isScheduledDuring(piece, breach.during);
		return {
			subjectKey: blocksPublication ? shiftRefOf(piece) : piece.ref,
			blocksPublication,
		};
	});
}

/**
 * What a working-time breach is about, for the publish block's guards: its rule and the day judged,
 * whichever piece of the day's work carries it. Null for any other finding.
 */
export function maternityBreachScopeOf(
	finding: Pick<StatutoryFinding, "kind" | "employeeId" | "periodStart">,
): string | null {
	return (maternityWorkingTimeKinds as readonly string[]).includes(finding.kind)
		? JSON.stringify([finding.kind, finding.employeeId, "day", finding.periodStart])
		: null;
}
