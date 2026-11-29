import { describe, expect, it } from "vitest";
import { draftRowsToOnCallFrame, onCallFrameToDraftRows } from "./on-call-frame-draft";

describe("on-call frame editor rows", () => {
	it("turns a stored frame into HH:MM rows and back", () => {
		const frame = [
			{ weekday: 1, startMinute: 0, endMinute: 360 },
			{ weekday: 7, startMinute: 1320, endMinute: 1440 },
		];
		const rows = onCallFrameToDraftRows(frame);
		expect(rows).toEqual([
			{ weekday: "1", start: "00:00", end: "06:00" },
			{ weekday: "7", start: "22:00", end: "24:00" },
		]);
		expect(draftRowsToOnCallFrame(rows)).toEqual({ frame, issue: null });
	});

	it("treats no rows as the frame not being recorded", () => {
		expect(draftRowsToOnCallFrame([])).toEqual({ frame: [], issue: null });
	});

	it("reports unreadable times, reversed slots and overlaps", () => {
		expect(draftRowsToOnCallFrame([{ weekday: "1", start: "8:00", end: "12:00" }]).issue).toBe(
			"invalid_on_call_frame_slot",
		);
		expect(draftRowsToOnCallFrame([{ weekday: "1", start: "22:00", end: "06:00" }]).issue).toBe(
			"invalid_on_call_frame_slot",
		);
		expect(
			draftRowsToOnCallFrame([
				{ weekday: "2", start: "08:00", end: "12:00" },
				{ weekday: "2", start: "11:00", end: "13:00" },
			]).issue,
		).toBe("on_call_frame_slots_overlap");
	});
});
