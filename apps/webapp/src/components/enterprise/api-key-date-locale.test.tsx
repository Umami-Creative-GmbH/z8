/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiKeyResponse } from "@/lib/validations/api-key";
import { createTestTolgee, render } from "@/test/render-with-translations";
import { ApiKeyEditDialog } from "./api-key-edit-dialog";
import { ApiKeyPageClient } from "./api-key-page-client";
import { ApiKeyShowDialog } from "./api-key-show-dialog";

vi.mock("@/app/[locale]/(app)/settings/enterprise/api-keys/actions", () => ({
	deleteApiKey: vi.fn(),
	createApiKey: vi.fn(),
	updateApiKey: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/enterprise/api-keys/view-actions", () => ({
	readApiKeysForView: vi.fn(),
}));

vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));

// Half an hour before midnight UTC: a zone ahead of UTC would show the next day.
const apiKey: ApiKeyResponse = {
	id: "example-key",
	name: "Payroll sync",
	prefix: "z8_example",
	organizationId: "example-org",
	createdBy: null,
	creator: null,
	createdAt: "2026-10-31T23:30:00Z",
	updatedAt: "2026-10-31T23:30:00Z",
	expiresAt: "2099-10-31T23:30:00Z",
	lastRequest: "2026-12-05T23:30:00Z",
	enabled: true,
	scopes: ["employees:read"],
	rateLimitEnabled: true,
	rateLimitMax: 100,
	rateLimitTimeWindow: 60_000,
	requestCount: 0,
};

function renderPage(language: string, ui: ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
	});
	return render(
		<TolgeeProvider tolgee={createTestTolgee(language)}>
			<QueryClientProvider client={client}>{ui}</QueryClientProvider>
		</TolgeeProvider>,
	);
}

afterEach(cleanup);

// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
describe.each([
	{
		language: "de",
		created: "31. Okt. 2026",
		expires: "31. Okt. 2099",
		lastUsed: "5. Dez. 2026",
	},
	{ language: "en", created: "Oct 31, 2026", expires: "Oct 31, 2099", lastUsed: "Dec 5, 2026" },
])("API key dates on a page in $language", ({ language, created, expires, lastUsed }) => {
	it("lists created, expiry and last use in the page language and UTC", () => {
		renderPage(
			language,
			<ApiKeyPageClient
				organizationId="example-org"
				currentUserId="example-admin"
				initialApiKeys={[apiKey]}
			/>,
		);
		expect(screen.getByText(`Created ${created}`)).toBeTruthy();
		expect(screen.getByText(expires)).toBeTruthy();
		expect(screen.getByText(lastUsed)).toBeTruthy();
	});

	it("shows the creation date of an edited key in the page language and UTC", () => {
		renderPage(
			language,
			<ApiKeyEditDialog organizationId="example-org" apiKey={apiKey} open onOpenChange={vi.fn()} />,
		);
		expect(screen.getByText(`Created ${created}`)).toBeTruthy();
	});

	it("shows the expiry of a new key in the page language and UTC", () => {
		renderPage(
			language,
			<ApiKeyShowDialog
				apiKey={{
					id: apiKey.id,
					key: "public-test-dummy",
					name: apiKey.name,
					prefix: apiKey.prefix,
					expiresAt: apiKey.expiresAt,
				}}
				open
				onOpenChange={vi.fn()}
			/>,
		);
		expect(screen.getByText(expires)).toBeTruthy();
	});
});
