"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { Activity, useLayoutEffect, useTransition } from "react";
import type { SettingsEntry, SettingsGroupConfig } from "@/components/settings/settings-config";
import { SettingsGrid } from "@/components/settings/settings-grid";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/hooks/use-organization";
import { useSession } from "@/lib/auth-client";
import { useRouter } from "@/navigation";
import { useOrganizationSettings } from "@/stores/organization-settings-store";

const retiredDirectoryReadsKey = ["settings-directory-retired-reads"] as const;

interface SettingsLandingProps {
	readId: string;
	userId: string;
	sessionId: string;
	organizationId: string | null;
	employeeId: string | null;
	employeeRole: ReturnType<typeof useOrganization>["role"];
	accountName: string;
	organizationName: string | null;
	visibleSettings: SettingsEntry[];
	visibleGroups: SettingsGroupConfig[];
}

function matchesDirectorySession(
	props: SettingsLandingProps,
	session: ReturnType<typeof useSession>["data"],
) {
	return (
		session?.user.id === props.userId &&
		session.session.id === props.sessionId &&
		(session.session.activeOrganizationId ?? null) === props.organizationId
	);
}

function matchesOrganizationDisplay(
	props: SettingsLandingProps,
	scope: ReturnType<typeof useOrganization>,
	storeOrganizationId: string | null,
) {
	return (
		scope.userId === props.userId &&
		scope.activeOrganizationId === props.organizationId &&
		scope.employeeId === props.employeeId &&
		scope.role === props.employeeRole &&
		(!props.organizationId || storeOrganizationId === props.organizationId)
	);
}

/** Presentation of one server-resolved directory; never resolves settings access. */
export function SettingsLanding(props: SettingsLandingProps) {
	const { t } = useTranslate();
	const { data: session, isPending, isRefetching, error: sessionError } = useSession();
	const scope = useOrganization();
	const settings = useOrganizationSettings();
	const router = useRouter();
	const queryClient = useQueryClient();
	const [retrying, startRetry] = useTransition();
	const { data: retiredReads } = useQuery<readonly string[]>({
		queryKey: retiredDirectoryReadsKey,
		queryFn: skipToken,
		// The organization provider remounts its children, but can reuse the old route result.
		gcTime: Infinity,
	});
	const sessionPending = isPending || isRefetching;
	const pending = sessionPending || scope.isLoading;
	// A settled session can retire this directory while the new organization's display read is pending.
	const sessionInvalid =
		!sessionPending && (Boolean(sessionError) || !matchesDirectorySession(props, session));
	const displayInvalid =
		!pending &&
		(Boolean(scope.error) || !matchesOrganizationDisplay(props, scope, settings.organizationId));
	const invalid = sessionInvalid || displayInvalid;
	const retired = retiredReads?.includes(props.readId) ?? false;
	useLayoutEffect(() => {
		if (!invalid || retired) return;
		queryClient.setQueryData<readonly string[]>(retiredDirectoryReadsKey, (current) =>
			current?.includes(props.readId) ? current : [...(current ?? []), props.readId],
		);
	}, [invalid, props.readId, queryClient, retired]);

	// Retained session data during a pending read is not current eligibility.
	if (!pending && (invalid || retired)) {
		return (
			<div className="space-y-3 rounded-lg border p-4" role="status">
				<p>
					{t(
						"settings.directory.scopeChanged",
						"Reload settings for the current account and organization.",
					)}
				</p>
				<Button
					variant="outline"
					disabled={retrying}
					onClick={() =>
						startRetry(async () => {
							await scope.refetch();
							router.refresh();
						})
					}
				>
					{t("common.retry", "Retry")}
				</Button>
			</div>
		);
	}

	return (
		<>
			{pending ? <SettingsContentLoading /> : null}
			<Activity mode={pending ? "hidden" : "visible"}>
				<SettingsDirectory {...props} />
			</Activity>
		</>
	);
}

function SettingsDirectory(props: SettingsLandingProps) {
	const { t } = useTranslate();
	return (
		<div className="space-y-6">
			<header className="space-y-4 border-b pb-6">
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.directory.description",
						"Find account preferences and the configuration available in your organization.",
					)}
				</p>
				<dl className="grid gap-4 sm:grid-cols-2">
					<div className="min-w-0 space-y-1">
						<dt className="text-xs font-medium text-muted-foreground">
							{t("settings.group.account", "Account")}
						</dt>
						<dd className="break-words text-sm font-medium">{props.accountName}</dd>
					</div>
					<div className="min-w-0 space-y-1">
						<dt className="text-xs font-medium text-muted-foreground">
							{t("settings.group.organization", "Organization")}
						</dt>
						<dd className="break-words text-sm font-medium">
							{props.organizationName ??
								t("settings.directory.noOrganization", "No active organization")}
						</dd>
					</div>
				</dl>
			</header>
			<SettingsGrid visibleSettings={props.visibleSettings} visibleGroups={props.visibleGroups} />
		</div>
	);
}
