import type { Viewport } from "next";
import { DM_Mono, DM_Sans } from "next/font/google";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { type ReactNode, Suspense } from "react";
import { BProgressBar } from "@/components/bprogress/bprogress";
import { DeploymentRefreshChecker } from "@/components/deployment-refresh";
import { FontSizeProvider } from "@/components/font-size-preference";
// Direct module imports: barrels would make every re-exported client module part of the root chunk group.
import { SWUpdatePrompt } from "@/components/offline/sw-update-prompt";
import { ThemeProvider } from "@/components/theme-provider";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/sonner";
import { env } from "@/env";
import { loadShellTranslations } from "@/tolgee/load-translations";
import { ALL_LANGUAGES, DEFAULT_LANGUAGE } from "@/tolgee/shared";
import "../globals.css";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryProvider } from "@/lib/query/provider";
import { TranslationProviders } from "./translation-providers";

type Props = {
	children: ReactNode;
	params: Promise<{ locale: string }>;
};

// Prerender only the default locale at build time. With Cache Components enabled,
// this validates every route and emits the /[locale] fallback shell while other
// locales render on demand and cache via "use cache" instead of prerendering
// 18x every route (3,382+ pages) during every Docker build.
export async function generateStaticParams() {
	return [{ locale: DEFAULT_LANGUAGE }];
}

// Separate component for loading translations to wrap in Suspense
async function TranslationProvider({
	locale,
	children,
}: {
	locale: string;
	children: ReactNode;
}) {
	const slice = await loadShellTranslations(locale);

	return (
		<TranslationProviders locale={locale} slice={slice}>
			{children}
		</TranslationProviders>
	);
}

// The store app shell draws edge to edge, so the page covers the notch and home indicator and
// places its own controls with `env(safe-area-inset-*)` (#846). Insets stay 0 elsewhere.
export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
};

// Sonner's own offsets (24px, 16px on phones) plus the home indicator.
const TOASTER_OFFSET = { bottom: "calc(24px + env(safe-area-inset-bottom))" };
const TOASTER_MOBILE_OFFSET = { bottom: "calc(16px + env(safe-area-inset-bottom))" };

const dmSans = DM_Sans({
	subsets: ["latin"],
	weight: ["400", "500", "600", "700"],
	variable: "--font-dm-sans",
	display: "swap",
});

const dmMono = DM_Mono({
	subsets: ["latin"],
	weight: ["400", "500"],
	variable: "--font-dm-mono",
	display: "swap",
});

// Keep global metadata static to avoid loading legacy root locale messages on every page.
const DEFAULT_META = {
	title: "offdot.time",
	description: "offdot.time — Employee time tracking and workforce management",
	keywords: "offdot.time, offdot, time tracking, workforce management",
};

function TranslatedMeta() {
	return (
		<>
			<title>{DEFAULT_META.title}</title>
			<meta content={DEFAULT_META.description} name="description" />
			<meta content={DEFAULT_META.keywords} name="keywords" />
			<meta content="website" property="og:type" />
			<meta content="offdot.time" property="og:site_name" />
			<meta content={DEFAULT_META.title} property="og:title" />
			<meta content={DEFAULT_META.description} property="og:description" />
			<meta content="/og-image.png?v=4" property="og:image" />
			<meta content="1200" property="og:image:width" />
			<meta content="630" property="og:image:height" />
			<meta content="offdot.time — Employee time tracking and workforce management" property="og:image:alt" />
			<meta content="summary_large_image" name="twitter:card" />
			<meta content={DEFAULT_META.title} name="twitter:title" />
			<meta content={DEFAULT_META.description} name="twitter:description" />
			<meta content="/og-image.png?v=4" name="twitter:image" />
		</>
	);
}

function ApplicationContent({ children }: { children: ReactNode }) {
	return (
		<QueryProvider>
			<BProgressBar />
			<TooltipProvider delayDuration={0}>
				<SWUpdatePrompt />
				<Suspense fallback={null}>
					<DeploymentRefreshChecker
						clientBuildHash={env.NEXT_PUBLIC_BUILD_HASH ?? "development"}
					/>
				</Suspense>
				{children}
				<Toaster
					mobileOffset={TOASTER_MOBILE_OFFSET}
					offset={TOASTER_OFFSET}
					position="bottom-right"
					richColors
				/>
			</TooltipProvider>
		</QueryProvider>
	);
}

