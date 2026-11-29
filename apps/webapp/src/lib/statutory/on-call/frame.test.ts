import { describe, expect, it } from "vitest";
import {
	findOnCallFrameIssue,
	formatFrameMinute,
	isOnCallFrameRecorded,
	MAX_ON_CALL_FRAME_SLOTS,
	normalizeOnCallFrame,
	parseFrameTime,
} from "./frame";

const slot = (weekday: number, start: string, end: string) => ({
	weekday,
	startMinute: parseFrameTime(start) as number,
	endMinute: parseFrameTime(end) as number,
});

describe("on-call frame (§ 12 Abs. 3 TzBfG reference days and hours)", () => {
	it("accepts several non-overlapping slots per weekday, including touching ones", () => {
		const frame = [slot(1, "13:00", "17:00"), slot(1, "08:00", "12:00"), slot(1, "12:00", "13:00")];
		expect(findOnCallFrameIssue(frame)).toBeNull();
	});

	it("accepts an overnight frame stored as two parts split at midnight, Sunday into Monday", () => {
		expect(findOnCallFrameIssue([slot(7, "22:00", "24:00"), slot(1, "00:00", "06:00")])).toBeNull();
	});

	it("accepts the whole day 00:00–24:00", () => {
		expect(findOnCallFrameIssue([{ weekday: 3, startMinute: 0, endMinute: 1440 }])).toBeNull();
	});

	it("rejects overlapping slots on the same weekday", () => {
		expect(findOnCallFrameIssue([slot(2, "08:00", "12:00"), slot(2, "11:59", "14:00")])).toBe(
			"on_call_frame_slots_overlap",
		);
		expect(findOnCallFrameIssue([slot(2, "08:00", "12:00"), slot(2, "08:00", "12:00")])).toBe(
			"on_call_frame_slots_overlap",
		);
	});

	it("accepts up to the slot limit and rejects one slot more", () => {
		// Ten one-hour slots on each of the seven weekdays is 70 slots.
		const atLimit = Array.from({ length: 70 }, (_, i) => ({
			weekday: (i % 7) + 1,
			startMinute: Math.floor(i / 7) * 60,
			endMinute: Math.floor(i / 7) * 60 + 60,
		}));
		expect(MAX_ON_CALL_FRAME_SLOTS).toBe(70);
		expect(findOnCallFrameIssue(atLimit)).toBeNull();
		const overLimit = [...atLimit, { weekday: 1, startMinute: 1380, endMinute: 1440 }];
		expect(findOnCallFrameIssue(overLimit)).toBe("too_many_on_call_frame_slots");
		expect(() => normalizeOnCallFrame(overLimit)).toThrow(
			expect.objectContaining({ refusal: "too_many_on_call_frame_slots" }),
		);
	});

	it("allows the same hours on different weekdays", () => {
		expect(findOnCallFrameIssue([slot(2, "08:00", "12:00"), slot(3, "08:00", "12:00")])).toBeNull();
	});

	it("rejects a start at or after its end", () => {
		expect(findOnCallFrameIssue([slot(1, "12:00", "12:00")])).toBe("invalid_on_call_frame_slot");
		expect(findOnCallFrameIssue([slot(1, "22:00", "06:00")])).toBe("invalid_on_call_frame_slot");
	});

	it("rejects times outside 00:00–24:00, non-minute values and weekdays outside 1–7", () => {
		const invalid = [
			{ weekday: 1, startMinute: -1, endMinute: 60 },
			{ weekday: 1, startMinute: 0, endMinute: 1441 },
			{ weekday: 1, startMinute: 1440, endMinute: 1440 },
			{ weekday: 1, startMinute: 0.5, endMinute: 60 },
			{ weekday: 0, startMinute: 0, endMinute: 60 },
			{ weekday: 8, startMinute: 0, endMinute: 60 },
		];
		for (const s of invalid) {
			expect(findOnCallFrameIssue([s])).toBe("invalid_on_call_frame_slot");
		}
	});

	it("rejects values that are not a slot list", () => {
		expect(findOnCallFrameIssue("Mon 08-12")).toBe("invalid_on_call_frame_slot");
		expect(findOnCallFrameIssue([{ weekday: 1, startMinute: "08:00", endMinute: 60 }])).toBe(
			"invalid_on_call_frame_slot",
		);
	});

	it("normalizes to canonical order by weekday and start and drops extra keys", () => {
		const frame = normalizeOnCallFrame([
			{ ...slot(3, "08:00", "12:00"), note: "x" },
			slot(1, "14:00", "18:00"),
			slot(1, "06:00", "10:00"),
		]);
		expect(frame).toEqual([
			{ weekday: 1, startMinute: 360, endMinute: 600 },
			{ weekday: 1, startMinute: 840, endMinute: 1080 },
			{ weekday: 3, startMinute: 480, endMinute: 720 },
		]);
	});

	it("normalizes a missing frame to the empty frame (not recorded) and refuses an invalid one", () => {
		expect(normalizeOnCallFrame(null)).toEqual([]);
		expect(normalizeOnCallFrame(undefined)).toEqual([]);
		expect(() => normalizeOnCallFrame([slot(1, "12:00", "08:00")])).toThrow(
			expect.objectContaining({ refusal: "invalid_on_call_frame_slot" }),
		);
	});

	it("treats only a non-empty slot set as recorded", () => {
		expect(isOnCallFrameRecorded([])).toBe(false);
		expect(isOnCallFrameRecorded([slot(1, "08:00", "12:00")])).toBe(true);
	});

	it("parses and formats HH:MM wall-clock times, with 24:00 as the end of the day", () => {
		expect(parseFrameTime("00:00")).toBe(0);
		expect(parseFrameTime("07:05")).toBe(425);
		expect(parseFrameTime("24:00")).toBe(1440);
		expect(parseFrameTime("24:01")).toBeNull();
		expect(parseFrameTime("7:5")).toBeNull();
		expect(parseFrameTime("12:60")).toBeNull();
		expect(formatFrameMinute(425)).toBe("07:05");
		expect(formatFrameMinute(1440)).toBe("24:00");
	});
});
