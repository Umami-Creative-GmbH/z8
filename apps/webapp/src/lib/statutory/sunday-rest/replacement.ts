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
 * change it. Every further worked day that competes, and every day taken away, only ever makes a
 * worked day's match later or lost (each step takes the earliest day left, so the days taken with it
 * always include those taken without it). The truth lies between two matchings: one where no worked
 * day not read takes a day, and one where every day not read that could need a replacement was worked
 * and takes its day among those read. Where the two agree, it is the truth: on the replacement day
 * (`settled`), or only on whether there is one (`outcomeSettled`), which is all a finding needs. What
 * a provisional worked day rests on (`evidence`) also needs the worked days competing with it for
 * unknown days to be matched the same in both (`restsOnSettled`).
 */
import type { PlainDate } from "@/lib/datetime/temporal-core";
import { dateOf, epochDayOf, type SundayRestDayStatus } from "./days";
import { once } from "./once";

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
	 * Whether the outcome and the evidence do, so a finding about it holds: also where a worked day is
	 * replaced either way but not by the same day. Then `replacement` is not the final day.
	 */
	readonly outcomeSettled: boolean;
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
 * `unreadBefore` says that worked days before `day` were not given and that days before it are not
 * known. Its `obligations` are those of every day before it that could have been worked, each with
 * the window it has if it was; those that do not reach `day` change nothing. An obligation given
 * whose window starts before `day` may have been replaced there: its own judgement is never settled,
 * and its outcome only as replaced, where it finds a day among those read either way.
 */
