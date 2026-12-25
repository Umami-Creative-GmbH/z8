import * as TemporalPolyfill from "temporal-polyfill";
import { parseTimeZone } from "../timezone/validation";
import type { Instant, PlainDate } from "./temporal-core";

export type DateTimeFormatPreset =
	| "dateShort"
	| "dateMedium"
	| "dateTimeMedium"
	| "time"
	| "timeWithSeconds";

export type PlainDateFormatPreset =
	| "dateShort"
	| "dateMedium"
	| "monthDay"
	| "monthDayLong"
	| "monthLong"
	| "monthYear"
	| "monthYearShort"
	| "weekdayShort"
	| "weekdayLong"
	| "weekdayMonthDay"
	| "weekdayMonthDayLong"
	| "weekdayDateLong";

export interface DisplayContext {
	locale: string;
	timezone: string;
	timeFormat: "12h" | "24h";
}

export interface LocalMinuteFields {
	date: string;
	time: string;
}

// temporal-spec 1.0.0 declares this runtime export as a namespace without its constructor value.
const TemporalDateTimeFormat = (
	TemporalPolyfill as unknown as {
		Intl: {
			DateTimeFormat: new (
				locale: string,
				options: Intl.DateTimeFormatOptions,
			) => {
				format(value: Instant | PlainDate): string;
				formatRange(start: PlainDate, end: PlainDate): string;
				formatRange(start: Instant, end: Instant): string;
			};
		};
	}
).Intl.DateTimeFormat;

/** Enough for every preset in many locales and zones; a server meets more over its lifetime. */
const MAX_CACHED_FORMATTERS = 256;
const formatters = new Map<string, InstanceType<typeof TemporalDateTimeFormat>>();

/**
 * The formatter of a locale and its options (the zone included), reused across calls: building one
 * costs far more than formatting with it. The least recently used one makes room for a new one.
 */
function getFormatter(locale: string, options: Intl.DateTimeFormatOptions) {
	const key = JSON.stringify([locale, options]);
	const formatter = formatters.get(key) ?? new TemporalDateTimeFormat(locale, options);
	formatters.delete(key);
	formatters.set(key, formatter);
	if (formatters.size > MAX_CACHED_FORMATTERS) {
		const [leastRecentlyUsed] = formatters.keys();
		if (leastRecentlyUsed !== undefined) formatters.delete(leastRecentlyUsed);
	}
	return formatter;
}

const DATE_TIME_FORMAT_OPTIONS: Readonly<Record<DateTimeFormatPreset, Intl.DateTimeFormatOptions>> =
	{
		dateShort: { year: "numeric", month: "numeric", day: "numeric" },
		dateMedium: { year: "numeric", month: "short", day: "numeric" },
		dateTimeMedium: {
			year: "numeric",
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
		},
		time: { hour: "numeric", minute: "2-digit" },
		timeWithSeconds: { hour: "numeric", minute: "2-digit", second: "2-digit" },
	};

const PLAIN_DATE_FORMAT_OPTIONS: Readonly<
	Record<PlainDateFormatPreset, Intl.DateTimeFormatOptions>
> = {
	dateShort: { year: "numeric", month: "numeric", day: "numeric" },
	dateMedium: { year: "numeric", month: "short", day: "numeric" },
	monthDay: { month: "short", day: "numeric" },
	monthDayLong: { month: "long", day: "numeric" },
	monthLong: { month: "long" },
	monthYear: { year: "numeric", month: "long" },
	monthYearShort: { year: "numeric", month: "short" },
	weekdayShort: { weekday: "short" },
	weekdayLong: { weekday: "long" },
	weekdayMonthDay: { weekday: "short", month: "short", day: "numeric" },
	weekdayMonthDayLong: { weekday: "long", month: "long", day: "numeric" },
	weekdayDateLong: { weekday: "long", year: "numeric", month: "long", day: "numeric" },
};

const TIME_PRESETS: ReadonlySet<DateTimeFormatPreset> = new Set([
	"dateTimeMedium",
	"time",
	"timeWithSeconds",
]);
const MAX_FIXED_OFFSET_MINUTES = 23 * 60 + 59;

