/** The page where employees connect their calendars; the OAuth routes return to it. */
export const CALENDAR_CONNECTIONS_PATH = "/settings/calendar-connections";

/**
 * Why connecting a calendar did not work. The address carries only the code, and
 * the page words it, so a crafted link cannot put its own text on the page.
 */
export const CONNECTION_ERRORS = [
	"cancelled",
	"expired",
	"not_allowed",
	"not_available",
	"failed",
] as const;
export type ConnectionError = (typeof CONNECTION_ERRORS)[number];

export type ConnectionResult =
	| { connected: "google" | "microsoft365" }
	| { error: ConnectionError };

/** What the address says about the last attempt; null when it says nothing we know. */
export function parseConnectionResult(params: {
	connected?: string | string[];
	error?: string | string[];
}): ConnectionResult | null {
	const { connected, error } = params;
	if (connected === "google" || connected === "microsoft365") return { connected };
	const known = CONNECTION_ERRORS.find((code) => code === error);
	return known ? { error: known } : null;
}
