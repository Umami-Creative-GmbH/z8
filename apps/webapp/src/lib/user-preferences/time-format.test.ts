import { describe, expect, it } from "vitest";
import {
	formatTimeStringForPreference,
	getTimeFormatDateTimeOptions,
	normalizeTimeFormat,
} from "./time-format";

describe("time format preferences", () => {
	it("defaults unknown values to 24h", () => {
		expect(normalizeTimeFormat(null)).toBe("24h");
		expect(normalizeTimeFormat(undefined)).toBe("24h");
		expect(normalizeTimeFormat("locale")).toBe("24h");
	});

	it("accepts 12h and 24h", () => {
		expect(normalizeTimeFormat("12h")).toBe("12h");
		expect(normalizeTimeFormat("24h")).toBe("24h");
	});

	it("returns Intl options for the selected format", () => {
		expect(getTimeFormatDateTimeOptions("24h")).toEqual({
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
		expect(getTimeFormatDateTimeOptions("12h")).toEqual({
			hour: "numeric",
			minute: "2-digit",
			hour12: true,
		});
	});

	it("formats stored HH:mm strings without changing storage values", () => {
		expect(formatTimeStringForPreference("08:00", "24h", "en")).toBe("08:00");
		expect(formatTimeStringForPreference("17:30", "24h", "en")).toBe("17:30");
		expect(formatTimeStringForPreference("08:00", "12h", "en")).toBe("8:00 AM");
		expect(formatTimeStringForPreference("17:30", "12h", "en")).toBe("5:30 PM");
	});

	it("writes a 12-hour wall time as the given language does and keeps 24-hour values", () => {
		expect(formatTimeStringForPreference("17:30", "12h", "de")).toBe("5:30 PM");
		expect(formatTimeStringForPreference("17:30", "12h", "el")).toBe("5:30 μ.μ.");
		expect(formatTimeStringForPreference("17:30", "12h", "tr")).toBe("ÖS 5:30");
		expect(formatTimeStringForPreference("00:05", "12h", "el")).toBe("12:05 π.μ.");
		expect(formatTimeStringForPreference("00:05", "24h", "el")).toBe("00:05");
	});

	it("returns invalid HH:mm strings unchanged", () => {
		expect(formatTimeStringForPreference("open", "12h", "en")).toBe("open");
		expect(formatTimeStringForPreference("25:99", "12h", "en")).toBe("25:99");
	});
});
