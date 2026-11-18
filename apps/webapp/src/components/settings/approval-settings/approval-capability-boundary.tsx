"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import {
	type ApprovalAccessRefusal,
	type ApprovalAccessProbe,
	ApprovalCapabilityContext,
	type ApprovalSettingsCapability,
	isApprovalAccessRefusal,
	readApprovalWhileCurrent,
	useApprovalCapability,
} from "./approval-capability";
import { ApprovalSettingsReadFailure } from "./approval-settings-read-failure";

type Refusal = { code: ApprovalAccessRefusal; readId: string; verify: ApprovalAccessProbe };
type Access = {
	readId: string;
	previousReadIds: readonly string[];
	version: number;
	refusal?: Refusal;
};

export function ApprovalCapabilityBoundary({
	capability,
	scope,
	readId = "standalone",
	active = true,
	children,
}: {
	capability: ApprovalSettingsCapability;
	scope: string;
	readId?: string;
	active?: boolean;
	children: ReactNode;
}) {
	const parent = useApprovalCapability();
	if (parent?.capability === capability) return children;
	return (
		<ApprovalCapabilityGate key={scope} {...{ capability, scope, readId, active }}>
			{children}
		</ApprovalCapabilityGate>
	);
}

function ApprovalCapabilityGate({
	capability,
	scope,
	readId,
	active,
	children,
}: {
	capability: ApprovalSettingsCapability;
	scope: string;
	readId: string;
	active: boolean;
	children: ReactNode;
}) {
	const { t } = useTranslate();
	const client = useQueryClient();
	const queryKey = useMemo(
		() => ["approval-settings-access", scope, capability],
		[scope, capability],
	);
	const initialAccess: Access = { readId, previousReadIds: [], version: 0 };
	const { data: access = initialAccess } = useQuery<Access>({
		queryKey,
		queryFn: skipToken,
		initialData: initialAccess,
		gcTime: Infinity,
	});
	const live = useRef(false);
	useLayoutEffect(() => {
		live.current = active;
		if (active) {
			client.setQueryData<Access>(queryKey, (previous) => {
				if (!previous || previous.readId === readId || previous.previousReadIds.includes(readId)) {
					return previous;
				}
				return {
					...previous,
					readId,
					previousReadIds: [...previous.previousReadIds, previous.readId],
				};
			});
		}
		return () => {
			live.current = false;
		};
	}, [active, client, queryKey, readId]);

	const { refusal, version } = access;
	const recovery = useQuery({
		queryKey: ["approval-settings-access-check", scope, capability, readId, version],
		// A newly observed server delivery can request a fresh check, but it cannot clear refusal itself.
		enabled:
			active && access.readId === readId && refusal !== undefined && refusal.readId !== readId,
		staleTime: Infinity,
		retry: false,
		queryFn: async ({ signal }) => {
			if (!refusal) return null;
			const result = await readApprovalWhileCurrent(refusal.verify, () => {
				const current = client.getQueryData<Access>(queryKey);
				return (
					live.current &&
					!signal.aborted &&
					current?.readId === readId &&
					current.refusal === refusal &&
					current.version === version
				);
			});
			client.setQueryData<Access>(queryKey, (previous) => {
				if (
					previous?.readId !== readId ||
					previous.refusal !== refusal ||
					previous.version !== version
				) {
					return previous;
				}
				if (result.success)
					return { ...previous, version: previous.version + 1, refusal: undefined };
				return isApprovalAccessRefusal(result.code)
					? { ...previous, refusal: { ...refusal, code: result.code, readId } }
					: previous;
			});
			return null;
		},
	});
	if (access.previousReadIds.includes(readId)) return <ApprovalSettingsReadFailure />;
	if (refusal) {
		return (
			<Alert variant="destructive">
				<AlertDescription className="space-y-3">
					<p>{actionErrorMessage(t, { code: refusal.code })}</p>
					<Button
						type="button"
						variant="outline"
						disabled={recovery.isFetching || !active}
						onClick={() => void recovery.refetch({ cancelRefetch: false })}
					>
						{t("common.retry", "Retry")}
					</Button>
				</AlertDescription>
			</Alert>
		);
	}
	return (
		<ApprovalCapabilityContext
			value={{
				capability,
				version,
				current: () => {
					const current = client.getQueryData<Access>(queryKey);
					return current !== undefined && current.version === version && !current.refusal;
				},
				readCurrent: () => {
					const current = client.getQueryData<Access>(queryKey);
					return current?.readId === readId && current.version === version && !current.refusal;
				},
				retire: (code, verify) =>
					client.setQueryData<Access>(queryKey, (previous) =>
						previous?.readId === readId && previous.version === version && !previous.refusal
							? { ...previous, refusal: { code, readId, verify } }
							: previous,
					),
			}}
		>
			{children}
		</ApprovalCapabilityContext>
	);
}
