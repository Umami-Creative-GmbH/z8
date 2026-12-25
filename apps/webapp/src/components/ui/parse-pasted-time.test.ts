import { describe, expect, it } from "vitest";
import { getDayPeriodLabels } from "@/lib/user-preferences/time-format";
import { parsePastedTime } from "./parse-pasted-time";

function parse(
	text: string,
	{
		timeFormat = "12h",
		currentPeriod = "AM",
		locale = "en",
	}: {
		timeFormat?: "12h" | "24h";
		currentPeriod?: "AM" | "PM";
		locale?: string;
	} = {},
) {
	return parsePastedTime(text, {
		timeFormat,
		currentPeriod,
		labels: getDayPeriodLabels(locale),
	});
}

describe("parsePastedTime", () => {
	it.each([
		["05:30 PM", "17:30"],
		["5:30 PM", "17:30"],
		["5:30pm", "17:30"],
		["5:30 p.m.", "17:30"],
		["5:30 p. m.", "17:30"],
		["PM 5:30", "17:30"],
		["0530 PM", "17:30"],
		["5.30 PM", "17:30"],
		["  5:30:45 PM\n", "17:30"],
		["5:30\u202fPM", "17:30"],
		["12:00 AM", "00:00"],
		["12:00 PM", "12:00"],
		["17:30", "17:30"],
		["00:15", "00:15"],
	])("reads %j the same in both settings", (text, stored) => {
		expect(parse(text, { timeFormat: "12h" })).toBe(stored);
		expect(parse(text, { timeFormat: "24h" })).toBe(stored);
	});

	it("takes the shown period for a 12-hour time without one, only in the 12h setting", () => {
		expect(parse("8:00", { currentPeriod: "AM" })).toBe("08:00");
		expect(parse("8:00", { currentPeriod: "PM" })).toBe("20:00");
		expect(parse("12:00", { currentPeriod: "AM" })).toBe("00:00");
		expect(parse("8:00", { currentPeriod: "PM", timeFormat: "24h" })).toBe("08:00");
	});

	it("reads the German Uhr after a time like no word at all", () => {
		expect(parse("17:30 Uhr", { locale: "de" })).toBe("17:30");
		expect(parse("17.30 uhr", { locale: "de", timeFormat: "24h" })).toBe("17:30");
		expect(parse("5:30 Uhr", { locale: "de", timeFormat: "24h" })).toBe("05:30");
		expect(parse("5:30 Uhr", { locale: "de", currentPeriod: "PM" })).toBe("17:30");
	});

	it("reads the app language's period before or after the time, and English in every language", () => {
		expect(parse("ÖS 5:30", { locale: "tr" })).toBe("17:30");
		expect(parse("5:30 μ.μ.", { locale: "el" })).toBe("17:30");
		expect(parse("5:30 π.μ.", { locale: "el", currentPeriod: "PM" })).toBe("05:30");
		expect(parse("5:30 PM", { locale: "el" })).toBe("17:30");
	});

	it.each([
		"",
		"5",
		"5 PM",
		"05:3",
		"25:00",
		"17:60",
		"17:30 PM",
		"0:30 AM",
		"Uhr",
		".5.26",
		"P 5:30 M",
		"5.12.",
		"-5:30",
		"5:30 -",
		"5:30 PM Uhr",
		"5:30 h",
		"AM 5:30 PM",
		"5:30 - 6:30",
		"05.10.2026",
		"05.10.20",
	])("leaves %j to the field", (text) => {
		expect(parse(text)).toBeNull();
	});
});
