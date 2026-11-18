import { createContext, use } from "react";
import type { ServerActionResult } from "@/lib/effect/result";

export type ApprovalSettingsCapability = "policies" | "escalation";
export type ApprovalAccessRefusal = "AuthenticationError" | "AuthorizationError";

export const ApprovalCapabilityContext = createContext<{
	capability: ApprovalSettingsCapability;
	current: () => boolean;
	retire: (code: ApprovalAccessRefusal) => void;
} | null>(null);

export function useApprovalCapability() {
	return use(ApprovalCapabilityContext);
}

export function isApprovalAccessRefusal(code: string | undefined): code is ApprovalAccessRefusal {
	return code === "AuthenticationError" || code === "AuthorizationError";
}

export function useGuardedApprovalRead() {
	const access = useApprovalCapability();
	return async function read<T>(action: () => Promise<ServerActionResult<T>>) {
		if (access && !access.current()) return null;
		const result = await action();
		if (result.success) return !access || access.current() ? result.data : null;
		if (isApprovalAccessRefusal(result.code)) {
			access?.retire(result.code);
			return null;
		}
		throw new Error("Approval settings read failed");
	};
}
