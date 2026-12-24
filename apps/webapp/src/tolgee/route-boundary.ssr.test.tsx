import { useTranslate } from "@tolgee/react";
import { use } from "react";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NeutralPageLoading } from "@/components/shells/neutral-page-loading";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { TolgeeNextProvider } from "./client";
import { FeatureTranslationProvider } from "./feature-provider";
import {
	loadCatalogSlice,
	loadRouteCatalogSlice,
	loadShellTranslations,
} from "./load-translations";
import { RouteTranslationBoundary } from "./route-boundary";
import { ALL_LANGUAGES, APP_NAMESPACES, type Namespace } from "./shared";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("./load-translations", async (original) => {
	const module = await original<typeof import("./load-translations")>();
	return {
		...module,
		loadCatalogSlice: vi.fn(module.loadCatalogSlice),
		loadRouteCatalogSlice: vi.fn(module.loadRouteCatalogSlice),
	};
});

describe("render-local feature SSR", () => {
	it.each(ALL_LANGUAGES)(
		"renders recovery, report projects and nested settings wording immediately in %s",
		async (locale) => {
			const shell = await loadShellTranslations(locale);
			const complete = await loadCatalogSlice(locale, APP_NAMESPACES);
			const examples: { namespaces: Namespace[]; key: string }[] = [
				{ namespaces: ["common", "billing"], key: "billing.suspended.title" },
				{ namespaces: ["reports"], key: "reports.projects.title" },
				{
					namespaces: ["settings/generic", "settings/rules"],
					key: "settings/rules:settings.approvalPolicies.title",
				},
			];
			function DynamicLabel({ translationKey }: { translationKey: string }) {
				const { t } = useTranslate();
				return (
					<p>
						{t(translationKey)}|{t(`errors.noEmployee.${"title"}`)}|
						{t(`organization.createDialog.${"title"}`)}
					</p>
				);
			}
			for (const example of examples) {
				const slice = await loadCatalogSlice(locale, example.namespaces);
				const markup = renderToString(
					<TolgeeNextProvider slice={shell}>
						<FeatureTranslationProvider slice={slice}>
							<DynamicLabel translationKey={example.key} />
						</FeatureTranslationProvider>
					</TolgeeNextProvider>,
				);
				const expected = renderToString(
					<TolgeeNextProvider slice={complete}>
						<DynamicLabel translationKey={example.key} />
					</TolgeeNextProvider>,
				);
				expect(markup).toBe(expected);
				expect(markup).not.toContain(example.key);
			}
		},
	);

	it("streams the shared header while withholding a feature until its catalog resolves", async () => {
		const shell = await loadShellTranslations("de");
		const feature = await loadCatalogSlice("de", ["common", "reports"]);
		let resolve!: (value: typeof feature) => void;
		vi.mocked(loadRouteCatalogSlice).mockImplementationOnce(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		function Label({ translationKey }: { translationKey: string }) {
			const { t } = useTranslate();
			return <p>{t(translationKey)}</p>;
		}
		const stream = await renderToReadableStream(
			<html lang="de">
				<body>
					<TolgeeNextProvider slice={shell}>
						<Label translationKey="nav.reports" />
						<RouteTranslationBoundary
							route="/reports"
							params={Promise.resolve({ locale: "de" })}
							fallback={<NeutralPageLoading frame="page-wide" />}
						>
							<Label translationKey="reports.title" />
						</RouteTranslationBoundary>
					</TolgeeNextProvider>
				</body>
			</html>,
		);
		const reader = stream.getReader();
		const decoder = new TextDecoder();
		const first = decoder.decode((await reader.read()).value);
		expect(first).not.toContain("reports.title");
		expect(first).toContain("<!--$?");
		resolve(feature);
		let output = first;
		while (true) {
			const next = await reader.read();
			if (next.done) break;
			output += decoder.decode(next.value);
		}
		expect(output).toContain("Berichte");
		expect(output).not.toContain("reports.title");
	});

	it.each([
		[
			"/settings/teams",
			<SettingsContentLoading key="settings" width="standard" />,
			"Einstellungen werden geladen",
		],
		["/notifications", <NeutralPageLoading key="neutral" />, "Laden..."],
	])(
		"shows the translated fallback of %s while its catalog and then its page are pending",
		async (route, fallback, label) => {
			const shell = await loadShellTranslations("de");
			const feature = await loadCatalogSlice("de", ["common"]);
			let resolveCatalog!: (value: typeof feature) => void;
			vi.mocked(loadRouteCatalogSlice).mockImplementationOnce(
				() =>
					new Promise((done) => {
						resolveCatalog = done;
					}),
			);
			let resolvePage!: () => void;
			const pageData = new Promise<void>((done) => {
				resolvePage = done;
			});
			function Page() {
				use(pageData);
				return <p>Loaded page</p>;
			}
			const stream = await renderToReadableStream(
				<html lang="de">
					<body>
						<TolgeeNextProvider slice={shell}>
							<RouteTranslationBoundary
								route={route}
								params={Promise.resolve({ locale: "de" })}
								fallback={fallback}
							>
								<Page />
							</RouteTranslationBoundary>
						</TolgeeNextProvider>
					</body>
				</html>,
			);
			const reader = stream.getReader();
			const decoder = new TextDecoder();
			const first = decoder.decode((await reader.read()).value);
			expect(first).toContain(`aria-label="${label}"`);

			resolveCatalog(feature);
			const next = reader.read();
			const settled = await Promise.race([
				next.then(() => true),
				new Promise<boolean>((done) => setTimeout(() => done(false), 20)),
			]);
			expect(settled).toBe(false);

			resolvePage();
			expect(decoder.decode((await next).value)).toContain("Loaded page");
		},
	);
});
