"use client";

import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type ApprovalTaskAdmission, ApprovalTaskScope } from "./approval-task-scope";

const TABS = [
	"policies",
	"groups",
	"triage",
	"escalation",
	"attention",
	"channels",
	"history",
] as const;
export type ApprovalSettingsTab = (typeof TABS)[number];

export function ApprovalSettingsTabs({
	panels,
	admission,
	readId,
}: {
	panels: Partial<Record<ApprovalSettingsTab, ReactNode>>;
	admission?: ApprovalTaskAdmission;
	readId?: string;
}) {
	const { t } = useTranslate();
	const searchParams = useSearchParams();
	const tabs = TABS.filter((tab) => panels[tab] != null);
	const active = tabs.find((tab) => tab === searchParams.get("tab")) ?? tabs[0];

	const [visited, setVisited] = useState(() => new Set(active ? [active] : []));
	if (active && !visited.has(active)) setVisited(new Set([...visited, active]));

	function select(value: unknown) {
		const selected = tabs.find((tab) => tab === value);
		if (!selected) return;
		setVisited((previous) => new Set([...previous, ...(active ? [active] : []), selected]));
		const url = new URL(window.location.href);
		url.searchParams.set("tab", String(value));
		window.history.replaceState(null, "", url.pathname + url.search + url.hash);
	}

	const labels: Record<ApprovalSettingsTab, string> = {
		policies: t("settings.approvalPolicies.title", "Approval Policies"),
		groups: t("settings.employeeGroups.title", "Employee Groups"),
		triage: t("settings.approvalTriage.title", "Approval triage"),
		escalation: t("settings.approvalEscalation.title", "Approval Escalation"),
		attention: t("settings.approvalEscalation.attention.title", "Needs attention"),
		channels: t("settings.approvalEscalation.channels.title", "Channel delivery preferences"),
		history: t("settings.approvalEscalation.revisions.title", "Policy history"),
	};

	return (
		<div className="flex min-w-0 flex-1 flex-col gap-6 p-4 md:p-6">
			<header className="space-y-2">
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("settings.approvalPolicies.title", "Approval Policies")}
				</h1>
				<p className="max-w-3xl text-sm text-muted-foreground">
					{t(
						"settings.approvalPolicies.pageDescription",
						"Configure approval routing for the active organization. Triage and escalation settings are saved separately.",
					)}
				</p>
			</header>
			<Tabs value={active} onValueChange={select} className="min-w-0 gap-4">
				<div className="max-w-full overflow-x-auto">
					<TabsList
						aria-label={t("settings.approvalEscalation.attention.approvalType", "Approval")}
					>
						{tabs.map((tab) => (
							<TabsTrigger key={tab} value={tab}>
								{labels[tab]}
							</TabsTrigger>
						))}
					</TabsList>
				</div>
				{tabs.map((tab) => (
					<TabsContent key={tab} value={tab} keepMounted className="min-w-0">
						{active === tab || visited.has(tab) ? (
							admission && readId ? (
								<ApprovalTaskScope
									admission={admission}
									readId={readId}
									capability={
										tab === "policies" || tab === "groups" || tab === "triage"
											? "policies"
											: "escalation"
									}
									active={active === tab}
									arrival={`${active}:${tab}`}
								>
									{panels[tab]}
								</ApprovalTaskScope>
							) : (
								panels[tab]
							)
						) : null}
					</TabsContent>
				))}
			</Tabs>
		</div>
	);
}
