import { Settings } from "luxon";
import { afterEach, describe, expect, it } from "vitest";
import { formatDateInZone, formatTimeInZone, getTimezoneAbbreviation } from "./timezone-utils";

const originalNow = Settings.now;
const originalLocale = Settings.defaultLocale;

afterEach(() => {
	Settings.now = originalNow;
	Settings.defaultLocale = originalLocale;
});

describe("formatting in a zone", () => {
	const instant = "2026-10-31T23:30:00Z";

	it("writes the date in the given language and zone", () => {
		expect(formatDateInZone(instant, "UTC", "en")).toBe("Sat, Oct 31");
		expect(formatDateInZone(instant, "UTC", "de")).toBe("Sa., 31. Okt.");
		expect(formatDateInZone(instant, "Europe/Berlin", "en")).toBe("Sun, Nov 1");
	});

	it("keeps the 12h and 24h preference in every language", () => {
		const time = (locale: string, timeFormat: "12h" | "24h") =>
			formatTimeInZone(instant, "UTC", locale, false, timeFormat).replace(/\s/g, " ");

		expect(time("en", "12h")).toBe("11:30 PM");
		expect(time("ja", "12h")).toBe("午後11:30");
		expect(time("en", "24h")).toBe("23:30");
		expect(time("ja", "24h")).toBe("23:30");
	});
});

describe("getTimezoneAbbreviation", () => {
	it("returns a stable timezone label across server and browser locales", () => {
		Settings.now = () => Date.parse("2026-05-29T12:00:00.000Z");

		Settings.defaultLocale = "en-US";
		const serverLabel = getTimezoneAbbreviation("Europe/Berlin");

		Settings.defaultLocale = "de-DE";
		const clientLabel = getTimezoneAbbreviation("Europe/Berlin");

		expect(clientLabel).toBe(serverLabel);
	});
});
