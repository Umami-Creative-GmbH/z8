import { describe, expect, it } from "vitest";
import { type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { SundayRestDayStatus } from "./days";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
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

	it("judges a year of weekly Sundays and holidays quickly", () => {
		const obligations: ReplacementObligation[] = [];
		for (let worked = day("2026-01-04"); worked.year === 2026; worked = worked.add({ days: 7 })) {
			obligations.push(sunday(worked.toString()));
		}
		for (const date of ["2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03"]) {
			obligations.push(holiday(date));
		}
		const dayOn = calendar({ from: "2025-11-01", until: "2027-03-01", unknown: [] });
		let best = Number.POSITIVE_INFINITY;
		for (let run = 0; run < 3; run += 1) {
			const started = performance.now();
			judgeReplacementDays({ obligations, dayOn });
			best = Math.min(best, performance.now() - started);
		}
		expect(best).toBeLessThan(50);
	});
});
