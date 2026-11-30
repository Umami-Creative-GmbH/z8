/** A free day that could replace a worked day, with the rest beside it (#2126). Client-safe. */
export interface ReplacementRestDay {
	/** `YYYY-MM-DD`. */
	readonly date: string;
	/** The § 5 rest that applies on it, in minutes. */
	readonly requiredMinutes: number;
	readonly before: ReplacementRestMinutes;
	readonly after: ReplacementRestMinutes;
}

/**
 * Whole minutes of rest on a side, at most the minutes it needs; `running` while a clock-in still
 * running keeps it short (its end moves with now); null while days without a roster leave it open.
 */
export type ReplacementRestMinutes = number | "running" | null;

/** Whether a listed day has the rest on either side: another worked day takes it. */
export function hasAdjacentRest(day: ReplacementRestDay): boolean {
	return day.before === day.requiredMinutes || day.after === day.requiredMinutes;
}

/** Whether a listed day has the rest on either side, or could have it on one no roster covers yet. */
export function couldHaveAdjacentRest(day: ReplacementRestDay): boolean {
	return hasAdjacentRest(day) || day.before === null || day.after === null;
}
