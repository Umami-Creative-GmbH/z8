// ArbZG working-time average formatting: Reviews & Conflicts (#2128).

/**
 * Minutes as exact hours and minutes in the page language, e.g. "1,152 hr, 1 min" or
 * "1.152 Std., 1 Min.". Never rounded: a one-minute breach of the window must stay visible.
 */
export function exactHoursAndMinutes(totalMinutes: number, locale: string): string {
	const unit = (value: number, name: "hour" | "minute") =>
		new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(
			value,
		);
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours === 0) return unit(minutes, "minute");
	if (minutes === 0) return unit(hours, "hour");
	return new Intl.ListFormat(locale, { type: "unit", style: "short" }).format([
		unit(hours, "hour"),
		unit(minutes, "minute"),
	]);
}
