import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Script from "next/script";
import { connection } from "next/server";
import { Suspense } from "react";
import { AuthBackground } from "@/components/auth-background";
import { AuthShellControls } from "@/components/auth-shell-controls";
import { BrandColors } from "@/components/brand-colors/brand-colors";
import { InfoFooter } from "@/components/info-footer";
import { AuthContentLoading } from "@/components/shells/auth-content-loading";
import { LoadingRegion } from "@/components/ui/loading-region";
import { pageSafeAreaPaddingClassName } from "@/components/ui/safe-area";
import { Skeleton } from "@/components/ui/skeleton";
import { env } from "@/env";
import { DomainAuthProvider } from "@/lib/auth/domain-auth-context";
import { classifyDomainHost, type DomainAuthContext } from "@/lib/domain";
import {
	getRequestDomainConfig,
	getRequestPlatformDomainConfig,
} from "@/lib/domain/request-domain-config";
import { getCustomDomainFromHeaders } from "@/lib/domain/request-domain";
import { getCookieConsentScript } from "@/lib/platform-settings";
import { getDevelopmentTurnstileKeys } from "@/lib/turnstile/development-keys";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";
import { parseCookieConsentScript, selectAuthCookieConsentScript } from "./cookie-consent-script";

export default function AuthLayout({
	children,
	params,
}: {
	children: React.ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary route="/sign-in" params={params} fallback={<AuthLayoutLoading />}>
			<div className="relative min-h-svh overflow-x-hidden bg-background">
				<AuthBackground />
				<Suspense fallback={<AuthLayoutLoading />}>
					<AuthLayoutContent>{children}</AuthLayoutContent>
				</Suspense>
			</div>
		</RouteTranslationBoundary>
	);
}

function AuthLayoutLoading() {
	return (
		<LoadingRegion
			aria-busy="true"
			label={{
				labelKey: "common.loadingRegions.authentication",
				labelDefault: "Loading authentication",
			}}
			className="relative z-10 min-h-svh overflow-x-hidden"
			data-testid="auth-layout-loading"
			role="status"
		>
			<section
				className={`flex min-h-svh flex-col px-4 sm:px-8 lg:px-10 ${pageSafeAreaPaddingClassName}`}
			>
				<div
					aria-hidden="true"
					className="flex h-9 items-center justify-end gap-2"
					data-testid="auth-controls-loading"
				>
					<Skeleton aria-hidden="true" className="size-9 rounded-md" />
					<Skeleton aria-hidden="true" className="size-9 rounded-md" />
					<Skeleton aria-hidden="true" className="h-9 w-24 rounded-md" />
				</div>

				<main className="flex flex-1 items-center justify-center py-8 sm:py-10">
					<div className="w-full max-w-3xl">
						<AuthContentLoading />
					</div>
				</main>

				<div
					aria-hidden="true"
					className="flex min-h-10 items-center justify-center gap-3 pt-2 pb-2"
					data-testid="auth-footer-loading"
				>
					<Skeleton aria-hidden="true" className="h-3 w-20" />
					<Skeleton aria-hidden="true" className="h-3 w-16" />
					<Skeleton aria-hidden="true" className="h-3 w-24" />
				</div>
			</section>
		</LoadingRegion>
	);
}

