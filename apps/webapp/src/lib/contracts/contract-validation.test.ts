import { describe, expect, it } from "vitest";
import { validateOnCallTerms } from "./contract-validation";

const morning = { weekday: 1, startMinute: 480, endMinute: 720 };

describe("validateOnCallTerms on-call frame", () => {
	it("carries a valid frame on on-call terms in canonical order", () => {
		const result = validateOnCallTerms({
			scheduleSource: "on_call",
			onCallHoursKind: "unspecified",
			onCallWeeklyMinutes: null,
			onCallDailyMinutes: null,
			onCallFrame: [{ weekday: 5, startMinute: 600, endMinute: 900 }, morning],
			requireKindWhenOnCall: true,
		});
		expect(result.onCallFrame).toEqual([morning, { weekday: 5, startMinute: 600, endMinute: 900 }]);
	});

	it("records no frame when none is given", () => {
		const result = validateOnCallTerms({
			scheduleSource: "on_call",
			onCallHoursKind: "unspecified",
			onCallWeeklyMinutes: null,
			onCallDailyMinutes: null,
			requireKindWhenOnCall: true,
		});
		expect(result.onCallFrame).toEqual([]);
	});

	it("refuses an invalid frame", () => {
		expect(() =>
			validateOnCallTerms({
				scheduleSource: "on_call",
				onCallHoursKind: null,
				onCallWeeklyMinutes: null,
				onCallDailyMinutes: null,
				onCallFrame: [morning, { weekday: 1, startMinute: 600, endMinute: 800 }],
				requireKindWhenOnCall: false,
			}),
		).toThrow(expect.objectContaining({ refusal: "on_call_frame_slots_overlap" }));
	});

	it("refuses a recorded frame unless the schedule source is on-call", () => {
		expect(() =>
			validateOnCallTerms({
				scheduleSource: "published_shifts",
				onCallHoursKind: null,
				onCallWeeklyMinutes: null,
				onCallDailyMinutes: null,
				onCallFrame: [morning],
				requireKindWhenOnCall: true,
			}),
		).toThrow(expect.objectContaining({ refusal: "on_call_fields_require_on_call_source" }));
		expect(
			validateOnCallTerms({
				scheduleSource: "policy",
				onCallHoursKind: null,
				onCallWeeklyMinutes: null,
				onCallDailyMinutes: null,
				onCallFrame: [],
				requireKindWhenOnCall: true,
			}).onCallFrame,
		).toEqual([]);
	});
});
