import { describe, expect, it } from "vitest";
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { SundayRestDayStatus } from "./days";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementJudgement,
	type ReplacementObligation,
} from "./replacement";

const day = parsePlainDate;

/**
 * A calendar where every listed day has `status` (`free` unless listed in `worked` or `unknown`)
 * and every day outside `[from, until)` has no data. Holidays and absences as listed.
 */
function calendar(input: {
	readonly from: string;
	readonly until: string;
	readonly free?: readonly string[];
	readonly unknown?: readonly string[];
	/** Every other day in range is worked unless `freeByDefault`. */
	readonly freeByDefault?: boolean;
	readonly publicHolidays?: readonly string[];
	readonly absent?: readonly string[];
	readonly notEmployed?: readonly string[];
}): (on: PlainDate) => ReplacementDayFacts | null {
	const free = new Set(input.free);
	const unknown = new Set(input.unknown);
	const holidays = new Set(input.publicHolidays);
	const absent = new Set(input.absent);
	const notEmployed = new Set(input.notEmployed);
	return (on) => {
		const key = on.toString();
		if (key < input.from || key >= input.until) return null;
		const status: SundayRestDayStatus = free.has(key)
			? "free"
			: unknown.has(key)
				? "unknown"
				: input.freeByDefault
					? "free"
					: "worked";
		return {
			status,
			publicHoliday: holidays.has(key),
			absent: absent.has(key),
			employed: !notEmployed.has(key),
		};
	};
}

const sunday = (worked: string): ReplacementObligation => ({
	worked: day(worked),
	rule: "sunday",
	windowDays: 14,
});
const holiday = (worked: string): ReplacementObligation => ({
	worked: day(worked),
	rule: "holiday",
	windowDays: 56,
});

// Deterministic pseudo-random rosters (mulberry32).
const random = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Every Sunday of the 13 days and, given a holiday window, every Werktag of it before `from`. */
const everyDayBefore = (
	from: string,
	holidayWindowDays = 0,
): { day: PlainDate; obligations: ReplacementObligation[] } => {
	const obligations: ReplacementObligation[] = [];
	for (let back = 1; back < Math.max(14, holidayWindowDays); back += 1) {
		const worked = day(from).subtract({ days: back });
		if (worked.dayOfWeek === 7) {
			if (back < 14) obligations.push(sunday(worked.toString()));
		} else if (back < holidayWindowDays) {
			obligations.push({ worked, rule: "holiday", windowDays: holidayWindowDays });
		}
	}
	return { day: day(from), obligations };
};

/** Rosters compared with the whole history. */
const SEEDS = Number(process.env.SUNDAY_REST_FUZZ_SEEDS ?? 120);

const WIDE = { from: "2025-01-01", until: "2028-01-01" };

