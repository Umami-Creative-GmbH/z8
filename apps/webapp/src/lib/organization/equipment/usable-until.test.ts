import { describe, expect, it } from "vitest";
import {
	defaultLifespanFromColumns,
	isExpiringSoon,
	isPastUsableUntil,
	prefillUsableUntilDate,
} from "./usable-until";

describe("usable-until calendar helpers (#2182)", () => {
	it("treats usable-until date as inclusive and expires on the following local day", () => {
		expect(isPastUsableUntil(null, "2026-11-05")).toBe(false);
		expect(isPastUsableUntil(undefined, "2026-11-05")).toBe(false);
		expect(isPastUsableUntil("2026-11-06", "2026-11-05")).toBe(false);
		expect(isPastUsableUntil("2026-11-05", "2026-11-05")).toBe(false);
		expect(isPastUsableUntil("2026-11-04", "2026-11-05")).toBe(true);
	});

	it("marks today through today + 30 days as expiring soon and excludes past dates", () => {
		expect(isExpiringSoon(null, "2026-11-05")).toBe(false);
		expect(isExpiringSoon("2026-11-04", "2026-11-05")).toBe(false);
		expect(isExpiringSoon("2026-11-05", "2026-11-05")).toBe(true);
		expect(isExpiringSoon("2026-12-05", "2026-11-05")).toBe(true);
		expect(isExpiringSoon("2026-12-06", "2026-11-05")).toBe(false);
	});

	it("prefills today + default lifespan using Temporal calendar math", () => {
		expect(prefillUsableUntilDate("2026-11-05", null)).toBe("");
		expect(
			prefillUsableUntilDate("2026-11-05", { value: 30, unit: "days" }),
		).toBe("2026-12-05");
		expect(
			prefillUsableUntilDate("2026-01-31", { value: 1, unit: "months" }),
		).toBe("2026-02-28");
		expect(
			prefillUsableUntilDate("2028-01-31", { value: 1, unit: "months" }),
		).toBe("2028-02-29");
		expect(
			prefillUsableUntilDate("2026-11-05", { value: 24, unit: "months" }),
		).toBe("2028-11-05");
	});

	it("builds default lifespan only when both columns are present", () => {
		expect(defaultLifespanFromColumns(null, null)).toBeNull();
		expect(defaultLifespanFromColumns(12, null)).toBeNull();
		expect(defaultLifespanFromColumns(null, "months")).toBeNull();
		expect(defaultLifespanFromColumns(12, "months")).toEqual({
			value: 12,
			unit: "months",
		});
	});
});
