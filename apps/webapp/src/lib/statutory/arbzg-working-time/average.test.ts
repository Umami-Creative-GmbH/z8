import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { type ArbzgWorkingTimeDay, judgeArbzgWorkingTimeWindow } from "./average";

/** ISO week 2026-W48: Monday 23 November to Sunday 29 November 2026. */
const WEEK = Temporal.PlainDate.from("2026-11-23");
/** The 24-week window ending on that Sunday starts on Monday 15 June 2026. */
const WINDOW_START = "2026-06-15";
const WINDOW_END = "2026-11-29";

type DayPattern = (date: Temporal.PlainDate) => Partial<ArbzgWorkingTimeDay>;

/** Facts for every day of the window: employed and in scope, `pattern` on top. */
function window(pattern: DayPattern) {
	const days = new Map<string, ArbzgWorkingTimeDay>();
	for (
		let day = Temporal.PlainDate.from(WINDOW_START);
		Temporal.PlainDate.compare(day, Temporal.PlainDate.from(WINDOW_END)) <= 0;
		day = day.add({ days: 1 })
	) {
		days.set(day.toString(), {
			date: day.toString(),
			employed: true,
			arbzgApplies: true,
			publicHoliday: false,
			approvedAbsence: "none",
			workedMinutes: 0,
			unresolvable: false,
			...pattern(day),
		});
	}
	return days;
}

function judge(days: ReadonlyMap<string, ArbzgWorkingTimeDay>) {
	return judgeArbzgWorkingTimeWindow({
		weekStart: WEEK,
		windowWeeks: 24,
		averageDailyMinutes: 480,
		rule: "standard",
		days,
	});
}

const weekdays =
	(minutes: number): DayPattern =>
	(date) => ({ workedMinutes: date.dayOfWeek <= 5 ? minutes : 0 });

