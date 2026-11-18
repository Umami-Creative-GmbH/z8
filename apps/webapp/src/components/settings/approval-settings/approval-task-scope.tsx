"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useOrganization } from "@/components/providers/organization-context-provider";
import { useSession } from "@/lib/auth-client";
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

function matchesApprovalSession(
	admission: ApprovalTaskAdmission,
	session: ReturnType<typeof useSession>["data"],
) {
	return (
		session?.user.id === admission.userId &&
		session.session.id === admission.sessionId &&
		session.session.activeOrganizationId === admission.organizationId
	);
}

function matchesApprovalDisplay(
	admission: ApprovalTaskAdmission,
	organization: ReturnType<typeof useOrganization>,
) {
	return (
		organization.userId === admission.userId &&
		organization.activeOrganizationId === admission.organizationId &&
		organization.employeeId === admission.employeeId &&
		organization.role === admission.employeeRole
	);
}

/** Presentation admission only. Canonical server actions still authorize every command. */
export function ApprovalTaskScope({
	admission,
	arrival,
	readId,
	active = true,
	children,
}: {
	admission: ApprovalTaskAdmission;
	arrival: string;
	readId: string;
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
	const sessionPending = session.isPending || session.isRefetching;
	const pending = sessionPending || organization.isLoading;
	const sessionInvalid =
		!sessionPending && (Boolean(session.error) || !matchesApprovalSession(admission, session.data));
	const displayInvalid =
		!pending && (Boolean(organization.error) || !matchesApprovalDisplay(admission, organization));
	const invalid = sessionInvalid || displayInvalid;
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
				{!withdrawn ? children : null}
			</fieldset>
			{!available ? <ApprovalSettingsReadFailure /> : null}
		</ApprovalScope>
	);
}
