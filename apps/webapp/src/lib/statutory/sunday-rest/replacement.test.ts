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
			unreadBefore: { day: day("2026-03-02"), windowDays: 14 },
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
			unreadBefore: { day: day(from), windowDays: 56 },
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
			unreadBefore: { day: day(from), windowDays: 14 },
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
				unreadBefore: { day: day(from), windowDays: 14 },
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
				unreadBefore: { day: day("2026-02-23"), windowDays: 14 },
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
			unreadBefore: { day: day("2026-01-01"), windowDays: 56 },
		});
		expect(judged.at(0)?.settled).toBe(false);
		expect(judged.at(-1)).toMatchObject({ outcome: "replaced", settled: true });

		// Nothing free anywhere: missing whatever was worked before, also right after the days read.
		expect(
			judgeReplacementDays({
				obligations: [sunday("2026-02-01")],
				dayOn: calendar({ from: "2026-01-01", until: "2027-03-01" }),
				unreadBefore: { day: day("2026-01-01"), windowDays: 56 },
			})[0],
		).toMatchObject({ outcome: "missing", settled: true });
	});

	it("judges every worked day as the whole history does wherever it is settled", () => {
		const comparable = ({ outcome, replacement, evidence }: ReplacementJudgement) => [
			outcome,
			replacement?.toString() ?? null,
			evidence,
		];
		let settled = 0;
		let settledProvisional = 0;
		let unsettled = 0;
		for (let seed = 1; seed <= 120; seed += 1) {
			const next = random(seed);
			// Half of them scarce: about one free Werktag a week, nearly every Sunday worked.
			const scarce = seed % 2 === 0;
			const freeShare = scarce ? 0.15 + next() * 0.07 : 0.05 + next() * 0.3;
			const sundayShare = scarce ? 0.85 + next() * 0.15 : 0.4 + next() * 0.6;
			const obligations: ReplacementObligation[] = [];
			const free: string[] = [];
			const unknown: string[] = [];
			for (let on = day("2025-09-01"); on.year < 2027; on = on.add({ days: 1 })) {
				if (on.dayOfWeek === 7) {
					if (next() < sundayShare) obligations.push(sunday(on.toString()));
				} else if (next() < 0.03) {
					obligations.push(holiday(on.toString()));
				} else if (next() < freeShare) {
					(on.toString() < "2026-11-01" ? free : unknown).push(on.toString());
				}
			}
			const days = { free, unknown, until: "2027-03-01" };
			const whole = new Map(
				judgeReplacementDays({ obligations, dayOn: calendar({ ...days, from: "2025-01-01" }) }).map(
					(judgement) => [judgement.worked.toString(), comparable(judgement)],
				),
			);
			for (const from of ["2025-12-01", "2026-03-11", "2026-06-07", "2026-08-16"]) {
				for (const judgement of judgeReplacementDays({
					obligations: obligations.filter(({ worked }) => worked.toString() >= from),
					dayOn: calendar({ ...days, from }),
					unreadBefore: { day: day(from), windowDays: 56 },
				})) {
					if (!judgement.settled) {
						unsettled += 1;
						continue;
					}
					settled += 1;
					if (judgement.outcome === "provisional") settledProvisional += 1;
					expect(comparable(judgement)).toEqual(whole.get(judgement.worked.toString()));
				}
			}
			// Worked days whose window ends later never take a day from an earlier one's.
			const until = "2026-12-07";
			for (const judgement of judgeReplacementDays({
				obligations: obligations.filter(
					({ worked, windowDays }) => worked.add({ days: windowDays }).toString() <= until,
				),
				dayOn: calendar({ ...days, from: "2025-01-01", until }),
			})) {
				expect(comparable(judgement)).toEqual(whole.get(judgement.worked.toString()));
			}
		}
		// All happen often enough for the comparison to mean something.
		expect(settled).toBeGreaterThan(1000);
		expect(settledProvisional).toBeGreaterThan(200);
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
			unreadBefore: { day: day("2025-11-01"), windowDays: 56 },
		});
		// 2025-12-22 (13 days before the first Sunday) … 2027-01-09 (13 after the last).
		expect(asked.size).toBe(384);
		expect([...asked.values()].every((times) => times === 1)).toBe(true);
	});
});
