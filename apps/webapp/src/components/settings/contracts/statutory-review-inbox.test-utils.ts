import { type StatutoryReviewDomain, statutoryReviewDomains } from "@/lib/statutory/review-domains";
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
	const unavailable = new Set(input.unavailable);
	const unpresented = new Set(input.unpresented);
	return async (request: PageRequest): Promise<{ success: true; data: StatutoryReviewInbox }> => {
		const domains = request.domains ?? statutoryReviewDomains;
		const selected = new Set(domains);
		return {
			success: true,
			data: {
				timezone: "Europe/Berlin",
				today: "2027-03-02",
				domains: domains.map((domain) => ({
					domain,
					status: unavailable.has(domain) ? "unavailable" : "loaded",
					critical: 0,
					warning: 0,
					pendingAcknowledgements: 0,
					staleAcknowledgements: 0,
				})),
				items: items.filter((item) => selected.has(item.reviewDomain)),
				unpresentedDomains: domains.filter((domain) => unpresented.has(domain)),
				notices: (input.notices ?? []).filter((notice) => selected.has(notice.reviewDomain)),
			},
		};
	};
}
