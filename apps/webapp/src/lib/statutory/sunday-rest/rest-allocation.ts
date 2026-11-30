/**
 * Which worked days a replacement day with adjacent rest (§ 11 Abs. 4 ArbZG, #2126) is left for, over
 * day offsets, pure: an allocation gives every worked day that can be replaced a day of its own first
 * (the same worked days as `judgeReplacementDays`), then as many of them as possible one with rest, then
 * the ones whose window ends first. So which worked day goes without is the same for the same days.
 *
 * Taking a day with rest is a matter of two matchings at once: those with one need a day with rest each,
 * those without one need a day without rest each. A worked day **may go without** rest when another one
 * could need its day with rest, and is **bound** when, going without, it or another one could have no day
 * without rest left either. One that is not bound can always go without, so nothing about the days
 * without rest ever decides between the others. Three things follow, and they hold whatever was worked
 * before or after the days read and whatever the days without a roster turn out to be, as both are
 * judged with every worked day that may exist and the days known to be there alone:
 *
 * - A worked day that never goes without has rest, one without any day with rest has none, and one
 *   without any day without rest has one.
 * - An unbound worked day has no rest that the days with rest alone (the **simple** matching, by window
 *   end) do not give it, and loses it only to a bound one after it.
 * - Beyond a day that only unbound worked days could take, a bound one costs no one before it their rest:
 *   one of those goes without instead.
 *
 * Everything else depends on the worked days a worked day shares days with, and those with theirs. Where
 * all of them are read, every way their undecided days can turn out is tried.
 */

import { once } from "./once";

/** What a day may turn out to be, as a set: not a replacement day, one without rest, one with rest. */
export const NO_REPLACEMENT = 1;
export const WITHOUT_REST = 2;
export const WITH_REST = 4;
const POSSIBILITIES = [NO_REPLACEMENT, WITHOUT_REST, WITH_REST] as const;
/** A day not read. */
const ANYTHING = NO_REPLACEMENT | WITHOUT_REST | WITH_REST;

/**
 * Ways the undecided days can turn out that are tried (six days that can be anything). Where there are
 * more, the days after the window are tried at their least and at their most alone: the more of them
 * replace a worked day, and with rest, the more of the worked days up to the window's end have rest, so a
 * worked day both ends agree on is certain. The others are provisional, also the few both ends would have
 * needed another look for.
 */
const MAX_TRIED = 729;
/** The worked days placed for that, over every way: a chain of years is not tried as often. */
const MAX_PLACED = 30_000;

/** A worked day's replacement window, as day offsets. */
export interface RestWindow {
	readonly index: number;
	readonly start: number;
	readonly last: number;
	/** Whether it was worked; else it may have been, on a day not read. */
	readonly given: boolean;
}

/** Whether a worked day has a replacement day with rest: yes, no, or only if undecided days allow. */
export type RestOutcome = "adjacent" | "provisional" | "insufficient";

export interface RestAllocation {
	/** Where the outcome needs days read before or after those read; neither: it is settled. */
	readonly unread: { readonly before: boolean; readonly after: boolean };
	/** Whether it has rest however many more of the days had it: any shorter rest leaves it too. */
	readonly certain: boolean;
	/** What is judged, worked out on first use: it can take every way the undecided days turn out. */
	readonly judged: () => {
		readonly outcome: RestOutcome;
		/**
		 * Of a provisional one: the first undecided day that can change it, and the start of the earliest
		 * window, of those it depends on, that holds that day. Null where the outcome is the simple
		 * matching's, which knows what it rests on.
		 */
		readonly undecided: { readonly first: number; readonly knownFrom: number } | null;
	};
}

/** By window end, the order of `judgeReplacementDays`. */
const byEnd = (a: RestWindow, b: RestWindow) =>
	a.last - b.last || a.start - b.start || a.index - b.index;

const settled = { before: false, after: false } as const;

/**
 * The worked days of `order` that can end up without a day of their own among the days `isDay` names: those
 * without one in the matching, and those one of them could take the day of.
 */
function competing(order: readonly RestWindow[], isDay: (offset: number) => boolean) {
	const holders = new Map<number, RestWindow>();
	const without = new Set<RestWindow>();
	for (const window of order) {
		let offset = window.start;
		while (offset <= window.last && (!isDay(offset) || holders.has(offset))) offset += 1;
		if (offset <= window.last) holders.set(offset, window);
		else without.add(window);
	}
	const asked = new Set<number>();
	// Grows while it is walked: whoever holds a day one of them could take joins.
	for (const window of without) {
		for (let offset = window.start; offset <= window.last; offset += 1) {
			if (asked.has(offset)) continue;
			asked.add(offset);
			const holder = holders.get(offset);
			if (holder) without.add(holder);
		}
	}
	return without;
}

