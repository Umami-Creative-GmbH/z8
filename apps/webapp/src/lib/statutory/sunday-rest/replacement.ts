/**
 * Replacement rest days (§ 11 Abs. 3 ArbZG, #2124), pure: which worked Sunday or Werktag holiday
 * got its own work-free replacement day.
 *
 * A **replacement day** is a Werktag (Monday–Saturday) that lies, together with the worked day,
 * inside one window of the applicable length (14 calendar days after a Sunday, 56 after a
 * holiday, the worked day included, or a holiday window a § 12 collective arrangement sets): at most
 * 13 or 55 days before or after it, across year boundaries. It must be free of work, no public holiday, no approved absence and inside the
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
 * and one where they take every day they could reach. Where the two agree, it is the truth. What a
 * provisional worked day rests on (`evidence`) also needs the worked days competing with it for
 * unknown days to be matched the same in both (`restsOnSettled`).
 */
import { comparePlainDates, type PlainDate } from "@/lib/datetime/temporal-core";
import type { SundayRestDayStatus } from "./days";

export type ReplacementRule = "sunday" | "holiday";

/** A worked day that needs its own replacement day. */
export interface ReplacementObligation {
	readonly worked: PlainDate;
	readonly rule: ReplacementRule;
	/**
	 * Calendar days of the window, the worked day included: 14 for a Sunday, 56 for a holiday or what
	 * its § 12 collective arrangement sets (#2125).
	 */
	readonly windowDays: number;
	/** The reference of the arrangement that sets the window; null or left out for the statute's. */
	readonly arrangement?: string | null;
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
	 * Whether the outcome, the replacement day and the evidence hold whatever was worked on days not
	 * read (`unreadBefore`). Always true when every worked day was given.
	 */
	readonly settled: boolean;
	/**
	 * The dates `[start, endExclusive)` the judgement knows. A replaced or missing worked day: its
	 * whole window, for no unknown day can change it. A provisional one: up to the first unknown day
	 * that can change whether it is replaced, from the start of its window. That day can lie before
	 * its window, where a worked day competing with it could move and leave it a day: `start` is then
	 * the start of that one's window (the earliest, also when its own window holds the day).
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
	// Matched to the same known day, or to none, and nothing before the days read to take.
	const hasMatch = ({ index, start }: OffsetWindow) =>
		(readFrom === null || start >= readFrom) && known[index] === pressed.known[index];
	const hasOutcome = (window: OffsetWindow) =>
		hasMatch(window) && (hoped[window.index] === null) === (pressed.hoped[window.index] === null);
	const isSettled = (window: OffsetWindow) => {
		if (!hasOutcome(window)) return false;
		const provisional = known[window.index] === null && hoped[window.index] !== null;
		if (!provisional || unreadReach === null) return true;
		return restsOnSettled({
			own: window,
			order,
			candidates,
			known,
			pressed: pressed.known,
			unreadReach,
			hasMatch,
		});
	};
	const rosters = missingRosters({
		order: order.filter(({ start }) => readFrom === null || start >= readFrom),
		candidates,
		known,
	});
	const dateAt = (offset: number) => first.add({ days: offset });
	return judged.map((window) => {
		const { index, start, last } = window;
		const obligation = input.obligations[index] as ReplacementObligation;
		const replacement = known[index] ?? null;
		const outcome: ReplacementOutcome =
			replacement !== null ? "replaced" : hoped[index] !== null ? "provisional" : "missing";
		const missingRoster = outcome === "provisional" ? rosters.get(index) : undefined;
		return {
			...obligation,
			window: { start: dateAt(start).toString(), endExclusive: dateAt(last + 1).toString() },
			outcome,
			replacement: replacement === null ? null : dateAt(replacement),
			settled: isSettled(window),
			evidence: {
				start: dateAt(missingRoster?.knownFrom ?? start).toString(),
				endExclusive: dateAt(missingRoster?.firstUnknown ?? last + 1).toString(),
			},
		};
	});
}

/** A window to match, as day offsets. */
interface OffsetWindow {
	readonly index: number;
	readonly start: number;
	readonly last: number;
}

/** The unknown days a provisional worked day rests on. */
interface MissingRoster {
	/** The first of them. */
	readonly firstUnknown: number;
	/** The start of the earliest window among those the worked day competes with that hold it. */
	readonly knownFrom: number;
}

/**
 * What every worked day matched only when unknown days count as free rests on, by index: the
 * unknown days that can change whether it is replaced, whatever the others turn out to be.
 *
 * Starting from the known matching, worked days in matching order are given an unknown day, moving
 * the ones holding a day of their window along where needed (augmenting paths), so known days stay
 * taken. Two days are then exchangeable when one can take the other's place in that matching, and
 * a worked day rests on the unknown days linked to its own place by such exchanges. An unknown day
 * a worked day before it takes whenever it is free is not linked: it changes nothing.
 */
function missingRosters(input: {
	/** In matching order. */
	readonly order: readonly OffsetWindow[];
	readonly candidates: readonly Candidate[];
	/** The known day each worked day is matched to, by index. */
	readonly known: readonly (number | null)[];
}): ReadonlyMap<number, MissingRoster> {
	const { order, candidates, known } = input;
	const holders = new Map<number, OffsetWindow>();
	for (const window of order) {
		const offset = known[window.index] ?? null;
		if (offset !== null) holders.set(offset, window);
	}

	/**
	 * The windows `from` can pass a day on to, `from` included, with the window and day each was
	 * reached through, and the days nobody holds that end such a passing.
	 */
	const walk = (from: OffsetWindow) => {
		const windows = [from];
		const through = new Map<OffsetWindow, { window: OffsetWindow; offset: number } | null>([
			[from, null],
		]);
		const open = new Map<number, OffsetWindow>();
		// Grows while it is walked: every holder of a day joins once.
		for (const window of windows) {
			for (let offset = window.start; offset <= window.last; offset += 1) {
				if (!candidates[offset]) continue;
				const holder = holders.get(offset);
				if (!holder) {
					if (!open.has(offset)) open.set(offset, window);
				} else if (!through.has(holder)) {
					through.set(holder, { window, offset });
					windows.push(holder);
				}
			}
		}
		return { windows, through, open };
	};

	const rosters = new Map<number, MissingRoster>();
	for (const own of order) {
		if ((known[own.index] ?? null) !== null) continue;
		const { through, open } = walk(own);
		const [end] = open;
		if (!end) continue;
		// Every window along the way takes the day the next one gives up.
		let [offset, window] = end;
		for (;;) {
			holders.set(offset, window);
			const step = through.get(window);
			if (!step) break;
			({ offset, window } = step);
		}

		// Exchanges of each unknown day held, and from `own`'s place on those linked to it.
		let exchanges = [...holders]
			.filter(([held]) => candidates[held] === "unknown")
			.map(([held, holder]) => ({ held, ...walk(holder) }));
		const unknown = new Set<number>();
		const windows = [own];
		for (;;) {
			const linked = exchanges.filter(
				(exchange) =>
					exchange.through.has(own) || [...exchange.open.keys()].some((day) => unknown.has(day)),
			);
			if (linked.length === 0) break;
			exchanges = exchanges.filter((exchange) => !linked.includes(exchange));
			for (const exchange of linked) {
				unknown.add(exchange.held);
				for (const day of exchange.open.keys()) unknown.add(day);
				windows.push(...exchange.windows);
			}
		}
		const firstUnknown = Math.min(...unknown);
		rosters.set(own.index, {
			firstUnknown,
			knownFrom: Math.min(
				...windows
					.filter(({ start, last }) => start <= firstUnknown && firstUnknown <= last)
					.map(({ start }) => start),
			),
		});
	}
	return rosters;
}

/**
 * Whether the unknown days `own`, a provisional worked day, rests on are the same whatever was
 * worked on days not read.
 *
 * A worked day with a known day to **spare** (one left over in its window, or held there by another
 * such worked day) can change nothing: no worked day without one can use the known day it holds (it
 * would have a day to spare itself), so it keeps that day however many unknown days are free. A day
 * counts as left over only when it is even where what was not read takes every day it could.
 *
 * So only the worked days without one that share a day with `own`, or with another of those, matter.
 * When each of them is matched the same either way and none shares a day with what was not read,
 * they, their days and their matching are those of the whole history, and so is the result.
 */
function restsOnSettled(input: {
	readonly own: OffsetWindow;
	/** In matching order; worked days after `own` never take a day from it. */
	readonly order: readonly OffsetWindow[];
	readonly candidates: readonly Candidate[];
	/** The known day each worked day is matched to, by index, where what was not read takes none. */
	readonly known: readonly (number | null)[];
	/** The same where it takes every day up to `unreadReach`. */
	readonly pressed: readonly (number | null)[];
	readonly unreadReach: number;
	/** Whether the worked day is matched to the same known day, or to none, in both. */
	readonly hasMatch: (window: OffsetWindow) => boolean;
}): boolean {
	const { own, candidates, known, pressed, unreadReach, hasMatch } = input;
	const competing = input.order.slice(0, input.order.indexOf(own) + 1);
	const pressedDays = new Set(competing.map(({ index }) => pressed[index]));

	// The worked days with a day to spare, from the known days left over however much is taken.
	const spared = new Set<OffsetWindow>();
	const spare: number[] = [];
	for (let offset = Math.max(0, unreadReach + 1); offset <= own.last; offset += 1) {
		if (candidates[offset] === "free" && !pressedDays.has(offset)) spare.push(offset);
	}
	// Grows while it is walked: the day of every worked day that could move to one joins.
	for (const offset of spare) {
		for (const window of competing) {
			if (spared.has(window) || offset < window.start || window.last < offset) continue;
			spared.add(window);
			const held = known[window.index] ?? null;
			if (held !== null && hasMatch(window)) spare.push(held);
		}
	}

	const component = new Set([own]);
	const seen = new Set<number>();
	// Grows while it is walked: every worked day sharing a day with one of them joins.
	for (const window of component) {
		if (!hasMatch(window)) return false;
		for (let offset = window.start; offset <= window.last; offset += 1) {
			if (!candidates[offset] || seen.has(offset)) continue;
			if (offset <= unreadReach) return false;
			seen.add(offset);
			for (const other of competing) {
				if (other.start <= offset && offset <= other.last && !spared.has(other)) {
					component.add(other);
				}
			}
		}
	}
	return true;
}
