import { PassThrough } from "node:stream";
import type { ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AuthLayout from "./layout";

const mocks = vi.hoisted(() => ({
	classify: vi.fn(),
	platformConfig: vi.fn(),
	customConfig: vi.fn(),
	consentScript: vi.fn(),
	connection: vi.fn(),
	image: {
		src: "/backgrounds/test.webp",
		width: 2560,
		height: 1440,
		blurWidth: 8,
		blurHeight: 5,
		blurDataURL: "data:image/png;base64,preview",
	},
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));
vi.mock("next/headers", () => ({
	headers: async () => new Headers({ host: "localhost" }),
}));
vi.mock("@/env", () => ({ env: {} }));
vi.mock("@/components/auth-background-images", () => ({
	AUTH_BACKGROUND_IMAGES: [mocks.image],
	selectRandomAuthBackgroundImage: () => mocks.image,
}));
vi.mock("@/lib/domain", () => ({
	classifyDomainHost: mocks.classify,
	getPlatformDomainConfig: mocks.platformConfig,
	getDomainConfig: mocks.customConfig,
}));
vi.mock("@/lib/domain/request-domain", () => ({
	getCustomDomainFromHeaders: () =>
		mocks.classify()?.type === "customDomain" ? mocks.classify().hostname : null,
}));
vi.mock("@/lib/platform-settings", () => ({
	getCookieConsentScript: mocks.consentScript,
}));
vi.mock("@/tolgee/shared", () => ({ ALL_LANGUAGES: ["en"] }));
vi.mock("@/tolgee/route-boundary", () => ({
	RouteTranslationBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/auth/domain-auth-context", () => ({
	DomainAuthProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/info-footer", () => ({ InfoFooter: () => null }));
vi.mock("@/components/auth-shell-controls", () => ({ AuthShellControls: () => null }));
vi.mock("@/components/shells/auth-content-loading", () => ({
	AuthContentLoading: () => <div>Loading form</div>,
}));
vi.mock("@/components/ui/loading-region", () => ({
	LoadingRegion: ({
		children,
		className,
	}: {
		children: ReactNode;
		className: string;
	}) => (
		<div className={className} role="status">
			{children}
		</div>
	),
}));

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((complete) => {
		resolve = complete;
	});
	return { promise, resolve };
}

const UPLOADED = "https://files.acme.test/branding/background.webp";

function hostConfig(backgroundImageUrl: string | null) {
	return {
		organizationId: "org_1",
		branding: {
			logoUrl: null,
			backgroundImageUrl,
			appName: null,
			primaryColor: null,
			accentColor: null,
		},
		turnstile: { enabled: false, siteKey: null, isEnterprise: false },
	};
}

function streamLayout() {
	const output = new PassThrough();
	const page = { html: "", errors: [] as unknown[] };
	output.on("data", (chunk) => {
		page.html += chunk.toString();
	});
	const completed = new Promise<void>((resolve, reject) => {
		output.on("end", resolve);
		output.on("error", reject);
	});
	const stream = renderToPipeableStream(
		<AuthLayout params={Promise.resolve({ locale: "en" })}>
			<div>Ready form</div>
		</AuthLayout>,
		{
			onShellReady() {
				stream.pipe(output);
			},
			onError(error) {
				page.errors.push(error);
			},
		},
	);
	return { page, completed, abort: () => stream.abort() };
}

function expectNoBundledImage(html: string) {
	expect(html).not.toContain(encodeURIComponent(mocks.image.src));
	expect(html).not.toContain(mocks.image.src);
	expect(html).not.toContain(mocks.image.blurDataURL);
}

describe("auth background streaming", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.classify.mockReturnValue({ type: "main", hostname: "localhost" });
		mocks.platformConfig.mockResolvedValue(null);
		mocks.customConfig.mockResolvedValue(null);
		mocks.consentScript.mockResolvedValue(null);
	});

	it("streams the main domain's image while the domain and consent lookups are pending", async () => {
		const domain = deferred<null>();
		const consent = deferred<null>();
		const request = deferred<void>();
		mocks.platformConfig.mockReturnValue(domain.promise);
		mocks.consentScript.mockReturnValue(consent.promise);
		mocks.connection.mockReturnValue(request.promise);
		const { page, completed, abort } = streamLayout();

		try {
			await vi.waitFor(() => expect(page.html).toContain("Loading form"));
			// The static shell is shared by every host, so it must not preview a bundled image.
			expectNoBundledImage(page.html);
			request.resolve();
			await vi.waitFor(() => expect(page.html).toContain("<img"));
			expect(page.html).toContain('rel="preload"');
			expect(page.html).toContain(
				'sizes="(min-aspect-ratio: 2560/1440) 100vw, 178vh"',
			);
			expect(page.html).not.toContain("Ready form");
			expect(page.html).toContain(
				'class="relative z-10 min-h-svh overflow-x-hidden"',
			);
			domain.resolve(null);
			consent.resolve(null);
			await completed;
			expect(page.html).toContain("Ready form");
			expect(page.errors).toEqual([]);
		} finally {
			abort();
		}
	});

	describe.each([
		{
			host: "custom domain",
			classification: { type: "customDomain", hostname: "login.acme.test" },
			lookup: mocks.customConfig,
		},
		{
			host: "platform organization subdomain",
			classification: {
				type: "platformOrganization",
				hostname: "acme.time.offdot.eu",
				label: "acme",
				rootDomain: "time.offdot.eu",
			},
			lookup: mocks.platformConfig,
		},
	])("on a $host", ({ classification, lookup }) => {
		beforeEach(() => {
			mocks.classify.mockReturnValue(classification);
		});

		it("shows the plain background until the uploaded image is known, then only that image", async () => {
			const config = deferred<ReturnType<typeof hostConfig>>();
			lookup.mockReturnValue(config.promise);
			const { page, completed, abort } = streamLayout();

			try {
				await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
				await vi.waitFor(() => expect(page.html).toContain("Loading form"));
				expectNoBundledImage(page.html);
				expect(page.html).not.toContain("<img");

				config.resolve(hostConfig(UPLOADED));
				await completed;
				expect(page.html).toContain(`href="${UPLOADED}"`);
				expect(page.html).toContain("background-image:url(");
				expect(page.html).not.toContain("/_next/image");
				expectNoBundledImage(page.html);
				// A failed <img> can leave a broken-image icon; a failed CSS background cannot.
				expect(page.html).not.toContain("<img");
				expect(page.html).toContain("Ready form");
				expect(page.errors).toEqual([]);
			} finally {
				abort();
			}
		});

		it.each([
			["the organization has no uploaded image", hostConfig(null)],
			["the organization has no branding", { ...hostConfig(null), branding: null }],
		])("shows a bundled image when %s", async (_case, config) => {
			lookup.mockResolvedValue(config);
			const { page, completed } = streamLayout();
			await completed;
			expect(page.html).toContain("<img");
			expect(page.html).toContain(encodeURIComponent(mocks.image.src));
			expect(page.errors).toEqual([]);
		});
	});
});