describe("judgeReplacementDays", () => {
	// Sunday 2026-03-08: a 14-day window holds the worked day and a replacement day at most 13 days
	// before or after it.
	it("replaces a worked Sunday with a free Werktag 13 days after it, not 14", () => {
		const [inside] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-21"] }),
		});
		expect(inside).toMatchObject({ outcome: "replaced" });
		expect(inside?.replacement?.toString()).toBe("2026-03-21");

		// 14 days on is a free Sunday (no Werktag), 15 days on is outside the window.
		const [outside] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-22", "2026-03-23"] }),
		});
		expect(outside).toMatchObject({ outcome: "missing", replacement: null });
	});

	it("replaces a worked Sunday with a free Werktag 13 days before it, not 14", () => {
		const [inside] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-02-23"] }),
		});
		expect(inside?.replacement?.toString()).toBe("2026-02-23");

		const [outside] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-02-22", "2026-02-21"] }),
		});
		expect(outside?.outcome).toBe("missing");
	});

	// A holiday on Wednesday 2026-06-03.
	it("replaces a worked Werktag holiday 55 days either side, not 56", () => {
		for (const free of ["2026-07-28", "2026-04-09"]) {
			const [inside] = judgeReplacementDays({
				obligations: [holiday("2026-06-03")],
				dayOn: calendar({ ...WIDE, free: [free] }),
			});
			expect(inside?.replacement?.toString()).toBe(free);
		}
		const [outside] = judgeReplacementDays({
			obligations: [holiday("2026-06-03")],
			dayOn: calendar({ ...WIDE, free: ["2026-07-29", "2026-04-08"] }),
		});
		expect(outside?.outcome).toBe("missing");
	});

	it("reaches across New Year in both directions", () => {
		// Sunday 2026-12-27 → Saturday 2027-01-09 is 13 days on, Monday 2027-01-11 is 15.
		expect(
			judgeReplacementDays({
				obligations: [sunday("2026-12-27")],
				dayOn: calendar({ ...WIDE, free: ["2027-01-09"] }),
			})[0]?.outcome,
		).toBe("replaced");
		expect(
			judgeReplacementDays({
				obligations: [sunday("2026-12-27")],
				dayOn: calendar({ ...WIDE, free: ["2027-01-11"] }),
			})[0]?.outcome,
		).toBe("missing");
		// New Year's Day 2027 (a Friday) → Saturday 2026-11-07 is 55 days before, Friday the 6th 56.
		expect(
			judgeReplacementDays({
				obligations: [holiday("2027-01-01")],
				dayOn: calendar({ ...WIDE, free: ["2026-11-07"] }),
			})[0]?.outcome,
		).toBe("replaced");
		expect(
			judgeReplacementDays({
				obligations: [holiday("2027-01-01")],
				dayOn: calendar({ ...WIDE, free: ["2026-11-06"] }),
			})[0]?.outcome,
		).toBe("missing");
		// Werktag holiday 2026-12-08 (a Tuesday) → Monday 2027-02-01 is 55 days on, Tuesday the 2nd 56.
		expect(
			judgeReplacementDays({
				obligations: [holiday("2026-12-08")],
				dayOn: calendar({ ...WIDE, free: ["2027-02-01"] }),
			})[0]?.outcome,
		).toBe("replaced");
		expect(
			judgeReplacementDays({
				obligations: [holiday("2026-12-08")],
				dayOn: calendar({ ...WIDE, free: ["2027-02-02"] }),
			})[0]?.outcome,
		).toBe("missing");
	});

	it("gives each worked Sunday its own replacement day: two competing for one day leave one missing", () => {
		// Sundays 2026-03-08 and 2026-03-15, Wednesday 2026-03-11 the only free day of both windows.
		const judged = judgeReplacementDays({
			obligations: [sunday("2026-03-08"), sunday("2026-03-15")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-11"] }),
		});
		expect(judged.map((judgement) => judgement.outcome).toSorted()).toEqual([
			"missing",
			"replaced",
		]);
	});

	it("honors a valid allocation across overlapping windows", () => {
		// Sunday 2026-03-15 reaches back to Monday 2026-03-02 and on to Saturday the 28th; Sunday
		// 2026-03-08 reaches 2026-02-23 … 2026-03-21. Free: Tuesday the 3rd (both) and Friday the 27th
		// (only the 15th). Taking the 3rd for the 15th would leave the 8th without a day.
		const judged = judgeReplacementDays({
			obligations: [sunday("2026-03-15"), sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-03", "2026-03-27"] }),
		});
		expect(judged.map((judgement) => judgement.replacement?.toString())).toEqual([
			"2026-03-27",
			"2026-03-03",
		]);

		// A holiday's long window yields the day a Sunday's short window needs.
		const mixed = judgeReplacementDays({
			obligations: [holiday("2026-03-04"), sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-10", "2026-04-20"] }),
		});
		expect(mixed.map((judgement) => judgement.replacement?.toString())).toEqual([
			"2026-04-20",
			"2026-03-10",
		]);
	});

	it("never takes a Sunday, a public holiday, an absence or a day outside the employment", () => {
		const dayOn = calendar({
			...WIDE,
			// Sunday 2026-03-15 free, Monday the 9th a public holiday, Tuesday the 10th vacation,
			// Wednesday the 11th after the employment ended.
			free: ["2026-03-15", "2026-03-09", "2026-03-10", "2026-03-11"],
			publicHolidays: ["2026-03-09"],
			absent: ["2026-03-10"],
			notEmployed: ["2026-03-11"],
		});
		expect(judgeReplacementDays({ obligations: [sunday("2026-03-08")], dayOn })[0]).toMatchObject({
			outcome: "missing",
		});
	});

	it("never takes a day nothing is known about", () => {
		const [judged] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ from: "2026-03-08", until: "2026-03-09", freeByDefault: true }),
		});
		expect(judged?.outcome).toBe("missing");
	});

	it("is provisional while an unknown day could still replace it, with the dates it knows", () => {
		// No roster from Monday 2026-03-16 on: the window reaches Saturday the 21st.
		const [provisional] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({
				...WIDE,
				unknown: ["2026-03-16", "2026-03-17", "2026-03-18", "2026-03-19", "2026-03-20"],
			}),
		});
		expect(provisional).toMatchObject({
			outcome: "provisional",
			replacement: null,
			window: { start: "2026-02-23", endExclusive: "2026-03-22" },
			evidence: { start: "2026-02-23", endExclusive: "2026-03-16" },
		});

		// A known free day replaces it whatever the unknown days hold.
		const [replaced] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({ ...WIDE, free: ["2026-03-12"], unknown: ["2026-03-16"] }),
		});
		expect(replaced).toMatchObject({ outcome: "replaced" });
		expect(replaced?.replacement?.toString()).toBe("2026-03-12");
	});

	it("knows its whole window when the unknown days could never replace it", () => {
		// No roster from Monday 2026-03-16, but vacation covers those days.
		const [missing] = judgeReplacementDays({
			obligations: [sunday("2026-03-08")],
			dayOn: calendar({
				...WIDE,
				unknown: ["2026-03-16", "2026-03-17"],
				absent: ["2026-03-16", "2026-03-17"],
			}),
		});
		expect(missing).toMatchObject({
			outcome: "missing",
			evidence: { start: "2026-02-23", endExclusive: "2026-03-22" },
		});
	});

	it("is missing, not provisional, when the unknown days could only replace another worked day", () => {
		// Both Sundays' windows hold only unknown Saturday 2026-03-21 and no known free day.
		const judged = judgeReplacementDays({
			obligations: [sunday("2026-03-08"), sunday("2026-03-15")],
			dayOn: calendar({ ...WIDE, unknown: ["2026-03-21"] }),
		});
		expect(judged.map((judgement) => judgement.outcome).toSorted()).toEqual([
			"missing",
			"provisional",
		]);
	});

	it("names the roster a competing worked day waits for when its own window has none missing", () => {
		// Worked every day 2026-11-23 … 2026-12-27 except Wednesday 2026-12-02; no roster Thursday
		// 2026-11-26 to Saturday the 28th. Sunday 2026-12-06 (window 2026-11-23 … 2026-12-19) takes the
		// 2nd and leaves Sunday 2026-12-13 (2026-11-30 … 2026-12-26) none, unless it moves to one of
		// those three days.
		const judged = judgeReplacementDays({
			obligations: [sunday("2026-12-06"), sunday("2026-12-13")],
			dayOn: calendar({
				...WIDE,
				free: ["2026-12-02"],
				unknown: ["2026-11-26", "2026-11-27", "2026-11-28"],
			}),
		});
		expect(judged).toMatchObject([
			{ outcome: "replaced" },
			{
				outcome: "provisional",
				window: { start: "2026-11-30", endExclusive: "2026-12-27" },
				evidence: { start: "2026-11-23", endExclusive: "2026-11-26" },
			},
		]);
	});

	it("rests on a day without a roster whatever worked days that may be replaced before the days read", () => {
		// Read from 2026-03-02: Sunday the 8th may be replaced before it, Sunday the 15th may not.
		const judged = judgeReplacementDays({
			obligations: [sunday("2026-03-08"), sunday("2026-03-15")],
			dayOn: calendar({ from: "2026-03-02", until: "2026-06-01", unknown: ["2026-03-20"] }),
			unreadBefore: everyDayBefore("2026-03-02"),
		});
		expect(judged[1]).toMatchObject({
			outcome: "provisional",
			evidence: { start: "2026-03-02", endExclusive: "2026-03-20" },
		});
	});

	it("rests on the first day without a roster that can still change the result", () => {
		let provisional = 0;
		let outside = 0;
		for (let seed = 1; seed <= 60; seed += 1) {
			const next = random(seed);
			const obligations: ReplacementObligation[] = [];
			for (let on = day("2026-03-01"); on.month <= 4; on = on.add({ days: 7 })) {
				if (next() < 0.7) obligations.push(sunday(on.toString()));
			}
			if (next() < 0.5) {
				// A holiday's window, shortened so that few days stay enough to compete for.
				obligations.push({ worked: day("2026-04-06"), rule: "holiday", windowDays: 24 });
			}
			const free: string[] = [];
			const unknown: string[] = [];
			for (let on = day("2026-02-16"); on.toString() < "2026-05-16"; on = on.add({ days: 1 })) {
				if (on.dayOfWeek === 7) continue;
				const draw = next();
				if (draw < 0.06) free.push(on.toString());
				else if (draw < 0.14 && unknown.length < 6) unknown.push(on.toString());
			}
			const judge = (also: readonly string[], open: readonly string[]) =>
				judgeReplacementDays({
					obligations,
					dayOn: calendar({ ...WIDE, free: [...free, ...also], unknown: open }),
				});
			// Whether each worked day is replaced, for every way the roster may still turn out.
			const replaced = Array.from({ length: 2 ** unknown.length }, (_, rosters) =>
				judge(
					unknown.filter((_, bit) => rosters & (1 << bit)),
					[],
				).map(({ outcome }) => outcome === "replaced"),
			);
			for (const [index, judgement] of judge([], unknown).entries()) {
				if (judgement.outcome !== "provisional") {
					// Definite: no roster changes it, and it knows its whole window.
					expect(new Set(replaced.map((outcomes) => outcomes[index])).size).toBe(1);
					expect(judgement.evidence).toEqual(judgement.window);
					continue;
				}
				provisional += 1;
				const decisive = unknown.find((_, bit) =>
					replaced.some(
						(outcomes, rosters) => outcomes[index] !== replaced[rosters | (1 << bit)]?.[index],
					),
				);
				expect(judgement.evidence.endExclusive).toBe(decisive);
				expect(judgement.evidence.start <= judgement.evidence.endExclusive).toBe(true);
				if (judgement.evidence.endExclusive < judgement.window.start) outside += 1;
			}
		}
		// Both happen often enough for the comparison to mean something.
		expect(provisional).toBeGreaterThan(50);
		expect(outside).toBeGreaterThan(2);
	});

	// 23 Sundays 2026-06-28 … 2026-11-29 worked, the 22 Mondays after the first 22 free: the Sundays
	// each take one and the last finds none.
	const chain = (from: string) => {
		const obligations: ReplacementObligation[] = [];
		const free: string[] = [];
		for (
			let worked = day("2026-06-28");
			worked.toString() <= "2026-11-29";
			worked = worked.add({ days: 7 })
		) {
			if (worked.toString() >= from) obligations.push(sunday(worked.toString()));
			if (worked.toString() < "2026-11-29") free.push(worked.add({ days: 1 }).toString());
		}
		return judgeReplacementDays({
			obligations,
			dayOn: calendar({ from, until: "2028-01-01", free }),
			unreadBefore: everyDayBefore(from, 56),
		}).at(-1);
	};

	it("settles no outcome that worked days before the days read could still change", () => {
		expect(chain("2026-06-01")).toMatchObject({ outcome: "missing" });
		// Without the first Sunday every later one takes an earlier Monday: nothing is missing, but
		// one unread worked day would change it.
		expect(chain("2026-07-01")).toMatchObject({ outcome: "replaced", settled: false });
	});

	// Sundays 2026-02-22, 2026-03-08 and 2026-03-15 worked, Tuesday 2026-03-03 the only known free
	// day, no roster Friday 2026-03-20 and Tuesday the 24th.
	const competing = (from: string, free: readonly string[] = ["2026-03-03"]) =>
		judgeReplacementDays({
			obligations: ["2026-02-22", "2026-03-08", "2026-03-15"]
				.filter((worked) => worked >= from)
				.map(sunday),
			dayOn: calendar({ from, until: "2026-06-01", free, unknown: ["2026-03-20", "2026-03-24"] }),
			unreadBefore: everyDayBefore(from),
		}).at(-1);

	it("settles no date it rests on that worked days before the days read could still change", () => {
		// The 22nd takes the 3rd, the 8th the 20th whenever that is free: only the 24th is left for
		// the 15th.
		expect(competing("2026-01-01")).toMatchObject({
			outcome: "provisional",
			settled: true,
			evidence: { start: "2026-03-02", endExclusive: "2026-03-24" },
		});
		// Without the 22nd the 8th takes the 3rd, and the 20th would replace the 15th.
		expect(competing("2026-02-23")).toMatchObject({ outcome: "provisional", settled: false });
	});

	it("settles no date a worked day not read could take first", () => {
		// Sunday 2026-03-15 (window 2026-03-02 … 28), no roster Friday the 6th and Tuesday the 24th.
		const judge = (from: string, worked: readonly string[], unknown: readonly string[]) =>
			judgeReplacementDays({
				obligations: worked.map(sunday),
				dayOn: calendar({ from, until: "2026-06-01", unknown }),
				unreadBefore: everyDayBefore(from),
			}).at(-1);
		const both = ["2026-03-06", "2026-03-24"];
		// The unread 22nd of February reaches Saturday the 7th and takes the 6th whenever that is free.
		expect(judge("2026-01-01", ["2026-02-22", "2026-03-15"], both)).toMatchObject({
			settled: true,
			evidence: { endExclusive: "2026-03-24" },
		});
		expect(judge("2026-02-23", ["2026-03-15"], both)).toMatchObject({ settled: false });

		// Sunday the 8th may be replaced before the days read, or take the 20th whenever that is free.
		const later = ["2026-03-20", "2026-03-24"];
		expect(judge("2026-01-01", ["2026-03-08", "2026-03-15"], later)).toMatchObject({
			settled: true,
			evidence: { endExclusive: "2026-03-24" },
		});
		expect(judge("2026-02-24", ["2026-03-08", "2026-03-15"], later)).toMatchObject({
			settled: false,
		});
	});

	it("settles the date it rests on once a worked day competing for it has a day to spare", () => {
		// Sundays 2026-03-08 (window to Saturday the 21st) and 2026-03-29 (from Monday the 16th) worked,
		// no roster Friday 2026-03-20 and Tuesday the 24th. Whichever known day the unread worked days,
		// which reach Saturday the 7th, leave the 8th, it never needs the 20th.
		const judge = (free: readonly string[]) =>
			judgeReplacementDays({
				obligations: [sunday("2026-03-08"), sunday("2026-03-29")],
				dayOn: calendar({
					from: "2026-02-23",
					until: "2026-06-01",
					free,
					unknown: ["2026-03-20", "2026-03-24"],
				}),
				unreadBefore: everyDayBefore("2026-02-23"),
			})[1];
		expect(judge(["2026-03-03", "2026-03-09", "2026-03-10"])).toMatchObject({
			outcome: "provisional",
			settled: true,
			evidence: { start: "2026-03-16", endExclusive: "2026-03-20" },
		});
		// Left without a known day it would take the 20th whenever that is free.
		expect(judge(["2026-03-03"])).toMatchObject({ outcome: "provisional", settled: false });
	});

	it("settles an outcome once days to spare absorb whatever was worked before", () => {
		// Every Sunday of 2026 worked, every Monday and Wednesday free.
		const obligations: ReplacementObligation[] = [];
		const free: string[] = [];
		for (let worked = day("2026-01-04"); worked.year === 2026; worked = worked.add({ days: 7 })) {
			obligations.push(sunday(worked.toString()));
			free.push(worked.add({ days: 1 }).toString(), worked.add({ days: 3 }).toString());
		}
		const judged = judgeReplacementDays({
			obligations,
			dayOn: calendar({ from: "2026-01-01", until: "2027-03-01", free }),
			unreadBefore: everyDayBefore("2026-01-01", 56),
		});
		expect(judged.at(0)?.settled).toBe(false);
		expect(judged.at(-1)).toMatchObject({ outcome: "replaced", settled: true });

		// Nothing free anywhere: missing whatever was worked before, also right after the days read.
		expect(
			judgeReplacementDays({
				obligations: [sunday("2026-02-01")],
				dayOn: calendar({ from: "2026-01-01", until: "2027-03-01" }),
				unreadBefore: everyDayBefore("2026-01-01", 56),
			})[0],
		).toMatchObject({ outcome: "missing", settled: true });
	});

	// Every Sunday worked from 2026-06-14, every Monday free: as many days as worked days, none to
	// spare. Judged from Monday 2026-06-01, where the first window starts.
	const weekly = (free = (worked: PlainDate) => [worked.add({ days: 1 })]) => {
		const from = "2026-06-01";
		const obligations: ReplacementObligation[] = [];
		const days: string[] = [];
		for (let worked = day("2026-01-04"); worked.year === 2026; worked = worked.add({ days: 7 })) {
			if (worked.toString() >= "2026-06-14") obligations.push(sunday(worked.toString()));
			days.push(...free(worked).map(String));
		}
		return { obligations, dayOn: calendar({ from, until: "2027-03-01", free: days }) };
	};

	it("settles that a worked day is replaced, not by which day, when a later day does either way", () => {
		const judged = judgeReplacementDays({
			...weekly(),
			unreadBefore: everyDayBefore("2026-06-01"),
		}).find(({ worked }) => worked.toString() === "2026-11-01");
		// The worked Sundays not read move every later one two Mondays on.
		expect(judged).toMatchObject({ outcome: "replaced", settled: false, outcomeSettled: true });
	});

	it("settles the day too once nothing was worked before the days read", () => {
		const judged = judgeReplacementDays({
			...weekly(),
			unreadBefore: { day: day("2026-06-01"), obligations: [] },
		});
		for (const judgement of judged) {
			expect(judgement).toMatchObject({ settled: true, outcomeSettled: true });
		}
	});

	it("leaves every day to the days read but the one a worked day not read can take", () => {
		// Monday and Wednesday free. Easter Monday, before the days read, has a window of a year: it can
		// reach every day, but it takes one, after every worked day whose window ends before.
		const twice = (worked: PlainDate) => [worked.add({ days: 1 }), worked.add({ days: 3 })];
		const judged = judgeReplacementDays({
			...weekly(twice),
			unreadBefore: {
				day: day("2026-06-01"),
				obligations: [{ worked: day("2026-04-06"), rule: "holiday", windowDays: 366 }],
			},
		});
		expect(judged).toHaveLength(29);
		for (const judgement of judged) {
			expect(judgement).toMatchObject({ outcome: "replaced", settled: true });
		}
	});

	it("settles what a provisional worked day rests on where a missing one before it took every day", () => {
		// One free Werktag a week, Monday, every Sunday and the holidays worked until no roster from
		// Wednesday 2026-11-18 on: more worked days than days, so the chain behind the last of them never
		// ends. Nothing before the Sunday of 2026-06-28, which finds no day at all, reaches past it.
		const holidays = [
			"2026-01-01",
			"2026-04-06",
			"2026-05-01",
			"2026-05-14",
			"2026-05-25",
			"2026-10-03",
		];
		const judge = (from: string) => {
			const obligations: ReplacementObligation[] = [];
			const unread: ReplacementObligation[] = [];
			const free: string[] = [];
			const unknown: string[] = [];
			for (let on = day("2024-01-01"); on.year < 2027; on = on.add({ days: 1 })) {
				const key = on.toString();
				if (on.dayOfWeek === 1 && key < "2026-11-18") free.push(key);
				if (key >= "2026-11-18") unknown.push(key);
				const worked =
					on.dayOfWeek === 7 ? sunday(key) : holidays.includes(key) ? holiday(key) : null;
				if (worked && key < "2026-11-18") (key < from ? unread : obligations).push(worked);
			}
			const dayOn = calendar({
				from,
				until: "2027-03-01",
				free,
				unknown,
				publicHolidays: holidays,
			});
			return judgeReplacementDays({
				obligations,
				dayOn,
				unreadBefore: { day: day(from), obligations: unread },
			});
		};
		const provisional = judge("2026-01-01").filter(({ outcome }) => outcome === "provisional");
		expect(provisional.length).toBeGreaterThan(0);
		for (const judgement of provisional) expect(judgement).toMatchObject({ settled: true });
		expect(provisional.map(({ worked, evidence }) => [worked.toString(), evidence])).toEqual(
			judge("2024-01-01")
				.filter(({ outcome }) => outcome === "provisional")
				.map(({ worked, evidence }) => [worked.toString(), evidence]),
		);
	});

	it("settles that a worked day is replaced when its window only starts before the days read", () => {
		// A holiday on Wednesday 2026-06-03, the days from Monday the 1st read.
		const judge = (free: readonly string[]) =>
			judgeReplacementDays({
				obligations: [holiday("2026-06-03")],
				dayOn: calendar({ from: "2026-06-01", until: "2027-01-01", free }),
				unreadBefore: everyDayBefore("2026-06-01"),
			})[0];
		// Sunday the 31st of May, not read, may take one of them.
		expect(judge(["2026-06-08", "2026-06-09"])).toMatchObject({
			outcome: "replaced",
			settled: false,
			outcomeSettled: true,
		});
		expect(judge(["2026-06-08"])).toMatchObject({ outcomeSettled: false });
		expect(judge([])).toMatchObject({ outcomeSettled: false });
	});

	it("judges every worked day as the whole history does wherever it is settled", () => {
		const outcomeOf = ({ outcome, evidence }: ReplacementJudgement) => [outcome, evidence];
		const comparable = (judgement: ReplacementJudgement) => [
			...outcomeOf(judgement),
			judgement.replacement?.toString() ?? null,
		];
		let settled = 0;
		let settledProvisional = 0;
		let onlyOutcome = 0;
		let unsettled = 0;
		for (let seed = 1; seed <= SEEDS; seed += 1) {
			const next = random(seed);
			// Half of them scarce: about one free Werktag a week, nearly every Sunday worked.
			const scarce = seed % 2 === 0;
			const freeShare = scarce ? 0.15 + next() * 0.07 : 0.05 + next() * 0.3;
			const sundayShare = scarce ? 0.85 + next() * 0.15 : 0.4 + next() * 0.6;
			// Some without a roster on days all along, so worked days compete for unknown days far back.
			const gapShare = seed % 5 === 3 ? next() : 0;
			// A third of them with the statute's holiday window, the others with their own, changing
			// once, or with holidays of any window.
			const longest = seed % 7 === 5 ? 40 : 366;
			const ownDays = () => 2 + Math.floor(next() * (longest - 1));
			const own = [56, 56, ownDays(), ownDays()];
			const windowDaysOn = (on: string) =>
				seed % 3 === 0
					? 56
					: seed % 3 === 1
						? (own[on < "2026-04-01" ? 2 : 3] as number)
						: (own[Math.floor(next() * 4)] as number);
			const obligations: ReplacementObligation[] = [];
			// Days that could have been worked but were not.
			const others: ReplacementObligation[] = [];
			const free: string[] = [];
			const unknown: string[] = [];
			for (let on = day("2025-03-01"); on.year < 2027; on = on.add({ days: 1 })) {
				const key = on.toString();
				const isHoliday = on.dayOfWeek !== 7 && next() < 0.03;
				if (on.dayOfWeek === 7) (next() < sundayShare ? obligations : others).push(sunday(key));
				else if (isHoliday) {
					(next() < 0.7 ? obligations : others).push({
						worked: on,
						rule: "holiday",
						windowDays: windowDaysOn(key),
					});
				} else if (next() < freeShare) {
					(key >= "2026-11-01" || next() < gapShare ? unknown : free).push(key);
				}
			}
			const days = { free, unknown, until: "2028-03-01" };
			const whole = new Map(
				judgeReplacementDays({ obligations, dayOn: calendar({ ...days, from: "2024-01-01" }) }).map(
					(judgement) => [judgement.worked.toString(), judgement],
				),
			);
			const wholeOf = ({ worked }: ReplacementJudgement) =>
				whole.get(worked.toString()) as ReplacementJudgement;
			for (const from of ["2025-12-01", "2026-03-11", "2026-06-07", "2026-08-16"]) {
				const before = ({ worked }: ReplacementObligation) => worked.toString() < from;
				for (const judgement of judgeReplacementDays({
					obligations: obligations.filter((obligation) => !before(obligation)),
					dayOn: calendar({ ...days, from }),
					unreadBefore: {
						day: day(from),
						obligations: [...obligations, ...others].filter(before),
					},
				})) {
					if (judgement.settled) {
						settled += 1;
						if (judgement.outcome === "provisional") settledProvisional += 1;
						expect(judgement.outcomeSettled).toBe(true);
						expect(comparable(judgement)).toEqual(comparable(wholeOf(judgement)));
					} else if (judgement.outcomeSettled) onlyOutcome += 1;
					else unsettled += 1;
					if (judgement.outcomeSettled) {
						expect(outcomeOf(judgement)).toEqual(outcomeOf(wholeOf(judgement)));
					}
				}
			}
			// Worked days whose window ends later never take a day from an earlier one's.
			const until = "2026-12-07";
			for (const judgement of judgeReplacementDays({
				obligations: obligations.filter(
					({ worked, windowDays }) => worked.add({ days: windowDays }).toString() <= until,
				),
				dayOn: calendar({ ...days, from: "2024-01-01", until }),
			})) {
				expect(comparable(judgement)).toEqual(comparable(wholeOf(judgement)));
			}
		}
		// All happen often enough for the comparison to mean something.
		expect(settled).toBeGreaterThan(1000);
		expect(settledProvisional).toBeGreaterThan(200);
		expect(onlyOutcome).toBeGreaterThan(1000);
		expect(unsettled).toBeGreaterThan(1000);
	});

	it("asks about each day of a year of weekly Sundays and holidays once", () => {
		const obligations: ReplacementObligation[] = [];
		for (let worked = day("2026-01-04"); worked.year === 2026; worked = worked.add({ days: 7 })) {
			obligations.push(sunday(worked.toString()));
		}
		for (const date of ["2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03"]) {
			obligations.push(holiday(date));
		}
		const dayOn = calendar({ from: "2025-11-01", until: "2027-03-01", unknown: [] });
		const asked = new Map<string, number>();
		judgeReplacementDays({
			obligations,
			dayOn: (on) => {
				asked.set(on.toString(), (asked.get(on.toString()) ?? 0) + 1);
				return dayOn(on);
			},
			unreadBefore: everyDayBefore("2025-11-01", 56),
		});
		// 2025-12-22 (13 days before the first Sunday) … 2027-01-09 (13 after the last).
		expect(asked.size).toBe(384);
		expect([...asked.values()].every((times) => times === 1)).toBe(true);
	});
});
