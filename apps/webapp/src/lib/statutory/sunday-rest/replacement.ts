/**
 * Replacement rest days (§ 11 Abs. 3 ArbZG, #2124), pure: which worked Sunday or Werktag holiday
 * got its own work-free replacement day.
 *
 * A **replacement day** is a Werktag (Monday–Saturday) that lies, together with the worked day,
 * inside one window of the applicable length (14 calendar days after a Sunday, 56 after a
 * holiday, the worked day included): at most 13 or 55 days before or after it, across year
 * boundaries. It must be free of work, no public holiday, no approved absence and inside the
 * employment. Each worked day needs its own: one free day never replaces two.
 *
 * Matching is a maximum matching of worked days to free days: worked days in order of their
 * window's end, each taking the earliest free day left in its window. Run first with unknown days
 * (no roster yet) as not free: a worked day matched then is **replaced**. A worked day matched only
 * when unknown days count as free is **provisional**, one matched neither way **missing**.
 *
 * A worked day competes with every worked day before it whose days it shares, and those with the
 * ones before them, however far back; one whose window ends later never takes a day from it. A
 * judgement over a part of the days is therefore **settled** only when nothing before that part can
 * change it. Taking days away from the matching only ever makes a worked day's match later or lost
 * (each step takes the earliest day left, so whoever had a day before finds it taken or takes a
 * later one). The truth lies between two matchings: one where the worked days not read take no day,
 * and one where they take every day they could reach. Where the two agree, it is the truth.
 */
import { comparePlainDates, type PlainDate } from "@/lib/datetime/temporal-core";
import type { SundayRestDayStatus } from "./days";

export type ReplacementRule = "sunday" | "holiday";

/** A worked day that needs its own replacement day. */
export interface ReplacementObligation {
	readonly worked: PlainDate;
	readonly rule: ReplacementRule;
	/** Calendar days of the window, the worked day included (14 for a Sunday, 56 for a holiday). */
	readonly windowDays: number;
}

/** What is known about a day that could replace a worked day. */
export interface ReplacementDayFacts {
	readonly status: SundayRestDayStatus;
	/** An assigned public holiday: never a Werktag for this purpose. */
	readonly publicHoliday: boolean;
	/** Any approved absence, full or partial. */
	readonly absent: boolean;
	/** Employed as an employee on the day. */
	readonly employed: boolean;
}

export type ReplacementOutcome = "replaced" | "provisional" | "missing";

export interface ReplacementJudgement extends ReplacementObligation {
	/** The days that can replace the worked day, `[start, endExclusive)`. */
	readonly window: { readonly start: string; readonly endExclusive: string };
	readonly outcome: ReplacementOutcome;
	/** The day that replaces the worked day; null unless replaced. */
	readonly replacement: PlainDate | null;
	/**
	 * Whether the outcome and the replacement day hold whatever was worked on days not read
	 * (`unreadBefore`). Always true when every worked day was given.
	 */
	readonly settled: boolean;
	/**
	 * The dates `[start, endExclusive)` the judgement knows: the window up to its first unknown day
	 * that could be a replacement day, or the whole window.
	 */
	readonly evidence: { readonly start: string; readonly endExclusive: string };
}

/** Whether a day may replace a worked day, given what counts as free. */
type Candidate = "free" | "unknown" | null;

function candidateOf(day: PlainDate, facts: ReplacementDayFacts | null): Candidate {
	if (!facts || day.dayOfWeek === 7) return null;
	if (facts.publicHoliday || facts.absent || !facts.employed) return null;
	if (facts.status === "free") return "free";
	return facts.status === "unknown" ? "unknown" : null;
}

/**
 * The replacement day of each obligation, in the order given. `dayOn` returns null for a day
 * nothing is known about (outside the days read): it never replaces anything. Each day is asked
 * about once; matching runs on day offsets, so a year of weekly Sundays stays cheap.
 *
 * `unreadBefore` says that worked days before `day` were not given and have windows of at most
 * `windowDays`, and that days before it are not known. An obligation whose window starts before it
 * may have been replaced there: it only competes, and its own judgement is never settled.
 */
