import { Temporal } from "temporal-polyfill";

export type TimeFormat = "24h" | "12h";

export const DEFAULT_TIME_FORMAT: TimeFormat = "24h";

export const TIME_FORMAT_OPTIONS: Array<{ value: TimeFormat; label: string; example: string }> = [
	{ value: "24h", label: "24-hour", example: "08:00" },
	{ value: "12h", label: "12-hour", example: "8:00 AM" },
];

export function isTimeFormat(value: unknown): value is TimeFormat {
	return value === "24h" || value === "12h";
}

export function normalizeTimeFormat(value: unknown): TimeFormat {
	return isTimeFormat(value) ? value : DEFAULT_TIME_FORMAT;
}

export function timeFormatToPickerType(timeFormat: TimeFormat): "24h" | "12h" {
	return timeFormat;
}

export function getTimeFormatDateTimeOptions(timeFormat: TimeFormat): Intl.DateTimeFormatOptions {
	return timeFormat === "12h"
		? { hour: "numeric", minute: "2-digit", hour12: true }
		: { hour: "2-digit", minute: "2-digit", hour12: false };
}

/** AM and PM as the given language writes them in 12h times, for controls that show them alone. */
export function getDayPeriodLabels(locale: string): Record<"AM" | "PM", string> {
	const format = new Intl.DateTimeFormat(locale, {
		hour: "numeric",
		hour12: true,
		timeZone: "UTC",
	});
	const label = (hour: number, fallback: string) =>
		format.formatToParts(Date.UTC(2000, 0, 1, hour)).find((part) => part.type === "dayPeriod")
			?.value ?? fallback;
	return { AM: label(9, "AM"), PM: label(15, "PM") };
}

/**
 * A stored `HH:mm` wall-clock time in the reader's 12h/24h preference and app language. It is no
 * instant, so no time zone applies. Anything else is returned unchanged.
 */
export function formatTimeStringForPreference(
	value: string,
	timeFormat: TimeFormat,
	locale: string,
): string {
	const match = /^(\d{2}):(\d{2})$/.exec(value);
	if (!match) {
		return value;
	}

	const hour = Number(match[1]);
	const minute = Number(match[2]);
	if (hour > 23 || minute > 59) {
		return value;
	}

	if (timeFormat === "24h") {
		return value;
	}

	return new Temporal.PlainTime(hour, minute).toLocaleString(
		locale,
		getTimeFormatDateTimeOptions(timeFormat),
	);
}