/** The hour cycle a locale uses by default, for readers without a time-format preference. */
export function localeDefaultTimeFormat(locale: string): "12h" | "24h" {
	try {
		return new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12
			? "12h"
			: "24h";
	} catch {
		return "24h";
	}
}

export function formatInstant(
	instant: Instant,
	context: DisplayContext,
	preset: DateTimeFormatPreset,
): string {
	const timezone = parseTimeZone(context.timezone);
	const options: Intl.DateTimeFormatOptions = {
		...DATE_TIME_FORMAT_OPTIONS[preset],
		timeZone: timezone,
		...(TIME_PRESETS.has(preset)
			? {
					// ICU versions differ on numeric 24-hour padding; make the display contract explicit.
					hour: context.timeFormat === "24h" ? "2-digit" : "numeric",
					hour12: context.timeFormat === "12h",
				}
			: {}),
	};

	return getFormatter(context.locale, options).format(instant);
}

/**
 * Two instants as one range in an explicit zone: the locale's own medium date and short time,
 * with its own hour cycle, for readers without a time-format preference.
 */
export function formatInstantRange(
	start: Instant,
	end: Instant,
	context: Pick<DisplayContext, "locale" | "timezone">,
): string {
	return getFormatter(context.locale, {
		dateStyle: "medium",
		timeStyle: "short",
		timeZone: parseTimeZone(context.timezone),
	}).formatRange(start, end);
}

export function getInstantLocalMinuteFields(instant: Instant, timezone: string): LocalMinuteFields {
	const local = instant.toZonedDateTimeISO(parseTimeZone(timezone));
	return {
		date: local.toPlainDate().toString(),
		time: `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`,
	};
}

export function formatPlainDate(
	date: PlainDate,
	locale: string,
	preset: PlainDateFormatPreset,
): string {
	return getFormatter(locale, PLAIN_DATE_FORMAT_OPTIONS[preset]).format(date);
}

/** Two plain calendar days as one range in the locale, e.g. "12–14 Oct 2026"; one day once. */
export function formatPlainDateRange(
	start: PlainDate,
	end: PlainDate,
	locale: string,
	preset: PlainDateFormatPreset,
): string {
	const format = getFormatter(locale, PLAIN_DATE_FORMAT_OPTIONS[preset]);
	return start.equals(end) ? format.format(start) : format.formatRange(start, end);
}

export function formatUtcOffset(offsetMinutes: number): string {
	return `UTC${offsetMinutesToTimeZoneId(offsetMinutes)}`;
}

export function offsetMinutesToTimeZoneId(offsetMinutes: number): string {
	if (!Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > MAX_FIXED_OFFSET_MINUTES) {
		throw new RangeError("UTC offset must be an integer from -1439 through 1439 minutes");
	}

	const sign = offsetMinutes >= 0 ? "+" : "-";
	const absoluteMinutes = Math.abs(offsetMinutes);
	const hours = String(Math.floor(absoluteMinutes / 60)).padStart(2, "0");
	const minutes = String(absoluteMinutes % 60).padStart(2, "0");
	const timezone = `${sign}${hours}:${minutes}`;

	parseTimeZone(timezone);
	return timezone;
}

/**
 * The work-local day an instant falls on, at the UTC offset captured with the
 * work (never the viewer's time zone; `docs/refs/timekeeping.md`).
 */
export function workDayOf(instant: Instant, offsetMinutes: number): PlainDate {
	return instant.toZonedDateTimeISO(offsetMinutesToTimeZoneId(offsetMinutes)).toPlainDate();
}

export function formatCapturedOffsetInstant(
	instant: Instant,
	context: {
		locale: string;
		timeFormat: "12h" | "24h";
		offsetMinutes: number;
		preset?: DateTimeFormatPreset;
	},
): string {
	return formatInstant(
		instant,
		{
			locale: context.locale,
			timeFormat: context.timeFormat,
			timezone: offsetMinutesToTimeZoneId(context.offsetMinutes),
		},
		context.preset ?? "dateTimeMedium",
	);
}