describe("ArbZG working-time average (§ 3 ArbZG)", () => {
	it("exceeds the window when regular 10-hour weekdays average above 8 hours per Werktag", () => {
		const result = judge(window(weekdays(600)));

		expect(result).toMatchObject({
			status: "judged",
			subjectKey: "2026-W48",
			rule: "standard",
			windowWeeks: 24,
			windowStart: WINDOW_START,
			windowEnd: WINDOW_END,
			// 24 weeks × 5 days × 600 minutes.
			workedMinutes: 72_000,
			// 24 weeks × Monday–Saturday: free Saturdays are Werktage.
			eligibleDays: 144,
			limitMinutes: 69_120,
			exceeded: true,
		});
		if (result.status !== "judged") throw new Error("judged");
		expect(result.daysAboveAverage).toHaveLength(120);
		expect(result.daysAboveAverage[0]).toEqual({
			date: WINDOW_START,
			workedMinutes: 600,
			excessMinutes: 120,
		});
	});

	it("does not exceed the window at exactly 480 minutes per Werktag", () => {
		// 576 minutes on five weekdays is 2,880 a week: 480 × six Werktage.
		const result = judge(window(weekdays(576)));
		expect(result).toMatchObject({ workedMinutes: 69_120, limitMinutes: 69_120, exceeded: false });
	});

	it("exceeds the window by a single minute, without rounding", () => {
		const result = judge(
			window((date) => ({
				workedMinutes: date.dayOfWeek <= 5 ? 576 : 0,
				...(date.toString() === "2026-11-27" ? { workedMinutes: 577 } : {}),
			})),
		);
		expect(result).toMatchObject({ workedMinutes: 69_121, limitMinutes: 69_120, exceeded: true });
	});

	it("lets a 60-hour week compensated within the window pass", () => {
		const result = judge(
			window((date) => {
				const inLongWeek = date.toString() >= "2026-11-23";
				if (inLongWeek) return { workedMinutes: date.dayOfWeek <= 6 ? 600 : 0 };
				return { workedMinutes: date.dayOfWeek <= 5 ? 480 : 0 };
			}),
		);
		expect(result).toMatchObject({ workedMinutes: 3_600 + 23 * 2_400, exceeded: false });
		if (result.status !== "judged") throw new Error("judged");
		expect(result.daysAboveAverage.map((day) => day.date)).toEqual([
			"2026-11-23",
			"2026-11-24",
			"2026-11-25",
			"2026-11-26",
			"2026-11-27",
			"2026-11-28",
		]);
	});

	it("counts work on an assigned public holiday but not the holiday as a Werktag", () => {
		const unworked = judge(window((date) => ({ publicHoliday: date.toString() === "2026-10-03" })));
		const worked = judge(
			window((date) =>
				date.toString() === "2026-10-03" ? { publicHoliday: true, workedMinutes: 240 } : {},
			),
		);
		expect(unworked).toMatchObject({ workedMinutes: 0, eligibleDays: 143 });
		expect(worked).toMatchObject({ workedMinutes: 240, eligibleDays: 143 });
	});

	it("counts Sunday work in the worked minutes but never as a Werktag", () => {
		const result = judge(
			window((date) => ({ workedMinutes: date.toString() === "2026-11-29" ? 300 : 0 })),
		);
		expect(result).toMatchObject({ workedMinutes: 300, eligibleDays: 144 });
	});

	it("leaves approved full-day absences out of both totals", () => {
		// Two weeks of vacation in a 10-hour weekday pattern: 22 working weeks remain.
		const vacation = (date: Temporal.PlainDate) =>
			date.toString() >= "2026-08-03" && date.toString() <= "2026-08-16";
		const result = judge(
			window((date) =>
				vacation(date)
					? { approvedAbsence: "full_day" }
					: { workedMinutes: date.dayOfWeek <= 5 ? 600 : 0 },
			),
		);
		expect(result).toMatchObject({ workedMinutes: 22 * 3_000, eligibleDays: 22 * 6 });
	});

	it("leaves an approved full-day absence out of both totals even with completed work", () => {
		for (const workedMinutes of [5, 600]) {
			const result = judge(
				window((date) =>
					date.toString() === "2026-11-23" ? { approvedAbsence: "full_day", workedMinutes } : {},
				),
			);
			expect(result).toMatchObject({ workedMinutes: 0, eligibleDays: 143, limitMinutes: 68_640 });
			if (result.status !== "judged") throw new Error("judged");
			expect(result.daysAboveAverage).toEqual([]);
		}
	});

	it("counts a partial absence with completed work like any other day", () => {
		const result = judge(
			window((date) =>
				date.toString() === "2026-11-23"
					? { approvedAbsence: "partial_day", workedMinutes: 240 }
					: {},
			),
		);
		expect(result).toMatchObject({ workedMinutes: 240, eligibleDays: 144 });
	});

	it("counts a half-day absence without work as a Werktag with no worked minutes", () => {
		// Only an approved full-day absence is neutral: a half day off still leaves a Werktag.
		const result = judge(
			window((date) =>
				date.toString() === "2026-11-23"
					? { approvedAbsence: "partial_day" }
					: { workedMinutes: date.dayOfWeek <= 5 ? 576 : 0 },
			),
		);
		expect(result).toMatchObject({
			workedMinutes: 69_120 - 576,
			eligibleDays: 144,
			limitMinutes: 69_120,
			exceeded: false,
		});
	});

	it("leaves days after a departure and outside the ArbZG out of both totals", () => {
		const result = judge(
			window((date) => {
				// Employment ended on Wednesday of the judged week: three Werktage are left out.
				if (date.toString() >= "2026-11-26") return { employed: false, workedMinutes: 600 };
				if (date.toString() >= "2026-09-14" && date.toString() <= "2026-09-20") {
					return { arbzgApplies: false, workedMinutes: 600 };
				}
				return {};
			}),
		);
		expect(result).toMatchObject({ status: "judged", workedMinutes: 0, eligibleDays: 135 });
	});

	it("reports insufficient history when a gap between stints lies inside the window", () => {
		for (const [from, to] of [
			["2026-06-16", "2026-11-22"],
			["2026-09-09", "2026-09-09"],
			["2026-11-28", "2026-11-28"],
		] as const) {
			const result = judge(
				window((date) => ({
					employed: date.toString() < from || date.toString() > to,
					workedMinutes: date.dayOfWeek <= 5 ? 600 : 0,
				})),
			);
			expect(result).toMatchObject({ status: "insufficient_history" });
		}
	});

	it("reports insufficient history for a gap even after unresolvable records", () => {
		const days = window((date) => ({
			...broken("2026-07-01")(date),
			employed: date.toString() !== "2026-09-09",
		}));
		expect(judge(days)).toMatchObject({ status: "insufficient_history" });
	});

	it("reports insufficient history when employment began inside the window", () => {
		const result = judge(
			window((date) => ({
				employed: date.toString() >= "2026-06-16",
				workedMinutes: date.dayOfWeek <= 5 ? 600 : 0,
			})),
		);
		expect(result).toEqual({
			status: "insufficient_history",
			subjectKey: "2026-W48",
			rule: "standard",
			windowWeeks: 24,
			windowStart: WINDOW_START,
			windowEnd: WINDOW_END,
		});
	});

	const broken =
		(date: string, facts: Partial<ArbzgWorkingTimeDay> = {}): DayPattern =>
		(day) =>
			day.toString() === date ? { unresolvable: true, ...facts } : weekdays(600)(day);

	it("does not judge a window that counts a day whose records cannot be allocated", () => {
		expect(judge(window(broken("2026-11-26")))).toEqual({
			status: "unresolvable_records",
			subjectKey: "2026-W48",
			rule: "standard",
			windowWeeks: 24,
			windowStart: WINDOW_START,
			windowEnd: WINDOW_END,
		});
	});

	it("reports insufficient history before unresolvable records", () => {
		const days = window((date) => ({
			...broken("2026-11-26")(date),
			employed: date.toString() >= "2026-06-16",
		}));
		expect(judge(days)).toMatchObject({ status: "insufficient_history" });
	});

	it("judges a window whose unresolvable records lie on neutral days only", () => {
		for (const neutral of [{ approvedAbsence: "full_day" }, { arbzgApplies: false }] as const) {
			expect(judge(window(broken("2026-11-26", neutral)))).toMatchObject({
				status: "judged",
				eligibleDays: 143,
			});
		}
		// The Saturday after a departure.
		const departed = window((date) => ({
			...broken("2026-11-28")(date),
			employed: date.toString() < "2026-11-28",
		}));
		expect(judge(departed)).toMatchObject({ status: "judged", eligibleDays: 143 });
	});
});
