import { describe, expect, it } from "vitest";
import {
	type CollectiveArrangement,
	collectiveArrangementRefusals,
	MAX_HOLIDAY_WINDOW_DAYS,
} from "./collective-arrangement";

const arrangement = (overrides: Partial<CollectiveArrangement> = {}): CollectiveArrangement => ({
	reference: "TVöD-K § 6.1",
	sector: "hospital_care",
	minFreeSundays: 10,
	holidayRule: "statutory",
	holidayWindowDays: null,
	...overrides,
});
const refusal = (overrides: Partial<CollectiveArrangement>) =>
	collectiveArrangementRefusals(arrangement(overrides))[0]?.refusal ?? null;

describe("collectiveArrangementRefusals (§ 12 ArbZG)", () => {
	it.each(["", "   ", "\t", "\n", "\u00a0\u2028", "\u0000\u0085"])(
		"requires a reference (%j)",
		(reference) => {
			expect(collectiveArrangementRefusals(arrangement({ reference }))).toEqual([
				expect.objectContaining({
					field: "reference",
					refusal: "collective_arrangement_reference_required",
				}),
			]);
		},
	);

	it("counts the stored reference's code points, at most 500", () => {
		expect(refusal({ reference: "\u{1F3E5}".repeat(500) })).toBeNull();
		expect(refusal({ reference: `TV${"\n".repeat(600)}1` })).toBeNull();
		for (const reference of ["a".repeat(501), "\u{1F3E5}".repeat(501)]) {
			expect(refusal({ reference })).toBe("collective_arrangement_reference_required");
		}
	});

	it("requires a known sector", () => {
		expect(refusal({ sector: "" as CollectiveArrangement["sector"] })).toBe(
			"collective_arrangement_sector_required",
		);
	});

	// § 12 Satz 1 Nr. 1: 10 for § 10 Abs. 1 Nr. 2, 3, 4 and 10; 8 for broadcasting, theatres,
	// orchestras and shows; 6 for cinemas and animal husbandry. Nothing for any other sector.
	it.each([
		["public_order", 10],
		["hospital_care", 10],
		["hospitality_household", 10],
		["transport", 10],
		["broadcasting", 8],
		["theatre", 8],
		["orchestra", 8],
		["shows", 8],
		["cinema", 6],
		["animal_husbandry", 6],
		["other", 15],
	] as const)("accepts %s from its floor of %i up to 15", (sector, floor) => {
		expect(refusal({ sector, minFreeSundays: floor })).toBeNull();
		expect(refusal({ sector, minFreeSundays: 15 })).toBeNull();
		expect(refusal({ sector, minFreeSundays: floor - 1 })).toBe(
			"collective_arrangement_minimum_below_floor",
		);
		expect(refusal({ sector, minFreeSundays: 16 })).toBe(
			"collective_arrangement_minimum_above_statutory",
		);
	});

	it("refuses a minimum that is no whole number", () => {
		expect(refusal({ minFreeSundays: 10.5 })).toBe("collective_arrangement_minimum_below_floor");
		expect(refusal({ minFreeSundays: Number.NaN })).toBe(
			"collective_arrangement_minimum_below_floor",
		);
	});

	it("takes a window only with its own window rule, long enough to hold a replacement day", () => {
		expect(refusal({ holidayRule: "own_window", holidayWindowDays: 90 })).toBeNull();
		expect(refusal({ holidayRule: "own_window", holidayWindowDays: 2 })).toBeNull();
		for (const holidayWindowDays of [null, 0, 1, 14.5, MAX_HOLIDAY_WINDOW_DAYS + 1]) {
			expect(refusal({ holidayRule: "own_window", holidayWindowDays })).toBe(
				"collective_arrangement_holiday_window_invalid",
			);
		}
		for (const holidayRule of ["statutory", "none"] as const) {
			expect(refusal({ holidayRule })).toBeNull();
			expect(refusal({ holidayRule, holidayWindowDays: 90 })).toBe(
				"collective_arrangement_holiday_window_invalid",
			);
		}
		expect(refusal({ holidayRule: "weekly" as CollectiveArrangement["holidayRule"] })).toBe(
			"collective_arrangement_holiday_rule_invalid",
		);
	});
});