/** Windows as ranges of positions in a list of days: those that depend on each other are tried often. */
interface PositionedWindows {
	readonly count: number;
	readonly first: Int32Array;
	readonly last: Int32Array;
}

const NOBODY = -1;

/**
 * Whether each worked day has a replacement day with rest, in the allocation described above, over `days`
 * that are each one of the possibilities; the result holds until asked again. Every step moves the others
 * along to make room (augmenting paths), so nobody once replaced or given rest loses it.
 */
function allocator({ count, first, last }: PositionedWindows, days: Uint8Array): () => Uint8Array {
	const holders = new Int32Array(days.length);
	const dayOf = new Int32Array(count);
	const withRest = new Uint8Array(count);
	// Through whom each day was reached, in which search.
	const through = new Int32Array(days.length);
	const reachedIn = new Int32Array(days.length);
	const queue = new Int32Array(count);
	let search = 0;
	const place = (from: number): boolean => {
		search += 1;
		queue[0] = from;
		let queued = 1;
		for (let next = 0; next < queued; next += 1) {
			const window = queue[next] as number;
			const end = last[window] as number;
			for (let day = first[window] as number; day <= end; day += 1) {
				const kind = days[day];
				if (kind === NO_REPLACEMENT || reachedIn[day] === search) continue;
				if (kind === WITHOUT_REST && withRest[window]) continue;
				reachedIn[day] = search;
				through[day] = window;
				const holder = holders[day] as number;
				if (holder !== NOBODY) {
					queue[queued] = holder;
					queued += 1;
					continue;
				}
				// Every window along the way takes the day the next one gives up.
				for (let taken = day; ;) {
					const taker = through[taken] as number;
					const left = dayOf[taker] as number;
					holders[taken] = taker;
					dayOf[taker] = taken;
					if (taker === from) return true;
					taken = left;
				}
			}
		}
		return false;
	};
	return () => {
		holders.fill(NOBODY);
		dayOf.fill(NOBODY);
		withRest.fill(0);
		for (let window = 0; window < count; window += 1) place(window);
		for (let window = 0; window < count; window += 1) {
			const day = dayOf[window] as number;
			if (day === NOBODY) continue;
			withRest[window] = 1;
			if (days[day] === WITH_REST) continue;
			dayOf[window] = NOBODY;
			holders[day] = NOBODY;
			if (place(window)) continue;
			withRest[window] = 0;
			dayOf[window] = day;
			holders[day] = window;
		}
		return withRest;
	};
}

/** Worked days that depend on each other, in order, with the days between them. */
interface Dependencies {
	readonly windows: readonly RestWindow[];
	/** The days that can turn out several ways, in order. */
	readonly undecided: () => readonly UndecidedDay[];
	/** Whether a worked day has rest, for each way they turn out; null where those are too many. */
	readonly withRest: () => ((window: RestWindow) => boolean[]) | null;
	/** Whether a worked day has rest however they turn out; null where that is not certain. */
	readonly certainly: (window: RestWindow) => boolean | null;
}

interface UndecidedDay {
	readonly offset: number;
	readonly each: readonly number[];
}

