import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant, parsePlainDate } from "./temporal-core";

const built = vi.hoisted(() => [] as string[]);

// Records every formatter the module builds; each one still formats for real.
vi.mock("temporal-polyfill", async (importOriginal) => {
	const actual = await importOriginal<typeof import("temporal-polyfill")>();
	const { DateTimeFormat } = (actual as unknown as { Intl: typeof Intl }).Intl;
	class RecordedDateTimeFormat extends DateTimeFormat {
		constructor(locale: string, options: Intl.DateTimeFormatOptions) {
			super(locale, options);
			built.push(locale);
		}
	}
	return { ...actual, Intl: { DateTimeFormat: RecordedDateTimeFormat } };
});

const start = parsePlainDate("2026-03-02");
const end = parsePlainDate("2026-03-03");
const instant = parseInstant("2026-04-27T06:00:00Z");
const later = parseInstant("2026-04-28T06:00:00Z");

describe("formatter reuse", () => {
	let format: typeof import("./temporal-format");

	beforeEach(async () => {
		// A fresh module, so each test starts with an empty cache.
		vi.resetModules();
		format = await import("./temporal-format");
		built.length = 0;
	});

	it("builds one formatter for repeated calls with the same locale, options and zone", () => {
		const berlin = { locale: "de", timezone: "Europe/Berlin", timeFormat: "24h" } as const;
		for (let call = 0; call < 3; call++) {
			expect(format.formatPlainDate(start, "de", "dateMedium")).toBe("2. März 2026");
			expect(format.formatPlainDateRange(start, end, "de", "dateMedium")).toBe("2.–3. März 2026");
		}
		expect(built).toHaveLength(1);

		for (let call = 0; call < 3; call++) format.formatInstant(instant, berlin, "time");
		expect(built).toHaveLength(2);

		for (let call = 0; call < 3; call++) format.formatInstantRange(instant, later, berlin);
		expect(built).toHaveLength(3);
	});

	it("keeps locales, presets, zones and hour cycles apart", () => {
		const time = (locale: string, timezone: string, timeFormat: "12h" | "24h") =>
			format.formatInstant(instant, { locale, timezone, timeFormat }, "time").replace(/\s/gu, " ");

		// Twice: the second round reads every formatter from the cache.
		for (let round = 0; round < 2; round++) {
			expect(format.formatPlainDate(start, "de", "dateMedium")).toBe("2. März 2026");
			expect(format.formatPlainDate(start, "en", "dateMedium")).toBe("Mar 2, 2026");
			expect(format.formatPlainDate(start, "en", "monthYear")).toBe("March 2026");
			expect(time("en", "UTC", "24h")).toBe("06:00");
			expect(time("en", "Europe/Berlin", "24h")).toBe("08:00");
			expect(time("en", "Europe/Berlin", "12h")).toBe("8:00 AM");
		}
		expect(built).toHaveLength(6);
	});

	it("drops the least recently used formatter once 256 are kept", () => {
		const inOffset = (offsetMinutes: number) =>
			format.formatCapturedOffsetInstant(instant, {
				locale: "en",
				timeFormat: "24h",
				offsetMinutes,
			});
		for (let offset = 0; offset < 256; offset++) inOffset(offset);
		inOffset(0);
		expect(built).toHaveLength(256);

		inOffset(256);
		expect(built).toHaveLength(257);
		inOffset(0);
		expect(built).toHaveLength(257);
		inOffset(1);
		expect(built).toHaveLength(258);
	});
});
