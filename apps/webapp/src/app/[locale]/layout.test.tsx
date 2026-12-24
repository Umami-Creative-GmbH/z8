/* @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CatalogSlice } from "@/tolgee/catalog-slices";
import LocaleLayout, { generateStaticParams, viewport } from "./layout";

vi.mock("@tolgee/react", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tolgee/react")>()),
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

function findFontSizeInitScript(node: React.ReactNode): {
	children: React.ReactNode;
	id?: string;
	strategy?: string;
} | null {
	if (Array.isArray(node)) {
		for (const child of node) {
			const script = findFontSizeInitScript(child);
			if (script) {
				return script;
			}
		}
		return null;
	}

	if (!node || typeof node !== "object" || !("props" in node)) {
		return null;
	}

	const element = node as React.ReactElement<{
		children?: React.ReactNode;
		id?: string;
		strategy?: string;
	}>;
	if (element.props.id === "font-size-init") {
		return {
			children: element.props.children,
			id: element.props.id,
			strategy: element.props.strategy,
		};
	}

	return findFontSizeInitScript(element.props.children);
}

const mockState = vi.hoisted(() => ({
	getSession: vi.fn(async () => null),
	findUserSettings: vi.fn(),
	loadShellTranslations: vi.fn(
		async (): Promise<CatalogSlice> => ({
			locale: "en",
			namespaces: [],
			records: {},
			keyOwners: {},
		}),
	),
	setRequestLocale: vi.fn(),
}));

vi.mock("next/font/google", () => ({
	DM_Mono: () => ({ variable: "dm-mono" }),
	DM_Sans: () => ({ variable: "dm-sans" }),
}));
vi.mock("next-intl", () => ({
	NextIntlClientProvider: ({
		children,
		locale,
		messages,
	}: {
		children: React.ReactNode;
		locale: string;
		messages: Record<string, string>;
	}) => (
		<div
			data-next-intl-locale={locale}
			data-next-intl-messages={JSON.stringify(messages)}
		>
			{children}
		</div>
	),
}));

vi.mock("next-intl/server", () => ({
	setRequestLocale: mockState.setRequestLocale,
}));

vi.mock("sonner", () => ({
	Toaster: () => null,
}));

vi.mock("@/components/bprogress/bprogress", () => ({
	BProgressBar: () => <div data-testid="application-shell" />,
}));

vi.mock("@/components/deployment-refresh", () => ({
	DeploymentRefreshChecker: () => (
		<div data-testid="deployment-refresh-checker" />
	),
}));

vi.mock("@/components/offline/sw-update-prompt", () => ({
	SWUpdatePrompt: () => null,
}));

vi.mock("@/components/posthog-provider", () => ({
	PostHogProvider: ({ children }: { children: React.ReactNode }) => (
		<>{children}</>
	),
}));

vi.mock("@/components/theme-provider", () => ({
	ThemeProvider: ({ children }: { children: React.ReactNode }) => (
		<>{children}</>
	),
	useTheme: () => ({ theme: "system" }),
}));

vi.mock("@/components/ui/tooltip", () => ({
	TooltipProvider: ({ children }: { children: React.ReactNode }) => (
		<>{children}</>
	),
}));

vi.mock("@/lib/query/provider", () => ({
	QueryProvider: ({ children }: { children: React.ReactNode }) => (
		<>{children}</>
	),
}));

vi.mock("@/db", () => ({
	db: {
		query: {
			userSettings: {
				findFirst: mockState.findUserSettings,
			},
		},
	},
}));

vi.mock("@/db/schema", () => ({
	userSettings: {
		userId: "userId",
	},
}));

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: mockState.getSession,
		},
	},
}));

vi.mock("@/tolgee/client", () => ({
	TolgeeNextProvider: ({
		children,
		slice,
	}: {
		children: React.ReactNode;
		slice: CatalogSlice;
	}) => (
		<div
			data-tolgee-language={slice.locale}
			data-tolgee-static-data={JSON.stringify(slice.records)}
		>
			{children}
		</div>
	),
}));

vi.mock("@/tolgee/load-translations", () => ({
	loadShellTranslations: mockState.loadShellTranslations,
}));

vi.mock("@/tolgee/shared", () => ({
	ALL_LANGUAGES: ["en"],
	DEFAULT_LANGUAGE: "en",
}));

vi.mock("drizzle-orm", () => ({
	eq: vi.fn(() => ({})),
}));

describe("LocaleLayout", () => {
	it("prerenders only the default locale at build time so other locales resolve on demand", async () => {
		expect(await generateStaticParams()).toEqual([{ locale: "en" }]);
	});

	it.each(["foo.txt", "foo.php", "foo.bar", "xx", "EN", "toString"])(
		"answers not found for the unsupported locale segment %s before loading translations (#2394)",
		async (locale) => {
			mockState.loadShellTranslations.mockClear();
			mockState.setRequestLocale.mockClear();

			await expect(
				LocaleLayout({ children: <div>Content</div>, params: Promise.resolve({ locale }) }),
			).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });

			expect(mockState.setRequestLocale).not.toHaveBeenCalled();
			expect(mockState.loadShellTranslations).not.toHaveBeenCalled();
		},
	);

	it("lets the page draw edge to edge so safe-area insets reach the app (#846)", () => {
		expect(viewport).toMatchObject({
			width: "device-width",
			initialScale: 1,
			viewportFit: "cover",
		});
	});

	it("uses the themed toaster, kept above the home indicator (#846)", () => {
		const source = readFileSync("src/app/[locale]/layout.tsx", "utf8");

		expect(source).toContain('import { Toaster } from "@/components/ui/sonner";');
		expect(source).not.toContain('from "sonner"');
		expect(source).toContain("env(safe-area-inset-bottom)");
	});

	it("does not render font size initialization as a script during locale navigation", async () => {
		const layout = await LocaleLayout({
			children: <div>Auth content</div>,
			params: Promise.resolve({ locale: "en" }),
		});

		const script = findFontSizeInitScript(layout);

		expect(script).toBeNull();
	});

	it("does not block the shell on the PostHog consent session lookup", async () => {
		await LocaleLayout({
			children: <div>Auth content</div>,
			params: Promise.resolve({ locale: "en" }),
		});

		expect(mockState.setRequestLocale).toHaveBeenCalledWith("en");
		expect(mockState.getSession).not.toHaveBeenCalled();
		expect(mockState.findUserSettings).not.toHaveBeenCalled();
	});

	it("keeps route content outside an async analytics-consent boundary", () => {
		const source = readFileSync("src/app/[locale]/layout.tsx", "utf8");

		expect(source).not.toContain("PostHogConsentProvider");
		expect(source).not.toContain('minHeight: "100vh"');
	});

	it("isolates the deployment refresh checker behind a Suspense boundary", () => {
		const source = readFileSync("src/app/[locale]/layout.tsx", "utf8");

		expect(source).toMatch(
			/<Suspense fallback=\{null\}>\s*<DeploymentRefreshChecker[^>]+\/>\s*<\/Suspense>/,
		);
	});

	it("renders next-intl through a client boundary without inheriting request config", () => {
		const providerSource = readFileSync(
			"src/app/[locale]/translation-providers.tsx",
			"utf8",
		);
		const layoutSource = readFileSync("src/app/[locale]/layout.tsx", "utf8");

		expect(providerSource).toMatch(/^"use client";/);
		expect(providerSource).toContain(
			'import { NextIntlClientProvider } from "next-intl";',
		);
		expect(layoutSource).not.toContain('from "next-intl"');
	});

	it("loads translations by locale without reading request headers", async () => {
		const layout = await LocaleLayout({
			children: <div>Auth content</div>,
			params: Promise.resolve({ locale: "en" }),
		});
		const stream = await renderToReadableStream(layout);
		const reader = stream.getReader();
		while (!(await reader.read()).done) {
			// Consume the stream so the async translation provider resolves.
		}

		expect(mockState.loadShellTranslations).toHaveBeenCalledWith("en");
		expect(mockState.loadShellTranslations.mock.calls[0]).toHaveLength(1);

		const source = readFileSync("src/app/[locale]/layout.tsx", "utf8");
		expect(source).not.toContain("next/headers");
		expect(source).not.toContain("DOMAIN_HEADERS");
		expect(source).not.toContain("pathname");
	});

	it("keeps route content out of the non-null translation fallback shell", () => {
		const source = readFileSync("src/app/[locale]/layout.tsx", "utf8");

		expect(source).toMatch(
			/<TranslationProviders\s+locale=\{locale\}\s+slice=\{\{ locale, namespaces: \[\], records: \{\}, keyOwners: \{\} \}\}\s*>\s*<ApplicationContent>\s*<RootRouteShell \/>\s*<\/ApplicationContent>\s*<\/TranslationProviders>/,
		);
	});

	it("streams a neutral shell without rendering route content twice", async () => {
		let resolveTranslations: (translations: CatalogSlice) => void = () => {};
		let childRenderCount = 0;
		mockState.loadShellTranslations.mockImplementation(
			() =>
				new Promise<CatalogSlice>((resolve) => {
					resolveTranslations = resolve;
				}),
		);

		function CountedChild() {
			childRenderCount += 1;
			return <main data-testid="resolved-child">Resolved route content</main>;
		}

		try {
			const layout = await LocaleLayout({
				children: <CountedChild />,
				params: Promise.resolve({ locale: "en" }),
			});
			const streamResult = await Promise.race([
				renderToReadableStream(layout),
				new Promise<"timed-out">((resolve) =>
					setTimeout(() => resolve("timed-out"), 1000),
				),
			]);
			expect(streamResult).not.toBe("timed-out");
			if (streamResult === "timed-out") {
				return;
			}

			const stream = streamResult;
			const reader = stream.getReader();
			const firstRead = await Promise.race([
				reader.read(),
				new Promise<"timed-out">((resolve) =>
					setTimeout(() => resolve("timed-out"), 1000),
				),
			]);

			expect(firstRead).not.toBe("timed-out");
			if (firstRead === "timed-out") {
				return;
			}

			const decoder = new TextDecoder();
			const firstChunk = decoder.decode(firstRead.value, { stream: true });
			const container = document.createElement("div");
			container.innerHTML = firstChunk;
			const routeShell = container.querySelector(
				'main[aria-busy="true"][aria-label="Loading application"]',
			);

			expect(routeShell).not.toBeNull();
			expect(routeShell?.classList.contains("min-h-svh")).toBe(true);
			expect(routeShell?.classList.contains("bg-background")).toBe(true);
			expect(
				routeShell?.querySelectorAll('[data-slot="skeleton"]').length,
			).toBeGreaterThanOrEqual(3);
			expect(childRenderCount).toBe(0);

			resolveTranslations({
				locale: "en",
				namespaces: [],
				records: {},
				keyOwners: {},
			});
			let streamedHtml = firstChunk;
			while (true) {
				const next = await reader.read();
				if (next.done) {
					break;
				}
				streamedHtml += decoder.decode(next.value, { stream: true });
			}
			streamedHtml += decoder.decode();

			expect(streamedHtml).toContain("Resolved route content");
			expect(childRenderCount).toBe(1);
		} finally {
			resolveTranslations({
				locale: "en",
				namespaces: [],
				records: {},
				keyOwners: {},
			});
			mockState.loadShellTranslations.mockImplementation(async () => ({
				locale: "en",
				namespaces: [],
				records: {},
				keyOwners: {},
			}));
		}
	});

	it("renders the translation-context shell while route translations are pending", async () => {
		let resolveTranslations: (translations: CatalogSlice) => void = () => {};
		mockState.loadShellTranslations.mockImplementation(
			() =>
				new Promise<CatalogSlice>((resolve) => {
					resolveTranslations = resolve;
				}),
		);

		try {
			const layout = await LocaleLayout({
				children: <main data-testid="application-child">Auth content</main>,
				params: Promise.resolve({ locale: "en" }),
			});
			const stream = await renderToReadableStream(layout);
			const reader = stream.getReader();
			const { value } = await reader.read();
			resolveTranslations({
				locale: "en",
				namespaces: [],
				records: {},
				keyOwners: {},
			});
			while (!(await reader.read()).done) {
				// Consume the resolved translation branch so the stream ends without an abort.
			}
			const container = document.createElement("div");
			container.innerHTML = new TextDecoder().decode(value);

			const tolgeeProvider = container.querySelector(
				'[data-tolgee-language="en"]',
			);
			const intlProvider = tolgeeProvider?.querySelector(
				'[data-next-intl-locale="en"]',
			);

			expect(tolgeeProvider).not.toBeNull();
			expect(tolgeeProvider?.getAttribute("data-tolgee-static-data")).toBe(
				"{}",
			);
			expect(intlProvider).not.toBeNull();
			expect(intlProvider?.getAttribute("data-next-intl-messages")).toBe(
				'{"locale":"en"}',
			);
			expect(
				intlProvider?.querySelector('[data-testid="application-shell"]'),
			).not.toBeNull();
			expect(
				intlProvider?.querySelector('[data-testid="application-child"]'),
			).toBeNull();
			expect(
				intlProvider?.querySelector(
					'main[aria-busy="true"][aria-label="Loading application"]',
				),
			).not.toBeNull();
			expect(
				intlProvider?.querySelectorAll('[data-slot="skeleton"]').length,
			).toBeGreaterThanOrEqual(3);
		} finally {
			mockState.loadShellTranslations.mockImplementation(async () => ({
				locale: "en",
				namespaces: [],
				records: {},
				keyOwners: {},
			}));
		}
	});

	it("renders route children after translations resolve", async () => {
		const layout = await LocaleLayout({
			children: <main data-testid="application-child">Auth content</main>,
			params: Promise.resolve({ locale: "en" }),
		});
		const stream = await renderToReadableStream(layout);
		const html = await new Response(stream).text();

		expect(html).toContain('data-testid="application-child"');
		expect(html).toContain("Auth content");
	});
});
