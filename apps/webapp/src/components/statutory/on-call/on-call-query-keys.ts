/**
 * TanStack Query keys of the § 12 TzBfG on-call surfaces (#1992). Each starts with the organization
 * so cached findings never show under another organization; a prefix invalidates every view.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { OnCallReferenceMethod } from "@/lib/statutory/on-call/reference-period";

/** Every on-call query of the organization: the reviews list and each employee's status. */
export function onCallQueryScope(organizationId: string) {
	return ["statutory", "on-call", organizationId] as const;
}

/**
 * After a change to employment terms (one employee's or a batch's): the reviews list and every
 * employee's status judge anew, e.g. the notice of terms with no frame recorded (#2133).
 */
export function invalidateOnCallViews(
	queryClient: QueryClient,
	organizationId: string,
): Promise<void> {
	return queryClient.invalidateQueries({ queryKey: onCallQueryScope(organizationId) });
}

export function onCallReviewsQueryKey(organizationId: string) {
	return [...onCallQueryScope(organizationId), "reviews"] as const;
}

export function onCallStatusQueryKey(
	organizationId: string,
	employeeId: string,
	method: OnCallReferenceMethod,
) {
	return [...onCallQueryScope(organizationId), "status", employeeId, method] as const;
}
