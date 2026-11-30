import { describe, expect, it } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { parseSevereDisabilityDates, periodTouchesLeaveYear } from "./dates";

describe("parseSevereDisabilityDates", () => {
	it("accepts an open-ended or a closed period, also one of a single day", () => {
		expect(parseSevereDisabilityDates({ validFrom: "2024-03-01", validUntil: null })).toEqual({
			ok: true,
			value: { validFrom: "2024-03-01", validUntil: null },
		});
		expect(
			parseSevereDisabilityDates({ validFrom: "2026-05-01", validUntil: "2026-05-01" }),
		).toEqual({ ok: true, value: { validFrom: "2026-05-01", validUntil: "2026-05-01" } });
	});

	it("treats an empty valid-until as open-ended", () => {
		expect(parseSevereDisabilityDates({ validFrom: "2026-01-01", validUntil: "" })).toEqual({
			ok: true,
			value: { validFrom: "2026-01-01", validUntil: null },
		});
	});

	it("refuses an end before the start and dates that are no calendar dates", () => {
		for (const input of [
			{ validFrom: "2026-05-01", validUntil: "2026-04-30" },
			{ validFrom: "2026-02-30", validUntil: null },
			{ validFrom: "", validUntil: null },
			{ validFrom: "2026-01-01", validUntil: "31.12.2026" },
		]) {
			expect(parseSevereDisabilityDates(input), JSON.stringify(input)).toEqual({ ok: false });
		}
	});
});

describe("periodTouchesLeaveYear", () => {
	const period = (validFrom: string, validUntil: string | null) => ({
		validFrom: parsePlainDate(validFrom),
		validUntil: validUntil === null ? null : parsePlainDate(validUntil),
	});

	it("includes a period that ends on 1 January or starts on 31 December", () => {
		expect(periodTouchesLeaveYear(period("2025-01-01", "2026-01-01"), 2026)).toBe(true);
		expect(periodTouchesLeaveYear(period("2026-12-31", null), 2026)).toBe(true);
	});

	it("excludes periods entirely before or after the year", () => {
		expect(periodTouchesLeaveYear(period("2024-01-01", "2025-12-31"), 2026)).toBe(false);
		expect(periodTouchesLeaveYear(period("2027-01-01", null), 2026)).toBe(false);
	});
});
