import { Suspense } from "react";
import {
	SystemEmailTemplatePageLoading,
	SystemEmailTemplateSettingsClient,
} from "@/components/platform-admin/system-email-templates/system-email-template-settings-client";
import { Card, CardContent } from "@/components/ui/card";
import { getRequestSession } from "@/lib/auth/request-session";
import { getTranslate } from "@/tolgee/server";
import { listPlatformSystemEmailTemplates } from "./actions";

export default function PlatformSystemEmailTemplatesPage() {
	return (
		<Suspense fallback={<SystemEmailTemplatePageLoading />}>
			<PlatformSystemEmailTemplatesContent />
		</Suspense>
	);
}

async function PlatformSystemEmailTemplatesContent() {
	const [t, templates, session] = await Promise.all([
		getTranslate(),
		listPlatformSystemEmailTemplates().catch(() => null),
		getRequestSession(),
	]);

	return (
		<div className="space-y-6">
			<div className="space-y-2">
				<p className="font-medium text-primary text-sm">
					{t("admin:admin.systemEmailTemplates.eyebrow", "System transport")}
				</p>
				<h1 className="font-semibold text-2xl tracking-tight">
					{t("admin:admin.systemEmailTemplates.title", "System Email Templates")}
				</h1>
				<p className="max-w-3xl text-muted-foreground text-sm leading-6">
					{t(
						"admin:admin.systemEmailTemplates.description",
						"Manage platform-owned billing and system emails. These templates are sent with the system email transport only and are not scoped to an organization.",
					)}
				</p>
			</div>

			<Card className="gap-0 border-primary/20 bg-primary/5 py-0 shadow-none">
				<CardContent className="p-4 text-sm text-foreground/80 leading-6">
					{t(
						"admin:admin.systemEmailTemplates.globalReach",
						"Saving or resetting an override affects outgoing billing and system emails across the platform. Organization email transport settings are ignored. Tests use the current administrator account and the platform system transport.",
					)}
				</CardContent>
			</Card>

			<SystemEmailTemplateSettingsClient
				actorId={session?.user.id ?? ""}
				initialReadError={templates === null}
				templates={(templates ?? []).map(({ override, ...definition }) => ({
					definition,
					override,
				}))}
			/>
		</div>
	);
}