function RootRouteShell() {
	return (
		<LoadingRegion
			data-testid="application-shell"
			aria-busy="true"
			as="main"
			label={{
				labelKey: "common.loadingRegions.application",
				labelDefault: "Loading application",
			}}
			className="flex min-h-svh bg-background"
		>
			<aside className="hidden w-72 shrink-0 space-y-4 border-r p-4 md:block">
				<Skeleton className="h-10 w-full" />
				<Skeleton className="mt-6 h-9 w-full" />
				<Skeleton className="h-9 w-5/6" />
			</aside>
			<section className="flex min-w-0 flex-1 flex-col">
				<header className="box-content flex h-12 shrink-0 items-center gap-3 border-b px-4 pt-[env(safe-area-inset-top)] lg:px-6">
					<Skeleton className="size-7" />
					<Skeleton className="h-5 w-36" />
				</header>
				<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
					<Skeleton className="h-8 w-48" />
					<Skeleton className="h-5 w-full max-w-2xl" />
					<Skeleton className="min-h-64 w-full flex-1" />
				</div>
			</section>
		</LoadingRegion>
	);
}

function AppProviders({
	children,
	locale,
}: {
	children: ReactNode;
	locale: string;
}) {
	return (
		<ThemeProvider
			attribute="class"
			defaultTheme="system"
			enableSystem
			disableTransitionOnChange
		>
			<FontSizeProvider>
				<Suspense
					fallback={
						<TranslationProviders
							locale={locale}
							slice={{ locale, namespaces: [], records: {}, keyOwners: {} }}
						>
							<ApplicationContent>
								<RootRouteShell />
							</ApplicationContent>
						</TranslationProviders>
					}
				>
					<TranslationProvider locale={locale}>
						<ApplicationContent>{children}</ApplicationContent>
					</TranslationProvider>
				</Suspense>
			</FontSizeProvider>
		</ThemeProvider>
	);
}

export default async function LocaleLayout({ children, params }: Props) {
	const { locale } = await params;
	// Paths the proxy skips, such as /_nextfoo, can arrive here with any first segment.
	// Reject it outside every Suspense boundary, so the status is a real 404 (#2394).
	if (!ALL_LANGUAGES.includes(locale)) notFound();
	setRequestLocale(locale);

	return (
		<html
			className={`${dmSans.variable} ${dmMono.variable}`}
			lang={locale}
			suppressHydrationWarning
		>
			<head>
				<meta charSet="UTF-8" />
				<meta content="offdot. GmbH" name="author" />
				<meta content="#131416" name="theme-color" />
				<meta content="light dark" name="color-scheme" />
				{/* `?v=4`: the service worker serves icons cache-first, so a new query string is what makes existing installs fetch the redesigned files. */}
				<link href="/favicon.svg?v=4" rel="icon" type="image/svg+xml" />
				<link href="/favicon.ico?v=4" rel="icon" sizes="any" type="image/x-icon" />
				<link
					href="/apple-touch-icon.png?v=4"
					rel="apple-touch-icon"
					sizes="180x180"
				/>
				<link
					href="/favicon-32x32.png?v=4"
					media="(prefers-color-scheme: light)"
					rel="icon"
					sizes="32x32"
					type="image/png"
				/>
				<link
					href="/favicon-32x32-dark.png?v=4"
					media="(prefers-color-scheme: dark)"
					rel="icon"
					sizes="32x32"
					type="image/png"
				/>
				<link
					href="/favicon-16x16.png?v=4"
					media="(prefers-color-scheme: light)"
					rel="icon"
					sizes="16x16"
					type="image/png"
				/>
				<link
					href="/favicon-16x16-dark.png?v=4"
					media="(prefers-color-scheme: dark)"
					rel="icon"
					sizes="16x16"
					type="image/png"
				/>
				<link href="/site.webmanifest" rel="manifest" />
				<link color="#7057FF" href="/safari-pinned-tab.svg?v=4" rel="mask-icon" />
				<meta content="#7057FF" name="msapplication-TileColor" />
				<meta content="offdot.time" name="apple-mobile-web-app-title" />
				<meta content="offdot.time" name="application-name" />
				<meta content="yes" name="mobile-web-app-capable" />
				<meta content="yes" name="apple-mobile-web-app-capable" />
				<meta content="default" name="apple-mobile-web-app-status-bar-style" />
				<TranslatedMeta />
			</head>
			<body className="font-sans antialiased">
				<AppProviders locale={locale}>{children}</AppProviders>
			</body>
		</html>
	);
}
