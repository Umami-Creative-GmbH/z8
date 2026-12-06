/**
 * The per-domain counts of the statutory review inbox (#1994), pure: no server imports, so the
 * Compliance Command Center's tests build realistic summaries from items.
 */
import type { StatutoryReviewDomain } from "./review-domains";
import type { StatutoryReviewDomainSummary, StatutoryReviewInboxItem } from "./review-inbox";

/** What the counts read of a judged subject (an inbox item has it too). */
export type StatutoryReviewCounted = Pick<
	StatutoryReviewInboxItem,
	"reviewDomain" | "kind" | "severity" | "acknowledgementStatus" | "acknowledgeable"
>;

/** Whether an item still needs an org admin: not documented by an acknowledgement. */
export function isOpenStatutoryReviewItem(
	item: Pick<StatutoryReviewInboxItem, "severity" | "acknowledgementStatus">,
): boolean {
	return item.severity !== "info" && item.acknowledgementStatus !== "current";
}

/**
 * Whether a subject counts at all: a notice shown on the page, such as on-call terms with no frame
 * recorded (#2133), never does.
 */
export function isCountedStatutoryReview(item: StatutoryReviewCounted): boolean {
	return item.kind !== "on_call_frame_unrecorded";
}

/**
 * A domain's open findings by severity, and among them the pending and stale acknowledgements:
 * every pending or stale acknowledgement belongs to an open critical or warning finding an org
 * admin can document, so they never outnumber the findings. A finding that cannot be acknowledged
 * stays open but is neither (#2196).
 */
export function summarizeStatutoryReviewDomain(
	domain: StatutoryReviewDomain,
	items: readonly StatutoryReviewCounted[],
): StatutoryReviewDomainSummary {
	const open = items.filter(
		(item) =>
			item.reviewDomain === domain &&
			isCountedStatutoryReview(item) &&
			isOpenStatutoryReviewItem(item),
	);
	const acknowledgeable = open.filter((item) => item.acknowledgeable);
	return {
		domain,
		status: "loaded",
		critical: open.filter((item) => item.severity === "critical").length,
		warning: open.filter((item) => item.severity === "warning").length,
		pendingAcknowledgements: acknowledgeable.filter((item) => item.acknowledgementStatus === "none")
			.length,
		staleAcknowledgements: acknowledgeable.filter((item) => item.acknowledgementStatus === "stale")
			.length,
	};
}
