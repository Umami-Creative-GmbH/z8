"use client";

import { type QueryClient, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { listStatutoryReviewsAction } from "@/app/[locale]/(app)/settings/contracts/statutory-review-actions";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { StatutoryReviewPageDomain } from "@/lib/statutory/review-domains";
import type { StatutoryReviewInbox, StatutoryReviewInboxItem } from "@/lib/statutory/review-inbox";
import { statutoryReviewInboxQueryKeys } from "./statutory-review-query-keys";

// How the Reviews & Conflicts sections read the review inbox (#2226). The cache holds one entry per
// review domain, so a deep link and a refresh after an acknowledgement ask for that domain alone;
// the domains asked for at the same moment (the page opening) share one read.

type Translate = ReturnType<typeof useTranslate>["t"];
type PageResult = Awaited<ReturnType<typeof listStatutoryReviewsAction>>;

interface ReviewReadScope {
	readonly organizationId: string;
	readonly includeResolved: boolean;
}

/** One review domain of the inbox, as its sections show it. */
export interface StatutoryReviewDomainPage {
	/** The domain could not be judged or presented: none of its items is listed. */
	readonly unavailable: boolean;
	readonly items: readonly StatutoryReviewInboxItem[];
}

interface Batch {
	readonly domains: Set<StatutoryReviewPageDomain>;
	readonly result: Promise<PageResult>;
}

/** The reads about to start, by scope. */
const batches = new Map<string, Batch>();

/** Reads `domain` together with every other domain of the same scope asked for in this turn. */
function readDomain(scope: ReviewReadScope, domain: StatutoryReviewPageDomain) {
	const key = `${scope.organizationId}:${scope.includeResolved}`;
	let batch = batches.get(key);
	if (!batch) {
		const domains = new Set<StatutoryReviewPageDomain>();
		const result = Promise.resolve().then(() => {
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

function domainPageOf(
	inbox: StatutoryReviewInbox,
	domain: StatutoryReviewPageDomain,
): StatutoryReviewDomainPage {
	const summary = inbox.domains.find((candidate) => candidate.domain === domain);
	return {
		unavailable: summary?.status !== "loaded" || inbox.unpresentedDomains.includes(domain),
		items: inbox.items.filter((item) => item.reviewDomain === domain),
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
		queryFn: async (): Promise<StatutoryReviewDomainPage> => {
			const result = await readDomain(scope, domain);
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return domainPageOf(result.data, domain);
		},
		// "Show resolved" keeps the rows on screen until the other list is there.
		placeholderData: () =>
			queryClient.getQueryData<StatutoryReviewDomainPage>(keyOf(!scope.includeResolved)),
		staleTime: 30 * 1000,
	};
}

/** One review domain's items, for the sections of that domain. */
export function useStatutoryReviewDomain(
	input: ReviewReadScope & { readonly domain: StatutoryReviewPageDomain },
) {
	const { t } = useTranslate();
	return useQuery(domainQuery(useQueryClient(), t, input, input.domain));
}

/**
 * The same entries for several domains, for the limits to act on. These are never resolved, so
 * "Show resolved" reads no domain again except Youth & Apprentice, whose own sections need it.
 */
export function useStatutoryReviewDomains(
	input: ReviewReadScope & { readonly domains: readonly StatutoryReviewPageDomain[] },
) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	return useQueries({
		queries: input.domains.map((domain) =>
			domainQuery(
				queryClient,
				t,
				{
					organizationId: input.organizationId,
					includeResolved: input.includeResolved && domain === "youth_apprentice",
				},
				domain,
			),
		),
	});
}
