"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useOrganization } from "@/components/providers/organization-context-provider";
import { useSession } from "@/lib/auth-client";
import type { ApprovalSettingsCapability } from "./approval-capability";
import { ApprovalCapabilityBoundary } from "./approval-capability-boundary";
import { ApprovalSettingsReadFailure } from "./approval-settings-read-failure";
import { ApprovalScope } from "./approval-task";

const retirementPrefix = "approval-settings-retired-reads";

export type ApprovalTaskAdmission = {
	userId: string;
	sessionId: string;
	organizationId: string;
	employeeId: string | null;
	employeeRole: ReturnType<typeof useOrganization>["role"];
};

function approvalScopeStatus(
	admission: ApprovalTaskAdmission,
	session: ReturnType<typeof useSession>,
	organization: ReturnType<typeof useOrganization>,
) {
	const sessionPending = session.isPending || session.isRefetching;
	const pending = sessionPending || organization.isLoading;
	const sessionMatches =
		session.data?.user.id === admission.userId &&
		session.data.session.id === admission.sessionId &&
		session.data.session.activeOrganizationId === admission.organizationId;
	const displayMatches =
		organization.userId === admission.userId &&
		organization.activeOrganizationId === admission.organizationId &&
		organization.employeeId === admission.employeeId &&
		organization.role === admission.employeeRole;
	const sessionInvalid = !sessionPending && (Boolean(session.error) || !sessionMatches);
	const displayInvalid = !pending && (Boolean(organization.error) || !displayMatches);
	return { pending, invalid: sessionInvalid || displayInvalid };
}

/** Presentation admission only. Canonical server actions still authorize every command. */
export function ApprovalTaskScope({
	admission,
	arrival,
	readId,
	capability,
	active = true,
	children,
}: {
	admission: ApprovalTaskAdmission;
	arrival: string;
	readId: string;
	capability?: ApprovalSettingsCapability;
	active?: boolean;
	children: ReactNode;
}) {
	const session = useSession();
	const organization = useOrganization();
	const client = useQueryClient();
	const { userId, sessionId, organizationId } = admission;
	const sessionScope = JSON.stringify([userId, sessionId, organizationId]);
	const { data: retiredReads } = useQuery<readonly string[]>({
		queryKey: [retirementPrefix, sessionScope],
		queryFn: skipToken,
		gcTime: Infinity,
	});
	const [readScope, setReadScope] = useState(readId);
	const { pending, invalid } = approvalScopeStatus(admission, session, organization);
	const retired = retiredReads?.includes(readId) ?? false;
	const withdrawn = invalid || retired;
	const available = !pending && !withdrawn;
	if (available && retiredReads?.includes(readScope)) setReadScope(readId);

	useLayoutEffect(() => {
		if (!invalid || retired) return;
		client.setQueryData<readonly string[]>([retirementPrefix, sessionScope], (current) => [
			...new Set([...(current ?? []), readId, readScope]),
		]);
	}, [client, invalid, readId, readScope, retired, sessionScope]);

	const live = useRef(false);
	useLayoutEffect(() => {
		live.current = available && active;
		return () => {
			live.current = false;
		};
	}, [available, active]);
	return (
		<ApprovalScope
			value={{
				enabled: available && active,
				arrival: `${arrival}:${available}`,
				readKey: `${sessionScope}:${readScope}`,
				refreshTriage: () =>
					client.invalidateQueries({
						predicate: (query) =>
							query.queryKey[0] === "approval-triage-settings" &&
							typeof query.queryKey[1] === "string" &&
							query.queryKey[1].startsWith(`${sessionScope}:`),
					}),
				current: () => live.current,
				reserve: (task) => {
					const key = ["approval-settings-command", userId, organizationId, task];
					if (client.getQueryData(key)) return null;
					const token = {};
					// Identity-only reservation survives an Activity disconnect or route remount.
					client.setQueryDefaults(key, { gcTime: Infinity });
					client.setQueryData(key, token);
					return () => {
						if (client.getQueryData(key) === token)
							client.removeQueries({ queryKey: key, exact: true });
					};
				},
			}}
		>
			<fieldset
				disabled={!available}
				hidden={!available}
				className="min-w-0 space-y-4"
				aria-busy={pending}
			>
				{!withdrawn &&
					(capability ? (
						<ApprovalCapabilityBoundary
							capability={capability}
							scope={sessionScope}
							readId={readId}
							active={available && active}
						>
							{children}
						</ApprovalCapabilityBoundary>
					) : (
						children
					))}
			</fieldset>
			{!available ? <ApprovalSettingsReadFailure /> : null}
		</ApprovalScope>
	);
}
