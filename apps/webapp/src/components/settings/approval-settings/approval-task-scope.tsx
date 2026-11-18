"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useOrganization } from "@/components/providers/organization-context-provider";
import { useSession } from "@/lib/auth-client";
import { ApprovalSettingsReadFailure } from "./approval-settings-read-failure";
import { ApprovalScope } from "./approval-task";

/** Presentation admission only. Canonical server actions still authorize every command. */
export function ApprovalTaskScope({
	userId,
	organizationId,
	arrival,
	readId,
	active = true,
	children,
}: {
	userId: string;
	organizationId: string;
	arrival: string;
	readId: string;
	active?: boolean;
	children: ReactNode;
}) {
	const session = useSession();
	const organization = useOrganization();
	const client = useQueryClient();
	const available =
		!session.isPending &&
		!organization.isLoading &&
		!session.error &&
		!organization.error &&
		session.data?.user.id === userId &&
		session.data.session.activeOrganizationId === organizationId &&
		organization.userId === userId &&
		organization.activeOrganizationId === organizationId;
	const [retiredRead, setRetiredRead] = useState<string | null>(null);
	const [readScope, setReadScope] = useState(readId);
	const retired = retiredRead === readId;
	if (!session.isPending && !organization.isLoading && !available && !retired)
		setRetiredRead(readId);
	if (available && retiredRead !== null && !retired) {
		setReadScope(readId);
		setRetiredRead(null);
	}
	const live = useRef(false);
	useLayoutEffect(() => {
		live.current = available && !retired && active;
		return () => {
			live.current = false;
		};
	}, [available, retired, active]);
	return (
		<ApprovalScope
			value={{
				enabled: available && !retired && active,
				arrival: `${arrival}:${available}`,
				readKey: `${JSON.stringify([userId, organizationId])}:${readScope}`,
				refreshTriage: () =>
					client.invalidateQueries({
						predicate: (query) =>
							query.queryKey[0] === "approval-triage-settings" &&
							typeof query.queryKey[1] === "string" &&
							query.queryKey[1].startsWith(`${JSON.stringify([userId, organizationId])}:`),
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
				disabled={!available || retired}
				hidden={!available || retired}
				className="min-w-0 space-y-4"
				aria-busy={!available}
			>
				{!retired ? children : null}
			</fieldset>
			{!available || retired ? <ApprovalSettingsReadFailure /> : null}
		</ApprovalScope>
	);
}
