import { describe, expect, it } from "vitest";
import { hasNightWorkInWindow } from "./night-work";

/** A 4-week window: Monday 2 November to Sunday 29 November 2026. */
const WINDOW = { windowStart: "2026-11-02", windowEnd: "2026-11-29" };

/** A completed work period at a stored UTC offset (Berlin winter time by default). */
function period(start: string, end: string, offsetMinutes = 60) {
	return { startTime: new Date(start), endTime: new Date(end), offsetMinutes };
}

describe("night work in a night-worker window (§ 2 Abs. 4, § 6 Abs. 2 Satz 3 ArbZG)", () => {
	it("does not count a shift with exactly two hours between 23:00 and 06:00", () => {
		// 21:00 to 01:00 local: 23:00–01:00 is two hours of night time.
		expect(
			hasNightWorkInWindow([period("2026-11-10T20:00:00Z", "2026-11-11T00:00:00Z")], WINDOW),
		).toBe(false);
	});

	it("counts a shift with more than two hours between 23:00 and 06:00", () => {
		// 21:00 to 01:01 local: 121 minutes of night time.
		expect(
			hasNightWorkInWindow([period("2026-11-10T20:00:00Z", "2026-11-11T00:01:00Z")], WINDOW),
		).toBe(true);
	});

	it("counts early-morning night time before 06:00", () => {
		// 03:00 to 11:00 local: three hours of night time.
		expect(
			hasNightWorkInWindow([period("2026-11-12T02:00:00Z", "2026-11-12T10:00:00Z")], WINDOW),
		).toBe(true);
	});

	it("adds up the work of one night across a break", () => {
		// 22:00–00:30 and 01:00–02:00 local: 90 + 60 minutes of the same night.
		expect(
			hasNightWorkInWindow(
				[
					period("2026-11-10T21:00:00Z", "2026-11-10T23:30:00Z"),
					period("2026-11-11T00:00:00Z", "2026-11-11T01:00:00Z"),
				],
				WINDOW,
			),
		).toBe(true);
	});

	it("does not add up two separate shifts of the same night", () => {
		// 23:00–00:15 and 04:00–05:00 local: 75 + 60 night minutes, but 3 h 45 min apart, so
		// neither shift has more than two hours of night time.
		expect(
			hasNightWorkInWindow(
				[
					period("2026-11-10T22:00:00Z", "2026-11-10T23:15:00Z"),
					period("2026-11-11T03:00:00Z", "2026-11-11T04:00:00Z"),
				],
				WINDOW,
			),
		).toBe(false);
	});

	it("keeps work after a break of just under two hours in the same shift", () => {
		// 23:00–00:15 and 02:14–03:14 local: a 119-minute break, 75 + 60 night minutes.
		expect(
			hasNightWorkInWindow(
				[
					period("2026-11-10T22:00:00Z", "2026-11-10T23:15:00Z"),
					period("2026-11-11T01:14:00Z", "2026-11-11T02:14:00Z"),
				],
				WINDOW,
			),
		).toBe(true);
	});

	it("does not add up night time of different nights", () => {
		// Two nights with 90 minutes of night time each.
		expect(
			hasNightWorkInWindow(
				[
					period("2026-11-10T21:00:00Z", "2026-11-10T23:30:00Z"),
					period("2026-11-11T21:00:00Z", "2026-11-11T23:30:00Z"),
				],
				WINDOW,
			),
		).toBe(false);
	});

	it("reads the night at the offset the clock-in stored, not at UTC", () => {
		// 22:00 to 01:30 UTC is 23:00–02:30 at +01:00 (210 night minutes) but at +09:00 it is
		// 07:00–10:30 local: no night time.
		const shift = ["2026-11-10T22:00:00Z", "2026-11-11T01:30:00Z"] as const;
		expect(hasNightWorkInWindow([period(...shift, 60)], WINDOW)).toBe(true);
		expect(hasNightWorkInWindow([period(...shift, 540)], WINDOW)).toBe(false);
	});

	it("counts only night time inside the window", () => {
		// The night from Sunday 29 to Monday 30 November: 23:00–06:00 local, but only the hour
		// before midnight lies in the window.
		expect(
			hasNightWorkInWindow([period("2026-11-29T22:00:00Z", "2026-11-30T05:00:00Z")], WINDOW),
		).toBe(false);
		// The night into the window's first Monday: 00:00–06:00 local lies in the window.
		expect(
			hasNightWorkInWindow([period("2026-11-01T22:00:00Z", "2026-11-02T05:00:00Z")], WINDOW),
		).toBe(true);
	});
});
