/**
 * #2134: elapsed minutes of a planned call outside the employer-defined on-call frame
 * (§ 12 Abs. 3 TzBfG), in the organization timezone.
 */
import { describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import type { OnCallFrame } from "./frame";
import { minutesOutsideOnCallFrame } from "./outside-frame";

const BERLIN = "Europe/Berlin";

/** `1 08:00-12:00` = Monday 08:00–12:00. */
function frame(...slots: string[]): OnCallFrame {
	const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
	return slots.map((slot) => {
		const [weekday, times] = slot.split(" ");
		const [start, end] = times.split("-");
		return { weekday: Number(weekday), startMinute: minute(start), endMinute: minute(end) };
	});
}

/** Uncovered minutes of a shift written `2026-03-02 08:00-12:00`. */
function outside(shift: string, slots: OnCallFrame, timezone = BERLIN): number {
	const [date, times] = shift.split(" ");
	const [startTime, endTime] = times.split("-");
	return minutesOutsideOnCallFrame(
		{ date: parsePlainDate(date), startTime, endTime },
		slots,
		timezone,
	);
}

describe("minutes outside the on-call frame", () => {
	// 2026-03-02 is a Monday, 2026-03-01 and 2026-03-08 are Sundays.
	it("is zero for a call inside the frame, up to its exact edges", () => {
		expect(outside("2026-03-02 08:00-12:00", frame("1 08:00-12:00"))).toBe(0);
		expect(outside("2026-03-02 09:15-11:40", frame("1 08:00-12:00"))).toBe(0);
	});

	it("counts the minutes before, after and between slots", () => {
		expect(outside("2026-03-02 07:59-12:00", frame("1 08:00-12:00"))).toBe(1);
		expect(outside("2026-03-02 08:00-12:37", frame("1 08:00-12:00"))).toBe(37);
		expect(outside("2026-03-02 07:30-18:00", frame("1 08:00-12:00", "1 13:00-17:00"))).toBe(150);
	});

	it("counts the whole call on a day with no slot, or when the edges only touch", () => {
		expect(outside("2026-03-03 08:00-12:00", frame("1 08:00-12:00"))).toBe(240);
		expect(outside("2026-03-02 12:00-14:00", frame("1 08:00-12:00"))).toBe(120);
	});

	it("treats touching slots of one day as one continuous frame, in any slot order", () => {
		expect(outside("2026-03-02 08:00-16:00", frame("1 12:00-16:00", "1 08:00-12:00"))).toBe(0);
	});

	it("is continuous across midnight, Sunday into Monday included", () => {
		const overnight = frame("1 00:00-06:00", "2 22:00-24:00", "3 00:00-06:00", "7 22:00-24:00");
		expect(outside("2026-03-03 22:00-06:00", overnight)).toBe(0);
		expect(outside("2026-03-01 22:00-06:00", overnight)).toBe(0);
		expect(outside("2026-03-01 21:30-06:45", overnight)).toBe(75);
		// Monday's frame ends at 06:00: Monday night has no slot.
		expect(outside("2026-03-02 22:00-06:00", overnight)).toBe(480);
	});

	it("counts the part past midnight when only the first day has a slot", () => {
		expect(outside("2026-03-01 22:00-06:00", frame("7 22:00-24:00"))).toBe(360);
		expect(outside("2026-03-01 22:00-00:00", frame("7 22:00-24:00"))).toBe(0);
	});

	it("reads an end at the start as 24 hours", () => {
		expect(outside("2026-03-02 08:00-08:00", frame("1 08:00-24:00"))).toBe(480);
		expect(outside("2026-03-02 08:00-08:00", frame("1 08:00-24:00", "2 00:00-08:00"))).toBe(0);
	});

	it("measures elapsed minutes over the hour a DST gap skips", () => {
		// Sunday 2026-03-29: 02:00 → 03:00 in Berlin.
		expect(outside("2026-03-29 01:00-05:00", frame("7 01:00-04:00"))).toBe(60);
		expect(outside("2026-03-29 01:00-05:00", frame("1 01:00-05:00"))).toBe(180);
		expect(outside("2026-03-28 22:00-06:00", frame("6 22:00-24:00"))).toBe(300);
		// The gap splits no frame: 02:00 and 03:00 are the same instant.
		expect(outside("2026-03-29 01:00-05:00", frame("7 01:00-02:00", "7 03:00-05:00"))).toBe(0);
	});

	it("measures elapsed minutes over the hour a DST overlap repeats", () => {
		// Sunday 2026-10-25: 03:00 → 02:00 in Berlin.
		expect(outside("2026-10-25 01:00-05:00", frame("1 01:00-05:00"))).toBe(300);
		expect(outside("2026-10-25 01:00-05:00", frame("7 01:00-02:00", "7 03:00-05:00"))).toBe(120);
		expect(outside("2026-10-25 01:00-05:00", frame("7 01:00-05:00"))).toBe(0);
	});

	it("resolves slot times in a gap or an overlap as it resolves the shift's", () => {
		for (const times of ["02:15-04:00", "00:30-02:30", "02:00-02:30"]) {
			expect(outside(`2026-03-29 ${times}`, frame(`7 ${times}`))).toBe(0);
			expect(outside(`2026-10-25 ${times}`, frame(`7 ${times}`))).toBe(0);
		}
	});

	it("starts a slot that begins in a gap when the clocks have skipped it", () => {
		// 03:00–03:30 on the gap day lies inside a slot from 02:30, as its wall clock says.
		expect(outside("2026-03-29 01:00-05:00", frame("7 02:30-05:00"))).toBe(60);
		expect(outside("2026-03-29 03:00-05:00", frame("7 02:45-03:15"))).toBe(105);
		expect(outside("2026-03-29 01:00-05:00", frame("7 02:45-03:15"))).toBe(165);
	});

	it("does not depend on how a frame is split into touching slots, inside a gap too", () => {
		// 01:00–03:15 is 75 elapsed minutes on the gap day; the rest up to 05:00 is 105.
		expect(outside("2026-03-29 01:00-05:00", frame("7 01:00-03:15"))).toBe(105);
		expect(outside("2026-03-29 01:00-05:00", frame("7 01:00-02:45", "7 02:45-03:15"))).toBe(105);
	});

	it("moves a slot wholly inside a gap forward, as it moves a call planned at those times", () => {
		// Sunday 02:30–02:45 does not exist: both ends move forward, to 03:30–03:45.
		const slot = frame("7 02:30-02:45");
		expect(outside("2026-03-29 02:30-02:45", slot)).toBe(0);
		expect(outside("2026-03-29 03:30-03:45", slot)).toBe(0);
		expect(outside("2026-03-29 03:00-03:15", slot)).toBe(15);
		expect(outside("2026-03-29 03:00-04:00", slot)).toBe(45);
		// Touching slots inside the gap are still one slot.
		const split = frame("7 02:15-02:30", "7 02:30-02:45");
		expect(outside("2026-03-29 02:15-02:45", split)).toBe(0);
		expect(outside("2026-03-29 03:00-04:00", split)).toBe(30);
		// A slot from the gap's first minute moves to where the clocks resume.
		expect(outside("2026-03-29 03:00-03:45", frame("7 02:00-02:45"))).toBe(0);
		// Lord Howe skips half an hour only (02:00 → 02:30 on Sunday 2026-10-04).
		const howe = (call: string) =>
			outside(`2026-10-04 ${call}`, frame("7 02:10-02:20"), "Australia/Lord_Howe");
		expect(howe("02:40-02:50")).toBe(0);
		expect(howe("02:30-02:40")).toBe(10);
	});

	it("covers no existing time with a slot that ends where the gap ends", () => {
		expect(outside("2026-03-29 03:00-04:00", frame("7 02:30-03:00"))).toBe(60);
		expect(outside("2026-03-29 01:00-04:00", frame("7 02:00-03:00"))).toBe(120);
	});

	it("keeps touching slots around a gap continuous", () => {
		const around = frame("7 01:00-02:00", "7 02:00-02:30", "7 02:30-03:00", "7 03:00-05:00");
		expect(outside("2026-03-29 01:00-05:00", around)).toBe(0);
		expect(outside("2026-03-29 02:30-02:45", around)).toBe(0);
		expect(outside("2026-03-29 03:00-03:15", around)).toBe(0);
		// A slot across the gap's end starts when the clocks resume, so nothing is missing here.
		expect(outside("2026-03-29 01:00-05:00", frame("7 01:00-02:00", "7 02:30-05:00"))).toBe(0);
	});

	it("keeps a slot in the repeated hour at its first occurrence", () => {
		const slot = frame("7 02:30-02:45");
		expect(outside("2026-10-25 02:30-02:45", slot)).toBe(0);
		expect(outside("2026-10-25 03:00-03:15", slot)).toBe(15);
		// 01:00–05:00 is five hours on the overlap day; the second 02:30–02:45 is outside.
		expect(outside("2026-10-25 01:00-05:00", slot)).toBe(285);
		// Touching slots that meet inside the repeated hour cover it whole, as one slot would.
		expect(outside("2026-10-25 01:00-04:00", frame("7 01:00-02:30", "7 02:30-04:00"))).toBe(0);
	});

	it("reads the frame in the organization timezone", () => {
		// 2026-03-08 02:00 → 03:00 in New York, not in Berlin.
		expect(outside("2026-03-08 01:00-05:00", frame("1 01:00-05:00"), "America/New_York")).toBe(180);
		expect(outside("2026-03-08 01:00-05:00", frame("1 01:00-05:00"))).toBe(240);
	});

	it("follows a midnight the clocks skip", () => {
		// Cairo skips 00:00–01:00 on Friday 2026-04-24: Thursday 24:00 is Friday 01:00.
		const overnight = frame("4 20:00-24:00", "5 00:00-06:00");
		expect(outside("2026-04-23 20:00-06:00", overnight, "Africa/Cairo")).toBe(0);
		expect(outside("2026-04-23 20:00-06:00", frame("4 20:00-24:00"), "Africa/Cairo")).toBe(300);
	});
});
