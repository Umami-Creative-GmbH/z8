import { describe, expect, it } from "vitest";
import {
	changedOnCallFrame,
	draftRowsToOnCallFrame,
	onCallFrameSubmission,
	onCallFrameToDraftRows,
} from "./on-call-frame-draft";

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
		expect(draftRowsToOnCallFrame(rows)).toEqual({ frame, issue: null, issueRows: [] });
	});

	it("treats no rows as the frame not being recorded", () => {
		expect(draftRowsToOnCallFrame([])).toEqual({ frame: [], issue: null, issueRows: [] });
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

	it("reports a frame with more slots than the limit", () => {
		const rows = Array.from({ length: 71 }, (_, i) => ({
			weekday: String((i % 7) + 1),
			start: `${String(Math.floor(i / 7)).padStart(2, "0")}:00`,
			end: `${String(Math.floor(i / 7)).padStart(2, "0")}:30`,
		}));
		expect(draftRowsToOnCallFrame(rows).issue).toBe("too_many_on_call_frame_slots");
	});
});

describe("submitting the frame of a dated contract change", () => {
	const prefilled = onCallFrameToDraftRows([{ weekday: 1, startMinute: 480, endMinute: 720 }]);

	it("leaves an untouched prefilled frame out, so the terms in force at the change date keep theirs", () => {
		expect(changedOnCallFrame(prefilled, prefilled)).toBeUndefined();
	});

	it("leaves the frame out when rows are only reordered", () => {
		const initial = onCallFrameToDraftRows([
			{ weekday: 1, startMinute: 480, endMinute: 720 },
			{ weekday: 2, startMinute: 480, endMinute: 720 },
		]);
		expect(changedOnCallFrame([initial[1], initial[0]], initial)).toBeUndefined();
	});

	it("submits an edited frame", () => {
		expect(changedOnCallFrame([{ weekday: "1", start: "08:00", end: "13:00" }], prefilled)).toEqual(
			[{ weekday: 1, startMinute: 480, endMinute: 780 }],
		);
	});

	it("submits a cleared frame as not recorded", () => {
		expect(changedOnCallFrame([], prefilled)).toEqual([]);
	});

	it("submits a frame added where none was prefilled", () => {
		expect(changedOnCallFrame([{ weekday: "3", start: "09:00", end: "10:00" }], [])).toEqual([
			{ weekday: 3, startMinute: 540, endMinute: 600 },
		]);
	});
});

describe("the frame fields of a dated contract change (#2132)", () => {
	const prefilled = onCallFrameToDraftRows([{ weekday: 1, startMinute: 480, endMinute: 720 }]);

	it("sends an untouched frame only as the displayed fallback", () => {
		expect(onCallFrameSubmission(prefilled, prefilled)).toEqual({
			onCallFrameDisplayed: [{ weekday: 1, startMinute: 480, endMinute: 720 }],
		});
	});

	it("sends an edited frame as the frame and no fallback", () => {
		expect(
			onCallFrameSubmission([{ weekday: "1", start: "08:00", end: "13:00" }], prefilled),
		).toEqual({ onCallFrame: [{ weekday: 1, startMinute: 480, endMinute: 780 }] });
	});

	it("sends a cleared frame as not recorded", () => {
		expect(onCallFrameSubmission([], prefilled)).toEqual({ onCallFrame: [] });
	});
});
