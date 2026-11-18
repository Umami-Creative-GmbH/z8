"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import {
	type ApprovalAccessRefusal,
	ApprovalCapabilityContext,
	type ApprovalSettingsCapability,
	useApprovalCapability,
} from "./approval-capability";

export function ApprovalCapabilityBoundary({
	capability,
	scope,
	children,
}: {
	capability: ApprovalSettingsCapability;
	scope: string;
	children: ReactNode;
}) {
	const parent = useApprovalCapability();
	if (parent?.capability === capability) return children;
	return (
		<ApprovalCapabilityGate key={scope} capability={capability} scope={scope}>
			{children}
		</ApprovalCapabilityGate>
	);
}

function ApprovalCapabilityGate({
	capability,
	scope,
	children,
}: {
	capability: ApprovalSettingsCapability;
	scope: string;
	children: ReactNode;
}) {
	const { t } = useTranslate();
	const client = useQueryClient();
	// A refusal outlives cached responses, tab remounts and server deliveries for this login.
	const queryKey = ["approval-settings-access-refusal", scope, capability];
	const { data: refusal } = useQuery<ApprovalAccessRefusal>({
		queryKey,
		queryFn: skipToken,
		gcTime: Infinity,
	});
	if (refusal) {
		return (
			<Alert variant="destructive">
				<AlertDescription>{actionErrorMessage(t, { code: refusal })}</AlertDescription>
			</Alert>
		);
	}
	return (
		<ApprovalCapabilityContext
			value={{
				capability,
				current: () => client.getQueryData(queryKey) === undefined,
				retire: (code) =>
					client.setQueryData<ApprovalAccessRefusal>(queryKey, (current) => current ?? code),
			}}
		>
			{children}
		</ApprovalCapabilityContext>
	);
}
