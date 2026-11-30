/**
 * What an acknowledgement of an annual free-Sunday finding (#2123) documents, and whether it still
 * documents the finding as judged now. Like a Minijob month, the state is judged beyond the
 * fingerprint: the fingerprint hashes the worked Sundays themselves, so it also changes when one
 * drops out (a planned Sunday nobody worked is free once it passed), which only improves things.
 */
import type { StatutoryAcknowledgementState } from "../acknowledgements";

/** The figures a review documents, recorded in the acknowledgement's metadata. */
export interface SundayRestDocumentedReview {
	/** The worked Sundays (`YYYY-MM-DD`), sorted. */
	readonly workedSundayDates: readonly string[];
	readonly coveredSundays: number;
	readonly requiredFreeSundays: number;
}

/** The review an acknowledgement's metadata documents; null for one recorded without it. */
export function documentedReviewOf(
	metadata: Readonly<Record<string, unknown>>,
): SundayRestDocumentedReview | null {
	const { workedSundayDates, coveredSundays, requiredFreeSundays } = metadata;
	if (
		!Array.isArray(workedSundayDates) ||
		!workedSundayDates.every((date) => typeof date === "string") ||
		typeof coveredSundays !== "number" ||
		typeof requiredFreeSundays !== "number"
	) {
		return null;
	}
	return { workedSundayDates, coveredSundays, requiredFreeSundays };
}

/**
 * Current while the fingerprint matches, and for an annual finding also while the newest
 * acknowledgement documents the same covered Sundays and requirement and every Sunday worked now:
 * fewer worked Sundays never make a review stale, a worked Sunday it never saw does. Other findings
 * (`judged` null: a missing replacement day) follow the fingerprint alone.
 */
export function sundayRestAcknowledgementStatus(
	judged: SundayRestDocumentedReview | null,
	state: StatutoryAcknowledgementState,
): StatutoryAcknowledgementState["status"] {
	if (state.status !== "stale" || !judged) return state.status;
	const documented = documentedReviewOf(state.latest.metadata);
	if (
		!documented ||
		documented.coveredSundays !== judged.coveredSundays ||
		documented.requiredFreeSundays !== judged.requiredFreeSundays
	) {
		return "stale";
	}
	const seen = new Set(documented.workedSundayDates);
	return judged.workedSundayDates.every((date) => seen.has(date)) ? "current" : "stale";
}