export function judgeReplacementDays(input: {
	readonly obligations: readonly ReplacementObligation[];
	readonly dayOn: (day: PlainDate) => ReplacementDayFacts | null;
	readonly unreadBefore?: { readonly day: PlainDate; readonly windowDays: number } | null;
}): ReplacementJudgement[] {
	if (input.obligations.length === 0) return [];
	// Day offsets from the earliest window start.
	const first = input.obligations
		.map((obligation) => obligation.worked.subtract({ days: obligation.windowDays - 1 }))
		.reduce((earliest, start) => (comparePlainDates(start, earliest) < 0 ? start : earliest));
	const judged = input.obligations.map((obligation, index) => {
		const offset = first.until(obligation.worked, { largestUnit: "days" }).days;
		return {
			index,
			start: offset - (obligation.windowDays - 1),
			last: offset + (obligation.windowDays - 1),
		};
	});
	const span = Math.max(...judged.map((window) => window.last)) + 1;
	const candidates: Candidate[] = [];
	for (let offset = 0, day = first; offset < span; offset += 1, day = day.add({ days: 1 })) {
		candidates.push(candidateOf(day, input.dayOn(day)));
	}
	// By window end: the earliest free day left then never takes a day a later window needs more.
	const order = judged.toSorted(
		(a, b) => a.last - b.last || a.start - b.start || a.index - b.index,
	);

	// The first offset read, and the last one a worked day before it could take.
	const unread = input.unreadBefore;
	const readFrom = unread ? first.until(unread.day, { largestUnit: "days" }).days : null;
	const unreadReach = unread && readFrom !== null ? readFrom - 1 + (unread.windowDays - 1) : null;

	/** `unreadTakes`: whether what was not read takes every day it could, or none. */
	const match = (unknownIsFree: boolean, unreadTakes: boolean): (number | null)[] => {
		const taken = new Uint8Array(span);
		if (unreadTakes && unreadReach !== null) taken.fill(1, 0, Math.max(0, unreadReach + 1));
		const matched: (number | null)[] = judged.map(() => null);
		for (const { index, start, last } of order) {
			if (!unreadTakes && readFrom !== null && start < readFrom) continue;
			for (let offset = start; offset <= last; offset += 1) {
				const candidate = candidates[offset];
				if (!candidate || (candidate === "unknown" && !unknownIsFree) || taken[offset]) continue;
				taken[offset] = 1;
				matched[index] = offset;
				break;
			}
		}
		return matched;
	};

	/** The days matched from known days, and then also from unknown ones. */
	const matchBoth = (unreadTakes: boolean) => {
		const known = match(false, unreadTakes);
		// Adding unknown days as free never unmatches a worked day the known days matched.
		const hoped = known.every((offset) => offset !== null) ? known : match(true, unreadTakes);
		return { known, hoped };
	};
	const { known, hoped } = matchBoth(false);
	const pressed = unread ? matchBoth(true) : { known, hoped };
	const isSettled = (index: number, start: number) =>
		(readFrom === null || start >= readFrom) &&
		known[index] === pressed.known[index] &&
		(hoped[index] === null) === (pressed.hoped[index] === null);
	const dateAt = (offset: number) => first.add({ days: offset });
	return judged.map(({ index, start, last }) => {
		const obligation = input.obligations[index] as ReplacementObligation;
		let firstUnknown = last + 1;
		for (let offset = start; offset <= last; offset += 1) {
			if (candidates[offset] === "unknown") {
				firstUnknown = offset;
				break;
			}
		}
		const replacement = known[index] ?? null;
		return {
			...obligation,
			window: { start: dateAt(start).toString(), endExclusive: dateAt(last + 1).toString() },
			outcome:
				replacement !== null ? "replaced" : hoped[index] !== null ? "provisional" : "missing",
			replacement: replacement === null ? null : dateAt(replacement),
			settled: isSettled(index, start),
			evidence: {
				start: dateAt(start).toString(),
				endExclusive: dateAt(firstUnknown).toString(),
			},
		};
	});
}