export function judgeReplacementDays(input: {
	readonly obligations: readonly ReplacementObligation[];
	readonly dayOn: (day: PlainDate) => ReplacementDayFacts | null;
	readonly unreadBefore?: {
		readonly day: PlainDate;
		readonly obligations: readonly Pick<ReplacementObligation, "worked" | "windowDays">[];
	} | null;
}): ReplacementJudgement[] {
	if (input.obligations.length === 0) return [];
	// Day offsets from the earliest window start.
	const firstDay = Math.min(
		...input.obligations.map(({ worked, windowDays }) => epochDayOf(worked) - (windowDays - 1)),
	);
	const dateAt = (offset: number) => dateOf(firstDay + offset);
	const judged = input.obligations.map((obligation, index) => {
		const offset = epochDayOf(obligation.worked) - firstDay;
		return {
			index,
			start: offset - (obligation.windowDays - 1),
			last: offset + (obligation.windowDays - 1),
		};
	});
	const span = Math.max(...judged.map((window) => window.last)) + 1;
	const candidates: Candidate[] = [];
	for (let offset = 0; offset < span; offset += 1) {
		const day = dateAt(offset);
		candidates.push(candidateOf(day, input.dayOn(day)));
	}
	// The first offset read, and the windows of the days not read that reach it.
	const { unreadBefore } = input;
	const readFrom = unreadBefore ? epochDayOf(unreadBefore.day) - firstDay : 0;
	const unread = (unreadBefore?.obligations ?? []).flatMap(({ worked, windowDays }, position) => {
		const offset = epochDayOf(worked) - firstDay;
		const last = offset + (windowDays - 1);
		if (last < Math.max(readFrom, 0)) return [];
		return [{ index: judged.length + position, start: offset - (windowDays - 1), last }];
	});
	const startsRead = ({ start }: OffsetWindow) => start >= readFrom;
	// By window end: the earliest free day left then never takes a day a later window needs more.
	const byEnd = (a: OffsetWindow, b: OffsetWindow) =>
		a.last - b.last || a.start - b.start || a.index - b.index;
	// What competes where nothing not read takes a day, and where every day not read was worked.
	const least = judged.filter(startsRead).sort(byEnd);
	const most = [...judged, ...unread].sort(byEnd);

	const match = (order: readonly OffsetWindow[], unknownIsFree: boolean): (number | null)[] => {
		const taken = new Uint8Array(span);
		const matched: (number | null)[] = Array.from(
			{ length: judged.length + (unreadBefore?.obligations.length ?? 0) },
			() => null,
		);
		for (const { index, start, last } of order) {
			const end = Math.min(last, span - 1);
			for (let offset = Math.max(start, readFrom, 0); offset <= end; offset += 1) {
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
	const matchBoth = (order: readonly OffsetWindow[]) => {
		const known = match(order, false);
		// Adding unknown days as free never unmatches a worked day the known days matched.
		const hoped = order.every(({ index }) => known[index] !== null) ? known : match(order, true);
		return { known, hoped };
	};
	const { known, hoped } = matchBoth(least);
	const pressed = unreadBefore ? matchBoth(most) : { known, hoped };
	// Matched to the same known day, or to none, and nothing before the days read to take.
	const hasMatch = (window: OffsetWindow) =>
		startsRead(window) && known[window.index] === pressed.known[window.index];
	const settledOf = (window: OffsetWindow) => {
		const { index } = window;
		// Replaced where the most competes: replaced by that day, an earlier one or one not read.
		if (pressed.known[index] !== null) {
			return { settled: hasMatch(window), outcomeSettled: true };
		}
		const same = hasMatch(window) && (hoped[index] === null) === (pressed.hoped[index] === null);
		const settled =
			same &&
			(hoped[index] === null ||
				!unreadBefore ||
				restsOnSettled({
					own: window,
					order: most,
					candidates,
					known,
					pressed: pressed.known,
					startsRead,
					hasMatch,
				}));
		return { settled, outcomeSettled: settled };
	};
	const rosters = once(() => missingRosters({ order: least, candidates, known, hoped }));
	return judged.map((window) => {
		const { index, start, last } = window;
		const obligation = input.obligations[index] as ReplacementObligation;
		// A window that starts before the days read takes part only where the most competes.
		const replacement = (startsRead(window) ? known[index] : pressed.known[index]) ?? null;
		const outcome: ReplacementOutcome =
			replacement !== null ? "replaced" : hoped[index] !== null ? "provisional" : "missing";
		// Worked out when asked for: most are not reported, or judged again over more days.
		const settlement = once(() => settledOf(window));
		return {
			...obligation,
			get window() {
				return { start: dateAt(start).toString(), endExclusive: dateAt(last + 1).toString() };
			},
			outcome,
			get replacement() {
				return replacement === null ? null : dateAt(replacement);
			},
			get settled() {
				return settlement().settled;
			},
			get outcomeSettled() {
				return settlement().outcomeSettled;
			},
			get evidence() {
				const missingRoster = outcome === "provisional" ? rosters().get(index) : undefined;
				return {
					start: dateAt(missingRoster?.knownFrom ?? start).toString(),
					endExclusive: dateAt(missingRoster?.firstUnknown ?? last + 1).toString(),
				};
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
	/** The day it is matched to when unknown days count as free, by index. */
	readonly hoped: readonly (number | null)[];
}): ReadonlyMap<number, MissingRoster> {
	const { order, candidates, known, hoped } = input;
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
		if ((known[own.index] ?? null) !== null || (hoped[own.index] ?? null) === null) continue;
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
 * They come from `missingRosters`: from the worked days without a known day, each **passing on** to
 * the ones holding a known day of its window, and those to the ones holding a day of theirs, until
 * one has an unknown day. A worked day that cannot pass on to any unknown day is **closed**: it and
 * whatever it passes on to change nothing. Two worked days without a known day change nothing for
 * each other unless both can pass on to the same one, or to the same unknown day. So `own` rests on
 * the same days when all it can pass on to is the same whatever was worked before, and so is all that
 * another one can, wherever the two meet; closed ones aside.
 *
 * A known day is held by the same worked day either way when that one is matched to it in both
 * matchings, and by nobody when it is left over even where every day not read was worked. Any other
 * may be held by any worked day not matched the same in both, read or not, and through the days not
 * read one whose window starts before them may pass on to any other such one. Following all of them
 * finds at least what is passed on to; only where nothing else could be is it the same for certain.
 * A worked day may be without a known day when it is where the most competes. One with a known day to
 * **spare** (a day left over in its window, or one held by another such worked day) is never passed
 * on to: the one without a known day would have taken that day.
 */
function restsOnSettled(input: {
	readonly own: OffsetWindow;
	/** In matching order, those not read among them; worked days after `own` never take its day. */
	readonly order: readonly OffsetWindow[];
	readonly candidates: readonly Candidate[];
	/** The known day each worked day is matched to, by index, where what was not read takes none. */
	readonly known: readonly (number | null)[];
	/** The same where every day not read was worked. */
	readonly pressed: readonly (number | null)[];
	/** Whether the window starts on a day read. */
	readonly startsRead: (window: OffsetWindow) => boolean;
	/** Whether the worked day is matched to the same known day, or to none, in both. */
	readonly hasMatch: (window: OffsetWindow) => boolean;
}): boolean {
	const { own, candidates, known, pressed, startsRead, hasMatch } = input;
	const competing = input.order.slice(0, input.order.indexOf(own) + 1);
	const pressedDays = new Set(competing.map(({ index }) => pressed[index]));
	const heldBy = (window: OffsetWindow) =>
		hasMatch(window) ? (known[window.index] ?? null) : null;

	const spared = new Set<OffsetWindow>();
	const spare: number[] = [];
	for (let offset = 0; offset <= own.last; offset += 1) {
		if (candidates[offset] === "free" && !pressedDays.has(offset)) spare.push(offset);
	}
	// Grows while it is walked: the day of every worked day that could move to one joins.
	for (const offset of spare) {
		for (const window of competing) {
			if (spared.has(window) || offset < window.start || window.last < offset) continue;
			spared.add(window);
			const held = heldBy(window);
			if (held !== null) spare.push(held);
		}
	}

	const others = competing.filter((window) => !spared.has(window));
	const uncertain = others.filter((window) => !hasMatch(window));
	const beforeRead = uncertain.filter((window) => !startsRead(window));
	/** Whoever may hold each known day that somebody may hold. */
	const holders = new Map<number, readonly OffsetWindow[]>();
	for (const window of others) {
		const held = heldBy(window);
		if (held !== null) holders.set(held, [window]);
	}
	for (let offset = 0; offset <= own.last; offset += 1) {
		if (candidates[offset] !== "free" || holders.has(offset) || !pressedDays.has(offset)) continue;
		holders.set(
			offset,
			uncertain.filter(({ start, last }) => start <= offset && offset <= last),
		);
	}
	const passesOnTo = (window: OffsetWindow): OffsetWindow[] => {
		const to = startsRead(window) ? [] : [...beforeRead];
		for (let offset = Math.max(0, window.start); offset <= window.last; offset += 1) {
			if (candidates[offset] === "free") to.push(...(holders.get(offset) ?? []));
		}
		return to;
	};
	const unknownDaysOf = ({ start, last }: OffsetWindow) => {
		const days: number[] = [];
		for (let offset = Math.max(0, start); offset <= last; offset += 1) {
			if (candidates[offset] === "unknown") days.push(offset);
		}
		return days;
	};

	// Those that are not closed, from the ones with an unknown day back.
	const passedOnFrom = new Map<OffsetWindow, OffsetWindow[]>();
	for (const window of others) {
		for (const to of new Set(passesOnTo(window))) {
			const from = passedOnFrom.get(to);
			if (from) from.push(window);
			else passedOnFrom.set(to, [window]);
		}
	}
	const open = new Set(others.filter((window) => unknownDaysOf(window).length > 0));
	// Grows while it is walked: whoever passes on to one of them joins.
	for (const window of open) {
		for (const from of passedOnFrom.get(window) ?? []) open.add(from);
	}

	/** What `from` passes on to at most, closed ones aside, and whether that is so for certain. */
	const reachOf = (from: OffsetWindow) => {
		const windows = new Set([from]);
		const met = new Set<OffsetWindow | number>();
		// Grows while it is walked: whoever may hold one of the days joins.
		for (const window of windows) {
			met.add(window);
			for (const day of unknownDaysOf(window)) met.add(day);
			for (const to of passesOnTo(window)) if (open.has(to)) windows.add(to);
		}
		return { met, certain: [...windows].every(hasMatch) };
	};

	const { met, certain } = reachOf(own);
	if (!certain) return false;
	let apart = others
		.filter(
			(window) => window !== own && open.has(window) && (pressed[window.index] ?? null) === null,
		)
		.map(reachOf);
	for (;;) {
		const meeting = apart.filter((other) => [...other.met].some((each) => met.has(each)));
		if (meeting.length === 0) return true;
		if (meeting.some((other) => !other.certain)) return false;
		for (const other of meeting) for (const each of other.met) met.add(each);
		apart = apart.filter((other) => !meeting.includes(other));
	}
}
