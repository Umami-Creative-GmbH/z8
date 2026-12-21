import { describe, expect, it } from "vitest";
import { fixtureEmploymentStart } from "./performance-fixture-employment";

describe("fixtureEmploymentStart", () => {
	it("dates the synthetic employment terms on the organization's calendar", () => {
		expect(fixtureEmploymentStart("2025-01-01T00:00:00Z", "Europe/Berlin")).toEqual({
			validFrom: "2025-01-01T00:00:00Z",
			validFromDate: "2025-01-01",
		});
	});

	it("uses the organization zone, not UTC or the host zone, for the calendar date", () => {
		expect(fixtureEmploymentStart("2025-01-01T00:00:00Z", "America/New_York").validFromDate).toBe(
			"2024-12-31",
		);
	});
});
