import { describe, expect, it } from "vitest";
import { compareInstants, parseInstant } from "@/lib/datetime/temporal-core";
import { maternityRetentionEndsAt } from "./retention-deadline";

const BERLIN = "Europe/Berlin";

function endsAt(lastEndsOn: string | null, lastChangeAt: string, timezone = BERLIN): string {
	return maternityRetentionEndsAt(
		{ lastEndsOn, lastChangeAt: parseInstant(lastChangeAt) },
		timezone,
	).toString();
}

describe("maternityRetentionEndsAt (#2122)", () => {
	it("keeps the records two years after the last record's end date, its anniversary included", () => {
		// Berlin midnight after 10 May 2026.
		expect(endsAt("2024-05-10", "2024-01-02T10:00:00Z")).toBe("2026-05-10T22:00:00Z");
	});

	it("counts a later substantive change by its local day", () => {
		// 23:30Z is already 1 July in Berlin.
		expect(endsAt("2024-05-10", "2024-06-30T23:30:00Z")).toBe("2026-07-01T22:00:00Z");
		expect(endsAt("2024-05-10", "2024-06-30T21:30:00Z")).toBe("2026-06-30T22:00:00Z");
		expect(endsAt("2024-05-10", "2024-06-30T23:30:00Z", "America/New_York")).toBe(
			"2026-07-01T04:00:00Z",
		);
	});

	it("counts a change on the very day of the last end date once", () => {
		expect(endsAt("2024-05-10", "2024-05-10T12:00:00Z")).toBe("2026-05-10T22:00:00Z");
	});

	it("uses the change alone when no record is in force", () => {
		expect(endsAt(null, "2023-12-31T10:00:00Z")).toBe("2025-12-31T23:00:00Z");
	});

	it("ends two years after 29 February with the last day of February", () => {
		expect(endsAt("2024-02-29", "2024-01-02T10:00:00Z")).toBe("2026-02-28T23:00:00Z");
		// And a leap day on the anniversary's side: 28 February 2022 ends on 28 February 2024.
		expect(endsAt("2022-02-28", "2022-01-02T10:00:00Z")).toBe("2024-02-28T23:00:00Z");
	});

	it("keeps the whole anniversary day across a clock change", () => {
		// Berlin leaves summer time on 25 October 2026, a day of 25 hours.
		expect(endsAt("2024-10-25", "2024-01-02T10:00:00Z")).toBe("2026-10-25T23:00:00Z");
	});

	it("starts the day after the anniversary where midnight does not exist", () => {
		// Beirut skipped 00:00–01:00 on 31 March 2024.
		expect(endsAt("2022-03-30", "2022-01-02T10:00:00Z", "Asia/Beirut")).toBe(
			"2024-03-30T22:00:00Z",
		);
	});

	it("is the later of both, whichever it is", () => {
		const byEnd = maternityRetentionEndsAt(
			{ lastEndsOn: "2027-01-01", lastChangeAt: parseInstant("2024-06-30T23:30:00Z") },
			BERLIN,
		);
		expect(compareInstants(byEnd, parseInstant("2029-01-01T23:00:00Z"))).toBe(0);
	});
});
