/**
 * #2126 against the definition itself: every way to replace the worked days, over every way the undecided
 * days can turn out, and over the whole history for whatever days are read.
 */
import { describe, expect, it } from "vitest";
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { judgeReplacementRest } from "./adjacency";
import type { RestSide } from "./days";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementObligation,
} from "./replacement";

const RUNS = Number(process.env.SUNDAY_REST_FUZZ_RUNS ?? 100);
const FIRST_SEED = Number(process.env.SUNDAY_REST_FUZZ_SEED ?? 1);
const FIRST_DAY = parsePlainDate("2026-01-05");

const report = (counts: object) => process.stdout.write(`${JSON.stringify(counts)}\n`);

function randomOf(seed: number) {
	let state = seed | 0;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
}

/** What a day is: worked, free without rest, free with rest; or any of several. */
type Kind = "worked" | "short" | "rest";
const KINDS: readonly (readonly [
	readonly Kind[],
	ReplacementDayFacts["status"],
	string,
	string,
])[] = [
	[["worked"], "worked", "0", "0"],
	[["short"], "free", "0", "0"],
	[["rest"], "free", "0", "-"],
	[["short", "rest"], "free", "0", "?"],
	[["worked", "short", "rest"], "unknown", "?", "0"],
	[["worked", "short"], "unknown", "0", "0"],
	[["worked", "rest"], "unknown", "-", "0"],
];
const side = (text: string): RestSide => ({
	milliseconds: text === "0" ? 0 : null,
	open: false,
	knownMilliseconds: text === "?" ? 0 : null,
});

interface Case {
	readonly kinds: readonly (typeof KINDS)[number][];
	/** Every obligation there is when its day is worked, with whether it was. */
	readonly all: readonly { readonly obligation: ReplacementObligation; readonly worked: boolean }[];
}

const offsetOf = (day: PlainDate) => FIRST_DAY.until(day, { largestUnit: "days" }).days;
const endOf = ({ worked, windowDays }: ReplacementObligation) => worked.add({ days: windowDays });

function randomCase(random: () => number): Case {
	const days = 28 + Math.floor(random() * 4) * 7;
	const [pRest, pShort] = [random() * 0.35, random() * 0.35];
	const kinds = Array.from({ length: days }, () => {
		const drawn = random();
		return KINDS[drawn < pRest ? 2 : drawn < pRest + pShort ? 1 : 0] as (typeof KINDS)[number];
	});
	for (let open = Math.floor(random() * 4); open > 0; open -= 1) {
		kinds[Math.floor(random() * days)] = KINDS[
			3 + Math.floor(random() * 4)
		] as (typeof KINDS)[number];
	}
	const workedShare = 0.3 + random() * 0.7;
	const all: { obligation: ReplacementObligation; worked: boolean }[] = [];
	const reach = 4 + Math.floor(random() * 11);
	for (let offset = 0; offset < days; offset += 1) {
		const worked = FIRST_DAY.add({ days: offset });
		const holiday = worked.dayOfWeek !== 7 && random() < 0.03;
		if (!holiday && worked.dayOfWeek !== 7) continue;
		if (holiday) kinds[offset] = KINDS[0] as (typeof KINDS)[number];
		const windowDays = holiday ? reach + Math.floor(random() * 12) : reach;
		all.push({
			obligation: { worked, rule: holiday ? "holiday" : "sunday", windowDays },
			worked: random() < workedShare,
		});
	}
	return { kinds, all };
}

function factsOf({ kinds }: Case, range: { from: number; until: number }) {
	const kindOn = (day: PlainDate) => kinds[offsetOf(day)];
	return {
		dayOn: (day: PlainDate): ReplacementDayFacts | null => {
			const offset = offsetOf(day);
			const kind = kindOn(day);
			if (!kind || offset < range.from || offset >= range.until) return null;
			return { status: kind[1], publicHoliday: false, absent: false, employed: true };
		},
		restBeside: (day: PlainDate) => {
			const [, , before = "0", after = "0"] = kindOn(day) ?? [];
			return { before: side(before), after: side(after) };
		},
		firstWithoutRoster: (day: PlainDate) => day,
		requiredOn: () => 660,
	};
}

