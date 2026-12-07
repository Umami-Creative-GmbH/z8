"use client";

import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { listStatutoryReviewsAction } from "@/app/[locale]/(app)/settings/contracts/statutory-review-actions";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { StatutoryReviewPageDomain } from "@/lib/statutory/review-domains";
import type {
	StatutoryReviewInbox,
	StatutoryReviewInboxItem,
	StatutoryReviewInboxNotice,
} from "@/lib/statutory/review-inbox";
import { reviewDomainLabel } from "./statutory-review-labels";
import { statutoryReviewInboxQueryKeys } from "./statutory-review-query-keys";

// How the Reviews & Conflicts sections read the review inbox (#2226). The cache holds one entry per
// review domain, so a deep link and a refresh after an acknowledgement ask for that domain alone;
// the domains asked for at the same moment (the page opening, a retry) share one read. A domain the
// inbox could not judge or present fails alone, and is retried alone.

type Translate = ReturnType<typeof useTranslate>["t"];
type PageResult = Awaited<ReturnType<typeof listStatutoryReviewsAction>>;

interface ReviewReadScope {
	readonly organizationId: string;
	readonly includeResolved: boolean;
}

interface Batch {
	readonly domains: Set<StatutoryReviewPageDomain>;
	readonly result: Promise<PageResult>;
}

/** One domain's cache entry. */
interface DomainRead {
	readonly items: readonly StatutoryReviewInboxItem[];
	/** Shown beside the items, never counted: the weeks the working-time average could not judge. */
	readonly notices: readonly StatutoryReviewInboxNotice[];
}

const itemsOf = (read: DomainRead) => read.items;

/** The reads about to start, by scope. */
const batches = new Map<string, Batch>();

/**
 * Reads `domain` together with every other domain of the same scope asked for by now. It waits for a
 * timer, not a microtask: the domains of a failed read retry on timers of their own.
 */
function readDomain(scope: ReviewReadScope, domain: StatutoryReviewPageDomain) {
	const key = `${scope.organizationId}:${scope.includeResolved}`;
	let batch = batches.get(key);
	if (!batch) {
		const domains = new Set<StatutoryReviewPageDomain>();
		const result = new Promise((resolve) => setTimeout(resolve)).then(() => {
			batches.delete(key);
			return listStatutoryReviewsAction({
				domains: [...domains],
				includeResolved: scope.includeResolved,
			});
		});
		batch = { domains, result };
		batches.set(key, batch);
	}
	batch.domains.add(domain);
	return batch.result;
}

/** The domain's items and notices; throws when the inbox could not judge or present the domain. */
function domainReadOf(
	inbox: StatutoryReviewInbox,
	domain: StatutoryReviewPageDomain,
	t: Translate,
): DomainRead {
	const summary = inbox.domains.find((candidate) => candidate.domain === domain);
	if (summary?.status !== "loaded" || inbox.unpresentedDomains.includes(domain)) {
		throw new Error(
			t(
				"settings.contracts.reviews.domainUnavailable",
				"Could not load the findings for {area}. There may be findings that are not shown here.",
				{ area: reviewDomainLabel(domain, t) },
			),
		);
	}
	return {
		items: inbox.items.filter((item) => item.reviewDomain === domain),
		notices: inbox.notices.filter((notice) => notice.reviewDomain === domain),
	};
}

function domainQuery(
	queryClient: QueryClient,
	t: Translate,
	scope: ReviewReadScope,
	domain: StatutoryReviewPageDomain,
) {
	const keyOf = (includeResolved: boolean) =>
		statutoryReviewInboxQueryKeys.read(scope.organizationId, domain, includeResolved);
	return {
		queryKey: keyOf(scope.includeResolved),
		queryFn: async () => {
			const result = await readDomain(scope, domain);
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return domainReadOf(result.data, domain, t);
		},
		// "Show resolved" keeps the rows on screen until the other list is there.
		placeholderData: () => queryClient.getQueryData<DomainRead>(keyOf(!scope.includeResolved)),
		staleTime: 30 * 1000,
	};
}

/** One review domain's items, for the sections of that domain. */
export function useStatutoryReviewDomain(
	input: ReviewReadScope & {
		readonly domain: StatutoryReviewPageDomain;
		/** `"always"`: read again whenever the section mounts, however fresh the cache. */
		readonly refetchOnMount?: "always";
	},
) {
	const { t } = useTranslate();
	return useQuery({
		...domainQuery(useQueryClient(), t, input, input.domain),
		refetchOnMount: input.refetchOnMount,
		select: itemsOf,
	});
}

/** The same entry with the domain's notices, for a section that shows them. */
export function useStatutoryReviewDomainWithNotices(
	input: ReviewReadScope & { readonly domain: StatutoryReviewPageDomain },
) {
	const { t } = useTranslate();
	return useQuery(domainQuery(useQueryClient(), t, input, input.domain));
}

/**
 * The same entries for several domains, for the limits to act on. These are never resolved, so
 * "Show resolved" reads only the domains again whose own sections read it here: all but maternity
 * protection, until #2228.
 */
export function useStatutoryLimitsToActOn(
	input: ReviewReadScope & { readonly domains: readonly StatutoryReviewPageDomain[] },
) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	return useQueries({
		queries: input.domains.map((domain) => ({
			...domainQuery(
				queryClient,
				t,
				{
					organizationId: input.organizationId,
					includeResolved: input.includeResolved && domain !== "maternity_protection",
				},
				domain,
			),
			select: itemsOf,
		})),
	});
}