export async function AuthLayoutContent({ children }: { children: React.ReactNode }) {
	// Host, domain, consent, and Turnstile data must remain request-specific.
	await connection();
	const headersList = await headers();
	const host = headersList.get("host");
	const domainClassification = classifyDomainHost(host);
	if (domainClassification?.type === "unknownPlatform") {
		notFound();
	}
	const customDomain = getCustomDomainFromHeaders(headersList);

	// Fetch domain config if on a platform or custom domain, otherwise use global config
	let domainContext: DomainAuthContext | null = null;
	const platformDomainContext = await getRequestPlatformDomainConfig(host ?? "");
	const globalTurnstileSiteKey =
		getDevelopmentTurnstileKeys(host)?.siteKey ?? env.TURNSTILE_SITE_KEY ?? null;
	if (platformDomainContext) {
		domainContext = {
			...platformDomainContext,
			turnstile: {
				enabled: !!globalTurnstileSiteKey,
				siteKey: globalTurnstileSiteKey,
				isEnterprise: false,
			},
		};
	} else if (domainClassification?.type === "platformOrganization") {
		notFound();
	} else if (customDomain) {
		domainContext = await getRequestDomainConfig(customDomain);
	} else {
		// Main domain: use global Turnstile config from env vars
		domainContext = {
			organizationId: "",
			domain: "",
			authConfig: {
				emailPasswordEnabled: true,
				socialProvidersEnabled: ["google", "github", "linkedin", "apple"],
				ssoEnabled: false,
				passkeyEnabled: true,
			},
			branding: null,
			socialOAuthConfigured: {
				google: false,
				github: false,
				linkedin: false,
				apple: false,
			},
			turnstile: {
				enabled: !!globalTurnstileSiteKey,
				siteKey: globalTurnstileSiteKey,
				isEnterprise: false,
			},
		};
	}

	// Fetch cookie consent script for auth pages
	const platformCookieConsentScript = customDomain ? null : await getCookieConsentScript();
	const cookieConsentScript = selectAuthCookieConsentScript(
		platformDomainContext ? null : domainContext,
		platformCookieConsentScript,
	);
	const parsedCookieConsentScript = parseCookieConsentScript(cookieConsentScript);
	const { content: cookieConsentScriptContent, ...cookieConsentScriptProps } =
		parsedCookieConsentScript ?? {};

	return (
		<DomainAuthProvider domainContext={domainContext}>
			<BrandColors branding={domainContext?.branding} />
			{/* Cookie consent script - injected on auth pages only */}
			{cookieConsentScriptProps.src ? (
				<Script
					{...cookieConsentScriptProps}
					id={cookieConsentScriptProps.id ?? "cookie-consent"}
					strategy="afterInteractive"
				/>
			) : cookieConsentScriptContent ? (
				<Script
					{...cookieConsentScriptProps}
					id={cookieConsentScriptProps.id ?? "cookie-consent"}
					strategy="afterInteractive"
				>
					{cookieConsentScriptContent}
				</Script>
			) : null}
			<section
				className={`relative z-10 flex min-h-svh flex-col px-4 sm:px-8 lg:px-10 ${pageSafeAreaPaddingClassName}`}
			>
				<div className="auth-shell-controls auth-shell-controls-readable flex items-center justify-end gap-2 drop-shadow-sm [&_[data-slot=dropdown-menu-trigger]]:!border-white/20 [&_[data-slot=dropdown-menu-trigger]]:!bg-slate-950/85 [&_[data-slot=dropdown-menu-trigger]]:!text-white [&_[data-slot=dropdown-menu-trigger]]:!shadow-lg [&_[data-slot=dropdown-menu-trigger]]:!shadow-slate-950/20 [&_[data-slot=dropdown-menu-trigger]]:!backdrop-blur-xl [&_[data-slot=dropdown-menu-trigger]:hover]:!bg-slate-950/95 [&_[data-slot=select-trigger]]:!border-white/20 [&_[data-slot=select-trigger]]:!bg-slate-950/85 [&_[data-slot=select-trigger]]:!text-white [&_[data-slot=select-trigger]]:!shadow-lg [&_[data-slot=select-trigger]]:!shadow-slate-950/20 [&_[data-slot=select-trigger]]:!backdrop-blur-xl [&_[data-slot=select-trigger]:hover]:!bg-slate-950/95 [&_[data-slot=select-trigger]_svg]:!text-white">
					<AuthShellControls />
				</div>

				<main className="flex flex-1 items-center justify-center py-8 sm:py-10">
					<div className="w-full max-w-3xl">{children}</div>
				</main>

				{/* Any image can sit behind the footer, so it gets the controls' dark backing. */}
				<div className="mb-2 max-w-full self-center rounded-lg border border-white/20 bg-slate-950/85 px-4 py-2 shadow-lg shadow-slate-950/20 backdrop-blur-xl [&_*]:!text-white [&_a]:rounded-sm [&_a:hover]:underline [&_a:hover]:underline-offset-4 [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-2 [&_a:focus-visible]:outline-white">
					<InfoFooter />
				</div>
			</section>
		</DomainAuthProvider>
	);
}