/** The judgements of a read of the days `[from, until)`, by worked date; null reads everything. */
function judge(of: Case, range: { from: number; until: number } | null) {
	const { from, until } = range ?? { from: -100, until: of.kinds.length + 100 };
	const inRange = (day: PlainDate) => offsetOf(day) >= from && offsetOf(day) < until;
	const end = FIRST_DAY.add({ days: until });
	const obligations: ReplacementObligation[] = [];
	const before: ReplacementObligation[] = [];
	const after: ReplacementObligation[] = [];
	for (const { obligation, worked } of of.all) {
		if (!inRange(obligation.worked)) {
			(offsetOf(obligation.worked) < from ? before : after).push(obligation);
		} else if (worked) {
			(comparePlainDates(endOf(obligation), end) > 0 ? after : obligations).push(obligation);
		}
	}
	const read = {
		obligations,
		...factsOf(of, { from, until }),
		unreadBefore: range && { day: FIRST_DAY.add({ days: from }), obligations: before },
	};
	const replaced = judgeReplacementDays(read);
	const rest = judgeReplacementRest({
		...read,
		replaced,
		unreadAfter: range && { day: end, obligations: after },
	});
	return new Map(
		rest.map((judgement, index) => [
			judgement.worked.toString(),
			{ rest: judgement, replaced: replaced[index] },
		]),
	);
}

/** Who has a replacement day with rest, by the definition; tries every allocation. */
function allocatedByDefinition(
	obligations: readonly ReplacementObligation[],
	days: readonly Kind[],
): { replaced: readonly boolean[]; rest: readonly boolean[] } {
	const free = days.flatMap((kind, offset) =>
		kind === "worked" || FIRST_DAY.add({ days: offset }).dayOfWeek === 7 ? [] : [offset],
	);
	// Every set of days taken with who then has which: an allocation is its days and its letters.
	let reached = new Map<string, readonly [taken: ReadonlySet<number>, letters: string]>([
		["", [new Set(), ""]],
	]);
	for (const { worked, windowDays } of obligations) {
		const next: typeof reached = new Map();
		const keep = (taken: ReadonlySet<number>, letters: string) =>
			next.set(`${[...taken].sort((a, b) => a - b).join()} ${letters}`, [taken, letters]);
		for (const [taken, letters] of reached.values()) {
			keep(taken, `${letters}a`);
			for (const offset of free) {
				if (taken.has(offset) || Math.abs(offset - offsetOf(worked)) >= windowDays) continue;
				keep(new Set([...taken, offset]), `${letters}${days[offset] === "rest" ? "c" : "b"}`);
			}
		}
		reached = next;
	}
	const count = (letters: string, letter: RegExp) => letters.match(letter)?.length ?? 0;
	const replacedOf = (letters: string) => letters.replaceAll("c", "b");
	const [best = ""] = [...reached.values()]
		.map(([, letters]) => letters)
		.sort(
			(a, b) =>
				count(b, /[bc]/g) - count(a, /[bc]/g) ||
				(replacedOf(a) < replacedOf(b) ? 1 : replacedOf(a) > replacedOf(b) ? -1 : 0) ||
				count(b, /c/g) - count(a, /c/g) ||
				(a < b ? 1 : -1),
		);
	return {
		replaced: [...best].map((letter) => letter !== "a"),
		rest: [...best].map((letter) => letter === "c"),
	};
}

/** Every completion's allocation, summed up per worked date. */
function byDefinition(of: Case) {
	const obligations = of.all
		.filter(({ worked }) => worked)
		.map(({ obligation }) => obligation)
		.sort(
			(a, b) =>
				comparePlainDates(endOf(a), endOf(b)) ||
				b.windowDays - a.windowDays ||
				comparePlainDates(a.worked, b.worked),
		);
	const seen = new Map(
		obligations.map(({ worked }) => [
			worked.toString(),
			{ replaced: new Set<boolean>(), rest: new Set<boolean>(), ways: new Map<string, boolean>() },
		]),
	);
	const days: Kind[] = of.kinds.map(([possible]) => possible[0] as Kind);
	const complete = (offset: number): void => {
		const possible = of.kinds[offset]?.[0];
		if (!possible) {
			const { replaced, rest } = allocatedByDefinition(obligations, days);
			for (const [index, { worked }] of obligations.entries()) {
				const found = seen.get(worked.toString());
				found?.replaced.add(replaced[index] as boolean);
				found?.rest.add(rest[index] as boolean);
				found?.ways.set(days.map((kind) => kind[0]).join(""), rest[index] as boolean);
			}
			return;
		}
		for (const kind of FIRST_DAY.add({ days: offset }).dayOfWeek === 7
			? possible.slice(0, 1)
			: possible) {
			days[offset] = kind;
			complete(offset + 1);
		}
	};
	complete(0);
	return seen;
}

