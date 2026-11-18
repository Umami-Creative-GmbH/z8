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
import {
	type OrganizationSettings,
	useOrganizationSettings,
} from "@/stores/organization-settings-store";

const directoryReadScopesKey = ["settings-directory-read-scopes"] as const;
type DirectoryReadScopes = Record<string, symbol | "retired">;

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

function organizationDisplayState(
	props: SettingsLandingProps,
	scope: ReturnType<typeof useOrganization>,
	settings: Pick<OrganizationSettings, "isHydrated" | "organizationId">,
) {
	if (scope.isLoading) return "loading";
	if (
		scope.error ||
		scope.userId !== props.userId ||
		scope.activeOrganizationId !== props.organizationId ||
		scope.employeeId !== props.employeeId ||
		scope.role !== props.employeeRole
	) {
		return "unavailable";
	}
	if (props.organizationId === null) return "current";
	if (scope.hasOrganizationSettings === false) return "unavailable";
	if (!settings.isHydrated) return "loading";
	return settings.organizationId === props.organizationId ? "current" : "unavailable";
}

function useRetiredDirectoryRead(
	readId: string,
	scopeVersion: symbol | undefined,
	invalid: boolean,
	pending: boolean,
) {
	const queryClient = useQueryClient();
	const { data: directoryReadScopes } = useQuery<DirectoryReadScopes>({
		queryKey: directoryReadScopesKey,
		queryFn: skipToken,
		// The organization provider can remount children with the same route result.
		gcTime: Infinity,
	});
	const recordedScope = directoryReadScopes?.[readId];
	const retired =
		recordedScope === "retired" || (recordedScope !== undefined && recordedScope !== scopeVersion);
	useLayoutEffect(() => {
		const nextScope = invalid || retired ? "retired" : pending ? undefined : scopeVersion;
		if (nextScope === undefined || nextScope === recordedScope) return;
		queryClient.setQueryData<DirectoryReadScopes>(directoryReadScopesKey, (current) => {
			const previous = current?.[readId];
			if (previous === nextScope || previous === "retired") return current;
			return { ...current, [readId]: previous === undefined ? nextScope : "retired" };
		});
	}, [invalid, pending, queryClient, readId, recordedScope, retired, scopeVersion]);
	return retired;
}

/** Presentation of one server-resolved directory; never resolves settings access. */
export function SettingsLanding(props: SettingsLandingProps) {
	const { t } = useTranslate();
	const { data: session, isPending, isRefetching, error: sessionError } = useSession();
	const scope = useOrganization();
	const settings = useOrganizationSettings();
	const router = useRouter();
	const [retrying, startRetry] = useTransition();
	const display = organizationDisplayState(props, scope, settings);
	const sessionPending = isPending || isRefetching;
	const pending = sessionPending || display === "loading";
	// A settled session can retire this directory while the new organization's display read is pending.
	const invalid =
		!sessionPending &&
		(Boolean(sessionError) ||
			!matchesDirectorySession(props, session) ||
			display === "unavailable");
	const retired = useRetiredDirectoryRead(
		props.readId,
		scope.sessionScopeVersion,
		invalid,
		pending,
	);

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