function dependenciesOf(
	windows: readonly RestWindow[],
	possibilitiesOn: (offset: number) => number,
): Dependencies {
	const found = once(() => {
		const offsets = new Set<number>();
		for (const { start, last } of windows) {
			for (let offset = start; offset <= last; offset += 1) offsets.add(offset);
		}
		const inOrder = [...offsets].sort((a, b) => a - b);
		const positions = new Map(inOrder.map((offset, position) => [offset, position]));
		const positionsOf = (offsetOf: (window: RestWindow) => number) =>
			Int32Array.from(windows, (window) => positions.get(offsetOf(window)) as number);
		const masks = inOrder.map(possibilitiesOn);
		const days = Uint8Array.from(masks);
		const positioned = {
			count: windows.length,
			first: positionsOf(({ start }) => start),
			last: positionsOf(({ last }) => last),
		};
		return {
			days,
			allocate: allocator(positioned, days),
			undecided: inOrder.flatMap((offset, position) => {
				const each = POSSIBILITIES.filter((day) => day & (masks[position] as number));
				return each.length > 1 ? [{ offset, position, each }] : [];
			}),
			indexes: new Map(windows.map((window, index) => [window, index])),
		};
	});
	/**
	 * Asks `then` for every way `some` of them turn out, the two ends first, until it says no. False where
	 * it does, null where those are too many.
	 */
	const everyWay = (
		some: ReturnType<typeof found>["undecided"],
		then: (way: number) => boolean,
	): boolean | null => {
		const { days } = found();
		const ways = some.reduce((product, { each }) => product * each.length, 1);
		if (ways > MAX_TRIED || ways * windows.length > MAX_PLACED) return null;
		for (let tried = 0; tried < ways; tried += 1) {
			const way = tried === 0 ? 0 : tried === 1 ? ways - 1 : tried - 1;
			let rest = way;
			for (const { position, each } of some) {
				days[position] = each[rest % each.length] as number;
				rest = Math.floor(rest / each.length);
			}
			if (!then(way)) return false;
		}
		return true;
	};
	const withRest = once(() => {
		const { allocate, undecided, indexes } = found();
		const rested: Uint8Array[] = [];
		const all = everyWay(undecided, (way) => {
			rested[way] = allocate().slice();
			return true;
		});
		if (!all) return null;
		return (window: RestWindow) => {
			const index = indexes.get(window) as number;
			return rested.map((each) => each[index] === 1);
		};
	});
	/** For the worked days of `asked`, with `upTo` of the undecided days up to their window's end. */
	const certainOf = (upTo: number, asked: readonly number[]): ReadonlyMap<number, boolean> => {
		const { allocate, days, undecided } = found();
		const after = undecided.slice(upTo);
		/** Who has rest, and how many of those before each have, with an end of the days after. */
		const at = (end: 0 | -1) => {
			for (const { position, each } of after) days[position] = each.at(end) as number;
			const rest = allocate().slice();
			let count = 0;
			const before = Array.from(rest, (each) => {
				count += each;
				return count - each;
			});
			return { rest, before };
		};
		let certain = new Map<number, boolean>();
		const all = everyWay(undecided.slice(0, upTo), (way) => {
			const least = at(0);
			const most = at(-1);
			if (way === 0) certain = new Map(asked.map((index) => [index, least.rest[index] === 1]));
			for (const [index, rest] of certain) {
				const agreed =
					(least.rest[index] === 1) === rest &&
					(most.rest[index] === 1) === rest &&
					least.before[index] === most.before[index];
				if (!agreed) certain.delete(index);
			}
			return certain.size > 0;
		});
		return all ? certain : new Map();
	};
	// Those with as many undecided days up to their window's end are tried together.
	const shared = new Map<number, ReadonlyMap<number, boolean>>();
	const certainly = (window: RestWindow): boolean | null => {
		const { undecided, indexes } = found();
		const daysUpTo = ({ last }: RestWindow) =>
			undecided.filter(({ offset }) => offset <= last).length;
		const upTo = daysUpTo(window);
		let certain = shared.get(upTo);
		if (!certain) {
			const asked = windows.flatMap((each, index) => (daysUpTo(each) === upTo ? [index] : []));
			certain = certainOf(upTo, asked);
			shared.set(upTo, certain);
		}
		return certain.get(indexes.get(window) as number) ?? null;
	};
	return { windows, undecided: () => found().undecided, withRest, certainly };
}

/**
 * Judges the rest of one worked day of `windows` after another, each replaced and read entirely.
 * `possibilitiesOn` says what a day read may turn out to be; `simple` is the matching over the days with
 * rest alone (`judgeReplacementDays`), and whether what was worked before the days read cannot change it.
 */
