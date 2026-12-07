import {
	type StatutoryReviewDomain,
	statutoryReviewPageDomains,
} from "@/lib/statutory/review-domains";
import type {
	StatutoryReviewInbox,
	StatutoryReviewInboxItem,
	StatutoryReviewInboxNotice,
} from "@/lib/statutory/review-inbox";

// Typed review inbox reads for the section tests: what `listStatutoryReviewsAction` answers.

type PageRequest = { readonly domains?: readonly StatutoryReviewDomain[] };

/** The page action's answer to a request: the items and notices of the domains it asks for. */
export function reviewInboxPage(
	items: readonly StatutoryReviewInboxItem[],
	input: {
		readonly unavailable?: readonly StatutoryReviewDomain[];
		readonly unpresented?: readonly StatutoryReviewDomain[];
		readonly notices?: readonly StatutoryReviewInboxNotice[];
	} = {},
) {
	return async (request: PageRequest): Promise<{ success: true; data: StatutoryReviewInbox }> => {
		const domains = request.domains ?? statutoryReviewPageDomains;
		return {
			success: true,
			data: {
				timezone: "Europe/Berlin",
				today: "2027-03-02",
				domains: domains.map((domain) => ({
					domain,
					status: input.unavailable?.includes(domain) ? "unavailable" : "loaded",
					critical: 0,
					warning: 0,
					pendingAcknowledgements: 0,
					staleAcknowledgements: 0,
				})),
				items: items.filter((item) => domains.includes(item.reviewDomain)),
				unpresentedDomains: domains.filter((domain) => input.unpresented?.includes(domain)),
				notices: (input.notices ?? []).filter((notice) => domains.includes(notice.reviewDomain)),
			},
		};
	};
}
