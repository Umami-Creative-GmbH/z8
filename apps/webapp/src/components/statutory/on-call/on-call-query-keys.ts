/**
 * TanStack Query keys of the § 12 TzBfG on-call surfaces (#1992). Each starts with the organization
 * so cached findings never show under another organization; a prefix invalidates every view.
 */
import type { QueryClient } from "@tanstack/react-query";
import { invalidateStatutoryReviewViews } from "@/components/settings/contracts/statutory-review-query-keys";
import type { OnCallReferenceMethod } from "@/lib/statutory/on-call/reference-period";

/** Every employee's on-call status in the organization. */
export function onCallQueryScope(organizationId: string) {
	return ["statutory", "on-call", organizationId] as const;
}

/**
 * After a change to employment terms (one employee's or a batch's) or an employee agreement: every
 * employee's status and the on-call domain of Reviews & Conflicts judge anew, e.g. the notice of
 * terms with no frame recorded (#2133).
 */
export function invalidateOnCallViews(
	queryClient: QueryClient,
	organizationId: string,
): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: onCallQueryScope(organizationId) }),
		invalidateStatutoryReviewViews(queryClient, organizationId, "on_call"),
	]);
}

export function onCallStatusQueryKey(
	organizationId: string,
	employeeId: string,
	method: OnCallReferenceMethod,
) {
	return [...onCallQueryScope(organizationId), "status", employeeId, method] as const;
}
