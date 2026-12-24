import { cache, Suspense } from "react";
import { SettingsBreadcrumbs } from "@/components/settings/settings-breadcrumbs";
import { SettingsMobileNav } from "@/components/settings/settings-mobile-nav";
import { SettingsNav } from "@/components/settings/settings-nav";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { Skeleton } from "@/components/ui/skeleton";
import { env } from "@/env";
import { getRenderSettingsAccess } from "@/lib/auth/render-context";
import { getRenderSettingsCapabilities } from "@/lib/settings/capabilities.server";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";
import { getRenderBillingAccess } from "../app-layout-content";

/**
 * The settings navigation's server-computed props, read once per request: the
 * desktop sidebar and the mobile drawer render the same navigation from them.
 */
const loadSettingsNavProps = cache(async () => {
	const [settingsAccess, settingsCapabilities] = await Promise.all([
		getRenderSettingsAccess(),
		getRenderSettingsCapabilities(),
	]);
	const billingEnabled = env.BILLING_ENABLED === "true";

	return { settingsAccess, billingEnabled, settingsCapabilities };
});

async function SettingsNavigation() {
	const billingAccess = await getRenderBillingAccess();
	if (billingAccess.canAccess === false) return null;

	const navProps = await loadSettingsNavProps();

	return (
		<aside className="w-64 border-r bg-card hidden md:block overflow-auto">
			<SettingsNav {...navProps} />
		</aside>
	);
}

/** Below `md`, where the sidebar is hidden, the same navigation opens in a drawer. */
async function SettingsMobileNavigation() {
	const billingAccess = await getRenderBillingAccess();
	if (billingAccess.canAccess === false) return null;

	const navProps = await loadSettingsNavProps();

	return (
		<SettingsMobileNav>
			<SettingsNav {...navProps} />
		</SettingsMobileNav>
	);
}

async function SettingsBreadcrumbsRegion() {
	const billingAccess = await getRenderBillingAccess();
	if (billingAccess.canAccess === false) return null;

	return <SettingsBreadcrumbs />;
}

function SettingsNavigationLoading() {
	return (
		<aside className="w-64 border-r bg-card hidden md:block overflow-auto">
			<div aria-hidden="true" className="p-3">
				<Skeleton className="h-9 w-full" />
			</div>
			<div aria-hidden="true" className="space-y-3 px-4 py-2">
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-5 w-full" />
				<Skeleton className="h-5 w-11/12" />
				<Skeleton className="h-5 w-10/12" />
			</div>
		</aside>
	);
}

function SettingsMobileNavigationLoading() {
	return <Skeleton aria-hidden="true" className="h-8 w-36 shrink-0 md:hidden" />;
}

function SettingsBreadcrumbsLoading() {
	return (
		<div aria-hidden="true" className="flex h-5 w-full min-w-0 items-center gap-2 md:flex-1">
			<Skeleton className="size-4" />
			<Skeleton className="h-4 w-40" />
		</div>
	);
}

function SettingsLayoutLoading() {
	return (
		<div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
			<SettingsNavigationLoading />
			<main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
				<div className="flex w-full flex-col items-start gap-x-3 gap-y-2 px-4 pt-4 md:flex-row md:flex-wrap md:items-center lg:px-6">
					<SettingsMobileNavigationLoading />
					<SettingsBreadcrumbsLoading />
				</div>
				<SettingsContentLoading width="standard" />
			</main>
		</div>
	);
}

export default function SettingsLayout({
	children,
	params,
}: {
	children: React.ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/settings"
			params={params}
			fallback={<SettingsLayoutLoading />}
		>
			<div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
				<Suspense fallback={<SettingsNavigationLoading />}>
					<SettingsNavigation />
				</Suspense>
				<main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
					{/* Starts at the left edge and gutters every page width shares. Empty on the settings hub and suspended-billing recovery, where neither the menu nor breadcrumbs render. On phones the menu sits above the breadcrumbs, so both start at that edge. */}
					<div className="flex w-full flex-col items-start gap-x-3 gap-y-2 px-4 pt-4 empty:hidden md:flex-row md:flex-wrap md:items-center lg:px-6">
						<Suspense fallback={<SettingsMobileNavigationLoading />}>
							<SettingsMobileNavigation />
						</Suspense>
						<Suspense fallback={<SettingsBreadcrumbsLoading />}>
							<SettingsBreadcrumbsRegion />
						</Suspense>
					</div>
					<Suspense fallback={<SettingsContentLoading width="standard" />}>
						<div className="min-w-0 flex-1 overflow-auto overflow-x-hidden">{children}</div>
					</Suspense>
				</main>
			</div>
		</RouteTranslationBoundary>
	);
}
