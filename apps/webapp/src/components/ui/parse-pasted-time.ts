import type { TimeFormat } from "@/lib/user-preferences/time-format";

type Period = "AM" | "PM";

/** Follows a time in German and says nothing about its period. */
const CLOCK_WORD = "uhr";

/** `5:30`, `05.30`, `0530` or `05:30:00`, with an optional word before or after it. */
const PASTED_TIME = /^(\D*?)(?:(\d{1,2})[:.](\d{2})(?::[0-5]\d)?|(\d{2})(\d{2}))(\D*)$/;

/** Ignores case, dots and spaces, so `p. m.`, `p.m.` and `PM` are the same. */
function normalizePeriod(text: string): string {
	return text.replace(/[.\s]/g, "").toLowerCase();
}

/** Whether text starts with a period or its first letters, such as `P`, `p.m. 5` or `ÖS 5:30`. */
export function startsLikePeriod(text: string, labels: Record<Period, string>): boolean {
	const word = normalizePeriod(/^\s*\p{L}[\p{L}.\s]*/u.exec(text)?.[0] ?? "");
	if (!word) return false;
	return ["am", "pm", normalizePeriod(labels.AM), normalizePeriod(labels.PM)].some((period) =>
		period.startsWith(word),
	);
}

/**
 * A pasted text as a stored `HH:mm` time, or null when it is not one whole time. A period may be
 * AM/PM or one of `labels`. A 12-hour time without one takes `currentPeriod` in the 12h setting.
 */
export function parsePastedTime(
	text: string,
	{
		timeFormat,
		currentPeriod,
		labels,
	}: { timeFormat: TimeFormat; currentPeriod: Period; labels: Record<Period, string> },
): string | null {
	const match = PASTED_TIME.exec(text.trim());
	if (!match) return null;

	const hour = Number(match[2] ?? match[4]);
	const minute = Number(match[3] ?? match[5]);
	if (hour > 23 || minute > 59) return null;

	const before = match[1].trim();
	const after = match[6].trim();
	if (before && after) return null;
	const around = before || after;
	const word = normalizePeriod(around);
	// Dots belong to a period; alone they make a date such as `5.12.`.
	if (word === "" && around !== "") return null;
	let period: Period | null = null;
	if (word === "am" || word === normalizePeriod(labels.AM)) period = "AM";
	else if (word === "pm" || word === normalizePeriod(labels.PM)) period = "PM";
	else if (word !== "" && !(before === "" && word === CLOCK_WORD)) return null;

	const isTwelveHourTime = hour >= 1 && hour <= 12;
	if (period && !isTwelveHourTime) return null;
	if (!period && timeFormat === "12h" && isTwelveHourTime) period = currentPeriod;

	const storedHour = period ? (hour % 12) + (period === "PM" ? 12 : 0) : hour;
	return `${String(storedHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
