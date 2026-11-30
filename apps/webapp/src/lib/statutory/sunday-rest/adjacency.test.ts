import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { judgeReplacementRest } from "./adjacency";
import { type RestSide, sundayRestDays } from "./days";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementObligation,
} from "./replacement";
import type { ReplacementRestDay } from "./replacement-rest-day";

const day = parsePlainDate;
const sunday = (worked: string): ReplacementObligation => ({
	worked: day(worked),
	rule: "sunday",
	windowDays: 14,
});
const HOUR = 3_600_000;

/** Hours of rest either side; `?` says no roster covers that side, `-` that no work is near. */
type Sides = readonly [before: number | "?" | "-", after: number | "?" | "-"];
const side = (hours: Sides[number]): RestSide => ({
	milliseconds: typeof hours === "number" ? hours * HOUR : null,
	open: false,
	knownMilliseconds: hours === "?" ? 0 : null,
});

/** A roster whose listed days are free (or unknown) with the rest beside them; every other is worked. */
function roster(input: {
	readonly free?: Readonly<Record<string, Sides>>;
	readonly unknown?: Readonly<Record<string, Sides>>;
	readonly absent?: readonly string[];
	readonly from?: string;
}) {
	const known = new Map(Object.entries(input.free ?? {}));
	const unknown = new Map(Object.entries(input.unknown ?? {}));
	return {
		dayOn: (on: PlainDate): ReplacementDayFacts | null => {
			const key = on.toString();
			if (input.from && key < input.from) return null;
			return {
				status: known.has(key) ? "free" : unknown.has(key) ? "unknown" : "worked",
				publicHoliday: false,
				absent: (input.absent ?? []).includes(key),
				employed: true,
			};
		},
		restBeside: (on: PlainDate) => {
			const [before, after] = known.get(on.toString()) ?? unknown.get(on.toString()) ?? [0, 0];
			return { before: side(before), after: side(after) };
		},
		firstWithoutRoster: (on: PlainDate, rest: { before: number; after: number }) => {
			const without = (other: PlainDate) => unknown.has(other.toString());
			if (rest.before > 0) return on.subtract({ days: 1 });
			if (without(on)) return on;
			return rest.after > 0 ? on.add({ days: 1 }) : null;
		},
	};
}

function judge(
	obligations: readonly ReplacementObligation[],
	days: ReturnType<typeof roster>,
	requiredOn: (on: PlainDate) => number | null = () => 660,
) {
	const replaced = judgeReplacementDays({ obligations, dayOn: days.dayOn });
	return judgeReplacementRest({ obligations, replaced, ...days, requiredOn }).map(
		(judgement, index) => ({ ...judgement, replaced: replaced[index]?.outcome }),
	);
}
const outcomes = (judgements: readonly { outcome: string }[]) =>
	judgements.map(({ outcome }) => outcome);
const text = (restDay: ReplacementRestDay) =>
	`${restDay.date} ${restDay.requiredMinutes}: ${restDay.before}/${restDay.after}`;