/** The first day that, with every other one as it is, changes who has rest. */
function firstDeciding(ways: ReadonlyMap<string, boolean>): string | null {
	let first = Number.POSITIVE_INFINITY;
	for (const [way, rest] of ways) {
		for (let offset = 0; offset < Math.min(first, way.length); offset += 1) {
			for (const kind of "wsr") {
				const other = ways.get(way.slice(0, offset) + kind + way.slice(offset + 1));
				if (other !== undefined && other !== rest) first = Math.min(first, offset);
			}
		}
	}
	return Number.isFinite(first) ? FIRST_DAY.add({ days: first }).toString() : null;
}

/** Cases small enough to try every allocation. */
const isSmall = ({ kinds, all }: Case) =>
	all.filter(({ worked }) => worked).length <= 7 &&
	kinds.filter(([possible]) => possible[0] !== "worked" || possible.length > 1).length <= 11;

describe("judgeReplacementRest by its definition (#2126)", () => {
	it("is what every allocation and every way the undecided days can turn out agree on", () => {
		let judged = 0;
		const outcomes = { adjacent: 0, provisional: 0, insufficient: 0 };
		for (let seed = FIRST_SEED, run = 0; run < RUNS; seed += 1) {
			const of = randomCase(randomOf(seed));
			if (!isSmall(of)) continue;
			run += 1;
			const expected = byDefinition(of);
			for (const [date, { rest, replaced }] of judge(of, null)) {
				const truth = expected.get(date);
				const label = `seed ${seed}, ${date}`;
				expect(replaced?.outcome === "replaced", label).toBe(
					truth?.replaced.size === 1 && truth.replaced.has(true),
				);
				if (replaced?.outcome !== "replaced") continue;
				const outcome =
					truth?.rest.size === 2
						? "provisional"
						: truth?.rest.has(true)
							? "adjacent"
							: "insufficient";
				expect(rest.outcome, label).toBe(outcome);
				expect(rest.outcomeSettled, label).toBe(true);
				expect(rest.evidence.endExclusive, label).toBe(
					truth && outcome === "provisional" ? firstDeciding(truth.ways) : endOf(rest).toString(),
				);
				outcomes[rest.outcome] += 1;
				judged += 1;
			}
		}
		if (process.env.SUNDAY_REST_FUZZ_RUNS) report({ judged, outcomes });
		expect(Math.min(...Object.values(outcomes))).toBeGreaterThan(10);
	}, 600_000);

	it("is settled only where the whole history agrees, whatever days are read", () => {
		let settled = 0;
		let open = 0;
		for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS * 3; seed += 1) {
			const random = randomOf(seed + 1_000_000);
			const of = randomCase(random);
			const whole = judge(of, null);
			for (let reads = 0; reads < 4; reads += 1) {
				const from = Math.floor(random() * of.kinds.length * 0.7);
				const range = { from, until: from + 14 + Math.floor(random() * of.kinds.length) };
				for (const [date, { rest, replaced }] of judge(of, range)) {
					if (replaced?.outcome !== "replaced" || !replaced.outcomeSettled) continue;
					if (offsetOf(rest.worked) - rest.windowDays < from) continue;
					if (!rest.outcomeSettled) {
						open += 1;
						expect(rest.unread.before || rest.unread.after).toBe(true);
						continue;
					}
					settled += 1;
					const truth = whole.get(date)?.rest;
					expect(
						{ outcome: rest.outcome, evidence: rest.evidence },
						`seed ${seed}, ${date}, read ${JSON.stringify(range)}`,
					).toEqual({ outcome: truth?.outcome, evidence: truth?.evidence });
				}
			}
		}
		if (process.env.SUNDAY_REST_FUZZ_RUNS) report({ settled, open });
		expect(settled).toBeGreaterThan(100);
		expect(open).toBeGreaterThan(20);
	}, 600_000);

	it("stays certain whatever more days have rest", () => {
		let certain = 0;
		for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed += 1) {
			const random = randomOf(seed + 2_000_000);
			const of = randomCase(random);
			const more: Case = {
				...of,
				kinds: of.kinds.map((kind) =>
					kind === KINDS[1] && random() < 0.5 ? (KINDS[2] as (typeof KINDS)[number]) : kind,
				),
			};
			const judgedMore = judge(more, null);
			for (const [date, { rest, replaced }] of judge(of, null)) {
				if (replaced?.outcome !== "replaced" || !rest.certain) continue;
				certain += 1;
				expect(judgedMore.get(date)?.rest.outcome, `seed ${seed}, ${date}`).toBe("adjacent");
			}
		}
		expect(certain).toBeGreaterThan(100);
	});
});
