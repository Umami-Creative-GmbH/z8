import { type QueryFunctionContext, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ServerActionResult } from "@/lib/effect/result";

type RefusalCode = "AuthenticationError" | "AuthorizationError";
type Refusal = {
	code: RefusalCode;
	read: () => Promise<ServerActionResult<unknown>>;
};
type Access = { revision: number; refusal?: Refusal };

const initialAccess: Access = { revision: 0 };
const auditReaders = new Set(["audit-logs", "audit-packages", "audit-requests", "audit-config"]);

function isRefusalCode(code: string | undefined): code is RefusalCode {
	return code === "AuthenticationError" || code === "AuthorizationError";
}

export function useAuditAccess(userId: string, organizationId: string) {
	const client = useQueryClient();
	const key = ["audit-access", organizationId, userId];
	// Keep withdrawal across tab and workspace remounts for this actor and organization.
	const { data: access } = useQuery<Access>({
		queryKey: key,
		queryFn: () => initialAccess,
		initialData: initialAccess,
		enabled: false,
		gcTime: Infinity,
	});
	const current = () => client.getQueryData<Access>(key)?.revision === access.revision;

	return {
		refusal: access.refusal,
		current,
		withdraw(refusal: Refusal) {
			if (!current()) return;
			client.setQueryData<Access>(key, { revision: access.revision + 1, refusal });
			// Destroying these queries aborts in-flight reads and drops every cached filter
			// and arrival for this workspace, including queries observed by hidden tabs.
			client.removeQueries({
				predicate: ({ queryKey: [reader, org, actor] }) =>
					org === organizationId &&
					actor === userId &&
					typeof reader === "string" &&
					auditReaders.has(reader),
			});
		},
		async retry(stillAdmitted: () => boolean) {
			const refusal = access.refusal;
			const canRecover = () =>
				client.getQueryData<Access>(key)?.refusal === refusal && stillAdmitted();
			if (!refusal || !canRecover()) return;
			await client
				.fetchQuery({
					queryKey: ["audit-access-retry", organizationId, userId, access.revision],
					retry: false,
					gcTime: 0,
					staleTime: 0,
					queryFn: async () => {
						const result = await refusal.read();
						if (canRecover()) {
							if (result.success) {
								client.setQueryData<Access>(key, { revision: access.revision });
							} else if (isRefusalCode(result.code)) {
								client.setQueryData<Access>(key, {
									...access,
									refusal: { ...refusal, code: result.code },
								});
							}
						}
						// Recovery proves admission. Mounted readers load their own fresh data.
						return null;
					},
				})
				.catch(() => {
					// An unavailable server cannot re-establish access.
				});
		},
	};
}

export type AuditReadAccess = Pick<ReturnType<typeof useAuditAccess>, "current" | "withdraw">;

export function assertAuditReadCurrent(access: AuditReadAccess | undefined, signal: AbortSignal) {
	signal.throwIfAborted();
	if (access && !access.current()) throw new Error("Audit read was retired");
}

export async function readAuditData<T>(
	access: AuditReadAccess | undefined,
	{ signal }: Pick<QueryFunctionContext, "signal">,
	read: () => Promise<ServerActionResult<T>>,
	mapTransportError?: (error: unknown) => Error,
) {
	assertAuditReadCurrent(access, signal);
	const result = await read().catch((error: unknown) => {
		assertAuditReadCurrent(access, signal);
		throw mapTransportError?.(error) ?? error;
	});
	assertAuditReadCurrent(access, signal);
	if (!result.success) {
		if (isRefusalCode(result.code)) access?.withdraw({ code: result.code, read });
		throw new Error(result.error);
	}
	return result;
}
