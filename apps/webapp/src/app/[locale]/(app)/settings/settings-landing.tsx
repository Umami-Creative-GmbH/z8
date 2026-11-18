"use client";

import { useTranslate } from "@tolgee/react";
import { Activity, useState, useTransition } from "react";
import type { SettingsEntry, SettingsGroupConfig } from "@/components/settings/settings-config";
import { SettingsGrid } from "@/components/settings/settings-grid";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/hooks/use-organization";
import { useSession } from "@/lib/auth-client";
import { useRouter } from "@/navigation";
import { useOrganizationSettings } from "@/stores/organization-settings-store";

interface SettingsLandingProps {
	readId: string;
	userId: string;
	organizationId: string | null;
	accountName: string;
	organizationName: string | null;
	visibleSettings: SettingsEntry[];
	visibleGroups: SettingsGroupConfig[];
}

function matchesDirectoryScope(
	props: SettingsLandingProps,
	session: ReturnType<typeof useSession>["data"],
	scope: ReturnType<typeof useOrganization>,
	storeOrganizationId: string | null,
) {
	return (
		session?.user.id === props.userId &&
		(session.session.activeOrganizationId ?? null) === props.organizationId &&
		scope.userId === props.userId &&
		scope.activeOrganizationId === props.organizationId &&
		(!props.organizationId || storeOrganizationId === props.organizationId)
	);
}

/** Presentation of one server-resolved directory; never resolves settings access. */
export function SettingsLanding(props: SettingsLandingProps) {
	const { t } = useTranslate();
	const { data: session, isPending } = useSession();
	const scope = useOrganization();
	const settings = useOrganizationSettings();
	const router = useRouter();
	const [retrying, startRetry] = useTransition();
	const [retiredRead, setRetiredRead] = useState<string | null>(null);
	const pending = isPending || scope.isLoading;
	const matches = matchesDirectoryScope(props, session, scope, settings.organizationId);
	const invalid = !pending && (!matches || Boolean(scope.error));
	if (invalid && retiredRead !== props.readId) setRetiredRead(props.readId);

	// Retained session data during a pending read is not current eligibility.
	if (!pending && (invalid || retiredRead === props.readId)) {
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
