import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/effect/errors";
import { DEFAULT_STATUTORY_PREFERENCES, validateStatutoryPreferences } from "./preferences";

describe("minor contractors under JArbSchG (#2022)", () => {
	it("defaults to flagging minor contractors for review instead of judging them", () => {
		expect(DEFAULT_STATUTORY_PREFERENCES.applyJarbschgToMinorContractors).toBe(false);
	});
});

describe("validateStatutoryPreferences: working-student daytime band (#2017)", () => {
	const withBand = (start: number, end: number) => ({
		...DEFAULT_STATUTORY_PREFERENCES,
		workingStudentDaytimeStartMinute: start,
		workingStudentDaytimeEndMinute: end,
	});

	it("defaults to 06:00–18:00", () => {
		expect(DEFAULT_STATUTORY_PREFERENCES).toMatchObject({
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
		});
	});

	it.each([
		["00:00–24:00", 0, 1440],
		["07:00–19:00", 420, 1140],
		["05:45–06:00", 345, 360],
	])("accepts %s", (_, start, end) => {
		expect(() => validateStatutoryPreferences(withBand(start, end))).not.toThrow();
	});

	it.each([
		["a start that is not a quarter hour", 361, 1080, "statutory_daytime_band_out_of_range"],
		["an end that is not a quarter hour", 360, 1081, "statutory_daytime_band_out_of_range"],
		["a fractional minute", 360.5, 1080, "statutory_daytime_band_out_of_range"],
		["a start before 00:00", -15, 1080, "statutory_daytime_band_out_of_range"],
		["an end after 24:00", 360, 1455, "statutory_daytime_band_out_of_range"],
		["a start equal to the end", 600, 600, "statutory_daytime_band_start_not_before_end"],
		["a start after the end", 1080, 360, "statutory_daytime_band_start_not_before_end"],
	])("refuses %s", (_, start, end, refusal) => {
		let error: unknown;
		try {
			validateStatutoryPreferences(withBand(start, end));
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(ValidationError);
		expect(error).toMatchObject({ refusal });
	});
});

describe("validateStatutoryPreferences: § 7 ArbZG averaging deviation (#2130)", () => {
	const deviation = {
		agreementReference: "Manteltarifvertrag Metall NRW, § 3 Nr. 2",
		standardWindowWeeks: 52,
		nightWorkerWindowWeeks: 1,
	};
	const withDeviation = (arbzgDeviation: unknown) =>
		({ ...DEFAULT_STATUTORY_PREFERENCES, arbzgDeviation }) as typeof DEFAULT_STATUTORY_PREFERENCES;

	function refusalOf(input: typeof DEFAULT_STATUTORY_PREFERENCES): unknown {
		try {
			validateStatutoryPreferences(input);
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			return (error as ValidationError & { refusal?: string }).refusal;
		}
		return undefined;
	}

	it("has no deviation by default: the statutory windows apply", () => {
		expect(DEFAULT_STATUTORY_PREFERENCES.arbzgDeviation).toBeNull();
	});

	it("accepts whole weeks from 1 through 52 for each period with an agreement reference", () => {
		expect(refusalOf(withDeviation(deviation))).toBeUndefined();
		expect(
			refusalOf(
				withDeviation({ ...deviation, standardWindowWeeks: 1, nightWorkerWindowWeeks: 52 }),
			),
		).toBeUndefined();
	});

	it.each([
		["a standard period of 0 weeks", { standardWindowWeeks: 0 }],
		["a standard period of 53 weeks", { standardWindowWeeks: 53 }],
		["a fractional standard period", { standardWindowWeeks: 24.5 }],
		["a night-worker period of 0 weeks", { nightWorkerWindowWeeks: 0 }],
		["a night-worker period of 53 weeks", { nightWorkerWindowWeeks: 53 }],
	])("refuses %s", (_, change) => {
		expect(refusalOf(withDeviation({ ...deviation, ...change }))).toBe(
			"statutory_arbzg_deviation_weeks_out_of_range",
		);
	});

	it.each([
		["an empty agreement reference", ""],
		["a blank agreement reference", "   "],
		["an agreement reference above 500 characters", "x".repeat(501)],
	])("refuses %s", (_, agreementReference) => {
		expect(refusalOf(withDeviation({ ...deviation, agreementReference }))).toBe(
			"statutory_arbzg_deviation_reference_invalid",
		);
	});
});
