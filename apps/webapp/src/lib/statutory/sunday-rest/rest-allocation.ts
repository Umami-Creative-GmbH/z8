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
	readonly outcome: RestOutcome;
	/** Where the outcome needs days read before or after those read; neither: it is settled. */
	readonly unread: { readonly before: boolean; readonly after: boolean };
	/** Whether it has rest however many more of the days had it: any shorter rest leaves it too. */
	readonly certain: boolean;
	/**
	 * Of a provisional one: the first undecided day that can change it, and the start of the earliest
	 * window, of those it depends on, that holds that day. Null where the outcome is the simple matching's,
	 * which knows what it rests on.
	 */
	readonly undecided: { readonly first: number; readonly knownFrom: number } | null;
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

/**
 * The worked days with a replacement day with rest, in the allocation described above. Each step moves
 * the others along to make room (augmenting paths), so nobody once replaced or given rest loses it.
 */
function allocate(
	order: readonly RestWindow[],
	dayAt: ReadonlyMap<number, number>,
): ReadonlySet<RestWindow> {
	const holders = new Map<number, RestWindow>();
	const days = new Map<RestWindow, number>();
	const withRest = new Set<RestWindow>();
	const place = (from: RestWindow): boolean => {
		const through = new Map<number, RestWindow>();
		const queue = [from];
		for (const window of queue) {
			for (let offset = window.start; offset <= window.last; offset += 1) {
				const day = dayAt.get(offset) ?? NO_REPLACEMENT;
				if (day === NO_REPLACEMENT || through.has(offset)) continue;
				if (day === WITHOUT_REST && withRest.has(window)) continue;
				through.set(offset, window);
				const holder = holders.get(offset);
				if (holder) {
					queue.push(holder);
					continue;
				}
				// Every window along the way takes the day the next one gives up.
				let taken = offset;
				for (;;) {
					const taker = through.get(taken) as RestWindow;
					const left = days.get(taker);
					holders.set(taken, taker);
					days.set(taker, taken);
					if (taker === from) return true;
					taken = left as number;
				}
			}
		}
		return false;
	};
	const replaced = order.filter(place);
	for (const window of replaced) {
		const day = days.get(window) as number;
		withRest.add(window);
		if (dayAt.get(day) === WITH_REST) continue;
		days.delete(window);
		holders.delete(day);
		if (place(window)) continue;
		withRest.delete(window);
		days.set(window, day);
		holders.set(day, window);
	}
	return withRest;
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

	/** The undecided days of `windows`, in order, and who has rest for each way they turn out. */
	const daysOf = (windows: readonly RestWindow[]) => {
		const offsets = new Set<number>();
		for (const { start, last } of windows) {
			for (let offset = start; offset <= last; offset += 1) offsets.add(offset);
		}
		const days = new Map([...offsets].map((offset) => [offset, possibilitiesOn(offset)]));
		const undecided = [...days]
			.map(([offset, mask]) => ({ offset, each: POSSIBILITIES.filter((day) => day & mask) }))
			.filter(({ each }) => each.length > 1)
			.sort((a, b) => a.offset - b.offset);
		/** What `then` finds for every way `some` of them turn out; null where those are too many. */
		const everyWay = <T>(some: typeof undecided, then: () => T): T[] | null => {
			const ways = some.reduce((product, { each }) => product * each.length, 1);
			if (ways > MAX_TRIED || ways * windows.length > MAX_PLACED) return null;
			return Array.from({ length: ways }, (_, way) => {
				let rest = way;
				for (const { offset, each } of some) {
					days.set(offset, each[rest % each.length] as number);
					rest = Math.floor(rest / each.length);
				}
				return then();
			});
		};
		const withRest = once(() => everyWay(undecided, () => allocate(windows, days)));
		/** Whether `window` has rest however they turn out; null where that is not certain. */
		const certainly = (window: RestWindow): boolean | null => {
			const before = windows.slice(0, windows.indexOf(window));
			const after = undecided.filter(({ offset }) => offset > window.last);
			const at = (end: 0 | -1) => {
				for (const { offset, each } of after) days.set(offset, each.at(end) as number);
				const rested = allocate(windows, days);
				return {
					rest: rested.has(window),
					count: before.filter((each) => rested.has(each)).length,
				};
			};
			const ways = everyWay(
				undecided.filter(({ offset }) => offset <= window.last),
				() => ({ least: at(0), most: at(-1) }),
			);
			const rest = ways?.[0]?.least.rest;
			const agreed = ways?.every(
				({ least, most }) =>
					least.rest === rest && most.rest === rest && least.count === most.count,
			);
			return agreed && rest !== undefined ? rest : null;
		};
		return { windows, undecided, withRest, certainly };
	};

	type Dependencies = ReturnType<typeof daysOf>;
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
		const depends = daysOf([...found].sort(byEnd));
		for (const each of found) upTo.set(each, depends);
		return depends;
	};

	return (index) => {
		const window = byIndex.get(index) as RestWindow;
		const of = (
			outcome: RestOutcome,
			more: Partial<Omit<RestAllocation, "outcome">> = {},
		): RestAllocation => ({
			outcome,
			unread: settled,
			certain: false,
			undecided: null,
			...more,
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
		const { windows: depends, ...days } = dependsOn(window);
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

		const { undecided } = days;
		let first = undecided[0]?.offset ?? window.start;
		const has = days.withRest()?.map((rested) => rested.has(window));
		if (has) {
			if (has.every((each) => each === has[0])) {
				return of(has[0] ? "adjacent" : "insufficient");
			}
			// The first undecided day that changes it while the others stay as they are.
			let step = 1;
			for (const { offset, each } of undecided) {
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
			const rest = days.certainly(window);
			if (rest !== null) return of(rest ? "adjacent" : "insufficient");
		}
		const knownFrom = depends
			.filter(({ start, last }) => start <= first && first <= last)
			.reduce((earliest, { start }) => Math.min(earliest, start), first);
		return of("provisional", { undecided: { first, knownFrom } });
	};
}

function once<T>(make: () => T): () => T {
	let made: { readonly value: T } | undefined;
	return () => {
		made ??= { value: make() };
		return made.value;
	};
}
