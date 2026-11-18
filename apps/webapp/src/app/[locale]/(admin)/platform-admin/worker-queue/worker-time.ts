import { Temporal } from "temporal-polyfill";

/** Queue evidence is an instant. UTC display does not redefine the worker's cron timezone. */
export function formatWorkerInstant(value: string | number | null, locale: string): string {
	if (value === null) return "—";
	try {
		const instant =
			typeof value === "number"
				? Temporal.Instant.fromEpochMilliseconds(value)
				: Temporal.Instant.from(value);
		return `${instant.toZonedDateTimeISO("UTC").toLocaleString(locale, {
			year: "numeric",
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		})} UTC`;
	} catch {
		return "—";
	}
}
