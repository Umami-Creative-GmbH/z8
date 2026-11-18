"use client";

import { IconShield } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { useSession } from "@/lib/auth-client";
import { ApprovalMaintenanceCard } from "./approval-maintenance-card";
import { ConsentSettingsCard } from "./consent-settings-card";

export default function PlatformSettingsPage() {
	const { t } = useTranslate();
	const { data: session, isPending } = useSession();
	const scope =
		!isPending && session?.user.role === "admin"
			? `${session.user.id}:${session.session.id}`
			: null;
	return (
		<div className="space-y-8">
			<PageHeader
				title={t("admin:admin.settings.title", "Platform Settings")}
				scope={t("admin:admin.settings.authority", "Platform administrator · Global configuration")}
				description={t(
					"admin:admin.settings.description",
					"Global platform configuration for all organizations",
				)}
			/>
			{!scope ? (
				<p role="status">
					{isPending
						? t("admin:admin.settings.sessionPending", "Checking platform access…")
						: t(
								"admin:admin.settings.approvalMaintenance.errors.unauthorized",
								"Platform admin access required.",
							)}
				</p>
			) : null}
			<div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
				<div className="min-w-0 space-y-6">
					<ConsentSettingsCard scope={scope} />
					<ApprovalMaintenanceCard scope={scope} />
				</div>
				<aside
					className="min-w-0"
					aria-label={t("admin:admin.settings.deploymentGuidance", "Read-only deployment guidance")}
				>
					{/* Cloudflare Turnstile Info */}
					<Card>
						<CardHeader>
							<div className="flex items-center gap-3">
								<div className="flex size-10 items-center justify-center rounded-lg bg-muted">
									<IconShield className="size-5 text-muted-foreground" aria-hidden="true" />
								</div>
								<div>
									<CardTitle>
										<h2>{t("admin:admin.settings.turnstile.title", "Cloudflare Turnstile")}</h2>
									</CardTitle>
									<CardDescription>
										{t(
											"admin:admin.settings.turnstile.description",
											"Bot protection for authentication forms",
										)}
									</CardDescription>
								</div>
							</div>
						</CardHeader>
						<CardContent>
							<div className="space-y-4">
								<div className="space-y-2">
									<div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between rounded-lg border bg-muted/30 px-4 py-3">
										<span className="text-sm font-medium">
											{t("admin:admin.settings.turnstile.siteKey", "Site Key")}
										</span>
										<code
											className="break-all text-left text-xs text-muted-foreground sm:text-right"
											translate="no"
										>
											TURNSTILE_SITE_KEY
										</code>
									</div>
									<div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between rounded-lg border bg-muted/30 px-4 py-3">
										<span className="text-sm font-medium">
											{t("admin:admin.settings.turnstile.secretKey", "Secret Key")}
										</span>
										<code
											className="break-all text-left text-xs text-muted-foreground sm:text-right"
											translate="no"
										>
											TURNSTILE_SECRET_KEY
										</code>
									</div>
								</div>
								<p className="text-sm text-muted-foreground">
									{t(
										"admin:admin.settings.turnstile.deploymentNote",
										"Configured via environment variables at deployment. Enterprise orgs can override in Domain Settings.",
									)}
								</p>
							</div>
						</CardContent>
					</Card>
				</aside>
			</div>
		</div>
	);
}
