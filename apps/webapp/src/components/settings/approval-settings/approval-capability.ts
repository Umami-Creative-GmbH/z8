import { CancelledError } from "@tanstack/react-query";
import { createContext, use } from "react";
import type { ServerActionResult } from "@/lib/effect/result";

export type ApprovalSettingsCapability = "policies" | "escalation";
export type ApprovalAccessRefusal = "AuthenticationError" | "AuthorizationError";
export type ApprovalAccessProbe = () => Promise<ServerActionResult<unknown>>;

export const ApprovalCapabilityContext = createContext<{
	capability: ApprovalSettingsCapability;
	version: number;
	current: () => boolean;
	readCurrent: () => boolean;
	retire: (code: ApprovalAccessRefusal, verify: ApprovalAccessProbe) => void;
} | null>(null);

export function useApprovalCapability() {
	return use(ApprovalCapabilityContext);
}

export function isApprovalAccessRefusal(code: string | undefined): code is ApprovalAccessRefusal {
	return code === "AuthenticationError" || code === "AuthorizationError";
}

export async function readApprovalWhileCurrent<T>(
	read: () => Promise<T>,
	current?: () => boolean,
): Promise<T> {
	const assertCurrent = () => {
		if (current && !current()) throw new CancelledError({ revert: true });
	};
	assertCurrent();
	const result = await read().catch((error: unknown) => {
		assertCurrent();
		throw error;
	});
	assertCurrent();
	return result;
}

export function useGuardedApprovalRead() {
	const access = useApprovalCapability();
	return async function read<T>(action: () => Promise<ServerActionResult<T>>) {
		const result = await readApprovalWhileCurrent(action, access?.readCurrent);
		if (result.success) return result.data;
		if (isApprovalAccessRefusal(result.code)) {
			access?.retire(result.code, action);
			return null;
		}
		throw new Error("Approval settings read failed");
	};
}