export function restAllocations(input: {
	/** Those given, and every one on a day not read whose window reaches the days read. */
	readonly windows: readonly RestWindow[];
	readonly possibilitiesOn: (offset: number) => number;
	/** The days read; infinite where nothing lies beyond. */
	readonly read: { readonly start: number; readonly endExclusive: number };
	readonly simple: (index: number) => {
		readonly outcome: RestOutcome;
		readonly settled: boolean;
	};
}): (index: number) => RestAllocation {
	const { read, simple } = input;
	const order = [...input.windows].sort(byEnd);
	const positions = new Map(order.map((window, position) => [window, position]));
	const positionOf = (window: RestWindow) => positions.get(window) as number;
	const possibilitiesOn = (offset: number) =>
		offset >= read.start && offset < read.endExclusive ? input.possibilitiesOn(offset) : ANYTHING;
	const mayGoWithout = competing(order, (offset) => possibilitiesOn(offset) === WITH_REST);
	const byIndex = new Map(order.flatMap((w) => (w.given ? [[w.index, w] as const] : [])));

	// Only what may go without rest needs a day without it.
	const links = once(() => {
		const bound = competing(
			order.filter((window) => mayGoWithout.has(window)),
			(offset) => possibilitiesOn(offset) === WITHOUT_REST,
		);
		const holding = new Map<number, RestWindow[]>();
		for (const window of mayGoWithout) {
			for (let offset = window.start; offset <= window.last; offset += 1) {
				const windows = holding.get(offset);
				if (windows) windows.push(window);
				else holding.set(offset, [window]);
			}
		}
		return { bound, holding };
	});

	// By the day nobody costs rest from, then by worked day: those that depend on each other share theirs.
	const dependencies = new Map<number, Map<RestWindow, Dependencies>>();
	/** What `window` depends on: whoever shares a day with it that could matter, and so on. */
	const dependsOn = (window: RestWindow): Dependencies => {
		const { bound, holding } = links();
		// Nobody from this day on costs a worked day before it its rest.
		let open = window.last + 1;
		while (open < read.endExclusive && holding.get(open)?.some((each) => bound.has(each))) {
			open += 1;
		}
		if (open >= read.endExclusive) open = Number.POSITIVE_INFINITY;
		const upTo = dependencies.get(open) ?? new Map<RestWindow, Dependencies>();
		dependencies.set(open, upTo);
		const shared = upTo.get(window);
		if (shared) return shared;
		const found = new Set([window]);
		const asked = new Set<number>();
		// Grows while it is walked: whoever may want one of the days joins.
		for (const each of found) {
			const isBound = bound.has(each);
			for (let offset = each.start; offset <= each.last; offset += 1) {
				const mask = possibilitiesOn(offset);
				const anyone = (mask & WITH_REST) !== 0;
				if (asked.has(offset) || !(anyone || (isBound && mask & WITHOUT_REST))) continue;
				asked.add(offset);
				for (const other of holding.get(offset) ?? []) {
					if (other.last < open && (anyone || bound.has(other))) found.add(other);
				}
			}
		}
		const depends = dependenciesOf([...found].sort(byEnd), possibilitiesOn);
		for (const each of found) upTo.set(each, depends);
		return depends;
	};

	return (index) => {
		const window = byIndex.get(index) as RestWindow;
		const of = (
			outcome: RestOutcome,
			more: Partial<Omit<RestAllocation, "judged">> = {},
		): RestAllocation => ({
			unread: settled,
			certain: false,
			...more,
			judged: () => ({ outcome, undecided: null }),
		});
		if (!mayGoWithout.has(window)) return of("adjacent", { certain: true });
		let held = 0;
		for (let offset = window.start; offset <= window.last; offset += 1) {
			held |= possibilitiesOn(offset);
		}
		if (!(held & WITH_REST)) return of("insufficient");
		if (!(held & WITHOUT_REST)) return of("adjacent", { certain: true });

		const { bound } = links();
		const matched = simple(index);
		const dependencies = dependsOn(window);
		const { windows: depends } = dependencies;
		if (!bound.has(window)) {
			const lostTo = (each: RestWindow) => bound.has(each) && positionOf(each) > positionOf(window);
			if (!depends.some(lostTo)) {
				const unread = { before: !matched.settled, after: false };
				return of(matched.outcome, { unread });
			}
			if (matched.settled && matched.outcome === "insufficient") return of("insufficient");
		}
		const unread = {
			before: depends.some(({ start }) => start < read.start),
			after: depends.some(({ last }) => last >= read.endExclusive),
		};
		if (unread.before || unread.after) return of(matched.outcome, { unread });
		return { unread, certain: false, judged: once(() => judgeOf(window, dependencies)) };
	};
}

/** The rest of `window` over every way the undecided days of those it depends on can turn out. */
function judgeOf(
	window: RestWindow,
	dependencies: Dependencies,
): ReturnType<RestAllocation["judged"]> {
	const { windows, undecided, withRest, certainly } = dependencies;
	const definite = (rest: boolean) => ({
		outcome: rest ? ("adjacent" as const) : ("insufficient" as const),
		undecided: null,
	});
	let first = undecided()[0]?.offset ?? window.start;
	const has = withRest()?.(window);
	if (has) {
		if (has.every((each) => each === has[0])) return definite(has[0] as boolean);
		// The first undecided day that changes it while the others stay as they are.
		let step = 1;
		for (const { offset, each } of undecided()) {
			const size = step;
			const decides = has.some(
				(rest, way) => Math.floor(way / size) % each.length > 0 && rest !== has[way - size],
			);
			if (decides) {
				first = offset;
				break;
			}
			step *= each.length;
		}
	} else {
		const rest = certainly(window);
		if (rest !== null) return definite(rest);
	}
	const knownFrom = windows
		.filter(({ start, last }) => start <= first && first <= last)
		.reduce((earliest, { start }) => Math.min(earliest, start), first);
	return { outcome: "provisional", undecided: { first, knownFrom } };
}