describe("judgeReplacementRest (#2126)", () => {
	it.each([
		["before", [11, 8], "adjacent"],
		["after", [7, 11], "adjacent"],
		["no work near either side", ["-", 0], "adjacent"],
		["neither, though both together are long enough", [7, 8], "insufficient"],
		["one minute short", [10 + 59 / 60, 0], "insufficient"],
	] as const)("needs the rest whole on one side: %s", (_name, sides, outcome) => {
		const judged = judge([sunday("2026-03-08")], roster({ free: { "2026-03-10": sides } }));
		expect(outcomes(judged)).toEqual([outcome]);
	});

	it("is satisfied by any free day of the window with rest, whichever one is matched first", () => {
		const days = roster({ free: { "2026-03-03": [7, 8], "2026-03-14": [8, "-"] } });
		const [judged] = judge([sunday("2026-03-08")], days);
		expect(judged?.outcome).toBe("adjacent");
	});

	it("needs a day with rest of its own for each worked day: two Sundays, one such day", () => {
		const days = roster({ free: { "2026-03-03": [7, 8], "2026-03-10": [7, 12] } });
		const judged = judge([sunday("2026-03-08"), sunday("2026-03-15")], days);
		expect(judged.map(({ replaced }) => replaced)).toEqual(["replaced", "replaced"]);
		expect(outcomes(judged)).toEqual(["adjacent", "insufficient"]);
	});

	it("replaces every worked day it can first, then gives as many as possible rest", () => {
		// The 8th can be replaced on the 29th without rest, the 15th on the 12th alone.
		const days = roster({ free: { "2026-10-29": [7, 8], "2026-11-12": [7, 12] } });
		const judged = judge([sunday("2026-11-08"), sunday("2026-11-15")], days);
		expect(judged.map(({ replaced }) => replaced)).toEqual(["replaced", "replaced"]);
		expect(outcomes(judged)).toEqual(["insufficient", "adjacent"]);
		// Alone, the 8th has the 12th.
		expect(outcomes(judge([sunday("2026-11-08")], days))).toEqual(["adjacent"]);
	});

	it("uses the rest length of each day", () => {
		const days = roster({ free: { "2026-03-03": [10, 8], "2026-03-10": [10, 8] } });
		const lengthOn = (required: Readonly<Record<string, number | null>>) => (on: PlainDate) =>
			required[on.toString()] ?? null;
		const judgeBy = (required: Readonly<Record<string, number | null>>) =>
			outcomes(judge([sunday("2026-03-08")], days, lengthOn(required)));
		expect(judgeBy({ "2026-03-03": 660, "2026-03-10": 720 })).toEqual(["insufficient"]);
		expect(judgeBy({ "2026-03-03": 660, "2026-03-10": 600 })).toEqual(["adjacent"]);
		// No rest length in force: nothing to need.
		expect(judgeBy({ "2026-03-03": 660 })).toEqual(["adjacent"]);
	});

	it("is provisional, never insufficient, while a side without a roster could hold the rest", () => {
		const free = { "2026-03-03": [7, 8], "2026-03-10": [7, "?"] } as const;
		const [judged] = judge([sunday("2026-03-08")], roster({ free }));
		expect(judged?.outcome).toBe("provisional");
		// Known up to the day after the 10th, the first without a roster.
		expect(judged?.evidence).toEqual({ start: "2026-02-23", endExclusive: "2026-03-11" });
		const [before] = judge([sunday("2026-03-08")], roster({ free: { "2026-03-17": ["?", 8] } }));
		expect(before?.outcome).toBe("provisional");
		expect(before?.evidence).toEqual({ start: "2026-02-23", endExclusive: "2026-03-16" });
	});

	it.each([
		["the day before alone", 660, "2026-02-16"],
		["two days before, where the rest reaches that far", 25 * 60, "2026-02-15"],
	])(
		"names the first day without a roster its rest would overlap: %s",
		(_name, required, first) => {
			// Sunday the 8th was worked. Only Tuesday the 17th can replace it, work follows on Wednesday, and
			// nothing is planned yet for Sunday the 15th and Monday the 16th, an absence.
			const at = (local: string) =>
				Temporal.PlainDateTime.from(local).toZonedDateTime("Europe/Berlin").toInstant();
			const dates = Array.from({ length: 27 }, (_, index) =>
				day("2026-01-26").add({ days: index }).toString(),
			);
			const days = sundayRestDays({
				work: dates
					.filter((date) => date <= "2026-02-14")
					.map((date) => ({
						start: at(`${date}T06:00`),
						end: at(`${date}T11:00`),
						clockInOffsetMinutes: 60,
						clockOutOffsetMinutes: 60,
					})),
				shifts: dates
					.filter((date) => date >= "2026-02-18")
					.map((date) => ({ id: date, start: at(`${date}T01:00`), end: at(`${date}T20:00`) })),
				now: at("2026-02-14T12:00"),
				timezone: "Europe/Berlin",
				coveredFuture: { start: "2026-02-17", endExclusive: "2026-02-22" },
			});
			const read = {
				obligations: [sunday("2026-02-08")],
				dayOn: (on: PlainDate): ReplacementDayFacts => ({
					status: days.statusOn(on),
					publicHoliday: false,
					absent: on.toString() === "2026-02-16",
					employed: true,
				}),
			};
			const [judged] = judgeReplacementRest({
				...read,
				...days,
				replaced: judgeReplacementDays(read),
				requiredOn: () => required,
			});
			expect(judged?.outcome).toBe("provisional");
			expect(judged?.evidence.endExclusive).toBe(first);
		},
	);

	it("is provisional while an undecided day decides whose rest another one's replacement costs", () => {
		// Were the 29th free, the 8th would take it without rest and leave the 12th to the 15th.
		const days = roster({
			free: { "2026-11-12": [7, 12] },
			unknown: { "2026-10-29": [7, 8] },
		});
		const [first, second] = judge([sunday("2026-11-08"), sunday("2026-11-15")], days);
		expect([first?.replaced, second?.replaced]).toEqual(["replaced", "provisional"]);
		expect(first?.outcome).toBe("provisional");
		expect(first?.evidence).toEqual({ start: "2026-10-26", endExclusive: "2026-10-29" });
	});

	it("is definite where no number of later days without a roster can change it", () => {
		const free = { "2026-10-29": [7, 8], "2026-11-12": [7, 12] } as const;
		// Every Werktag from 2026-11-30 to 12-12, all of which the last two Sundays share.
		const unknown: Record<string, Sides> = {};
		for (let on = day("2026-11-30"); on.toString() <= "2026-12-12"; on = on.add({ days: 1 })) {
			if (on.dayOfWeek !== 7) unknown[on.toString()] = ["?", "?"];
		}
		const judged = judge(
			["2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"].map(sunday),
			roster({ free, unknown }),
		);
		expect(judged.map(({ replaced }) => replaced)).toEqual([
			"replaced",
			"replaced",
			"provisional",
			"provisional",
		]);
		expect(outcomes(judged).slice(0, 2)).toEqual(["insufficient", "adjacent"]);
	});

	it("needs the worked days after those read that could cost it its rest", () => {
		const free = { "2026-10-29": [7, 8], "2026-11-12": [7, 12] } as const;
		const read = { obligations: [sunday("2026-11-08")], ...roster({ free }) };
		const judgeBefore = (end: string, after: readonly ReplacementObligation[]) =>
			judgeReplacementRest({
				...read,
				replaced: judgeReplacementDays(read),
				requiredOn: () => 660,
				unreadAfter: { day: day(end), obligations: after },
			}).map(({ outcome, outcomeSettled, unread }) => [outcome, outcomeSettled, unread.after]);
		const worked = [sunday("2026-11-15")];
		expect(judgeBefore("2026-11-22", worked)).toEqual([["adjacent", false, true]]);
		// A Sunday whose window does not reach the 12th costs it nothing.
		expect(judgeBefore("2026-11-22", [sunday("2026-11-29")])).toEqual([["adjacent", true, false]]);
		expect(judgeBefore("2026-11-22", [])).toEqual([["adjacent", true, false]]);
	});

	it("is provisional while a day without a roster could be free with rest, not when its rest is short anyway", () => {
		const free = { "2026-03-03": [7, 8] } as const;
		const judgeWith = (unknown: Readonly<Record<string, Sides>>) =>
			outcomes(judge([sunday("2026-03-08")], roster({ free, unknown })));
		expect(judgeWith({ "2026-03-12": [7, "?"] })).toEqual(["provisional"]);
		expect(judgeWith({ "2026-03-12": ["?", 3] })).toEqual(["provisional"]);
		expect(judgeWith({ "2026-03-12": [7, 3] })).toEqual(["insufficient"]);
	});

	it("lists the days it could be replaced by, capped at the rest they need", () => {
		const days = roster({
			free: {
				"2026-02-22": [7, 8],
				"2026-03-03": [7, 8],
				"2026-03-05": [6.5, "-"],
				"2026-03-07": [7, 8],
				"2026-03-10": [2, "?"],
				"2026-03-21": [7, 10],
				"2026-03-22": [7, 10],
			},
			// No roster yet: free or not, the 19th has no rest; the others may.
			unknown: { "2026-03-14": ["?", "?"], "2026-03-16": [7, "?"], "2026-03-19": [7, 5] },
			absent: ["2026-03-07"],
		});
		const [judged] = judge([sunday("2026-03-08")], days);
		expect(judged?.days().map(text)).toEqual([
			"2026-03-03 660: 420/480",
			"2026-03-05 660: 390/660",
			"2026-03-10 660: 120/null",
			"2026-03-19 660: 420/300",
			"2026-03-21 660: 420/600",
		]);
	});

	it("never finds rest for a worked day that has no replacement day", () => {
		// Whatever rosters: whoever has a day with rest has a replacement day.
		let state = 7;
		const next = () => {
			state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
			return state / 4_294_967_296;
		};
		let insufficient = 0;
		for (let run = 0; run < 400; run += 1) {
			const free: Record<string, Sides> = {};
			const unknown: Record<string, Sides> = {};
			const obligations: ReplacementObligation[] = [];
			for (let offset = 0; offset < 70; offset += 1) {
				const on = day("2026-02-01").add({ days: offset });
				const sides = [next() < 0.2 ? 11 : 7, next() < 0.1 ? "?" : 8] as const;
				if (on.dayOfWeek === 7) {
					if (next() < 0.7) obligations.push(sunday(on.toString()));
				} else if (next() < 0.15) free[on.toString()] = sides;
				else if (offset > 40 && next() < 0.1) unknown[on.toString()] = sides;
			}
			for (const judged of judge(obligations, roster({ free, unknown }))) {
				if (judged.outcome === "adjacent") expect(judged.replaced).toBe("replaced");
				if (judged.replaced === "missing") expect(judged.outcome).toBe("insufficient");
				if (judged.replaced === "replaced" && judged.outcome === "insufficient") insufficient += 1;
			}
		}
		expect(insufficient).toBeGreaterThan(20);
	});

	it("settles only what worked days before the days read cannot change", () => {
		const before = {
			day: day("2026-03-01"),
			obligations: [sunday("2026-02-22"), sunday("2026-02-15")],
		};
		const settled = (free: Readonly<Record<string, Sides>>) => {
			const read = {
				obligations: [sunday("2026-03-15")],
				...roster({ free, from: "2026-03-01" }),
				unreadBefore: before,
			};
			return judgeReplacementRest({
				...read,
				replaced: judgeReplacementDays(read),
				requiredOn: () => 660,
			}).map(({ outcome, outcomeSettled }) => [outcome, outcomeSettled]);
		};
		// The Sunday before could have taken the only day with rest.
		expect(settled({ "2026-03-03": [7, 12], "2026-03-10": [7, 8] })).toEqual([["adjacent", false]]);
		expect(settled({ "2026-03-03": [7, 8], "2026-03-10": [7, 12] })).toEqual([["adjacent", true]]);
		// None anywhere, whatever was worked.
		expect(settled({ "2026-03-03": [7, 8], "2026-03-10": [7, 8] })).toEqual([
			["insufficient", true],
		]);
	});
});
