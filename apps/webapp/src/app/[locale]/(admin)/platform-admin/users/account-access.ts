import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ServerActionResult } from "@/lib/effect/result";

type AccessRefusal = Extract<ServerActionResult<unknown>, { success: false }> & {
	code: "AuthorizationError" | "AuthenticationError";
};

export function isAccountAccessRefusal(
	result: ServerActionResult<unknown>,
): result is AccessRefusal {
	return (
		!result.success &&
		(result.code === "AuthorizationError" || result.code === "AuthenticationError")
	);
}

export function accountListsKey(sessionId: string) {
	return ["admin-users", sessionId] as const;
}

export async function retireAccountLists(
	client: QueryClient,
	sessionId: string,
	refusal: AccessRefusal,
	activeRead?: { queryKey: QueryKey; signal: AbortSignal },
) {
	if (activeRead?.signal.aborted) return;
	const queryKey = accountListsKey(sessionId);
	// An access refusal applies to every filter for this login, including pending reads.
	await client.cancelQueries({
		queryKey,
		predicate: (query) => query.queryKey !== activeRead?.queryKey,
	});
	if (!activeRead?.signal.aborted) client.setQueriesData({ queryKey }, () => refusal);
}

export type ReportAccountAccessRefusal = (refusal: AccessRefusal) => void;
