import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The real locale middleware: an equipment label prints a path without a locale.
const mocks = vi.hoisted(() => ({
	env: { APP_URL: "https://z8.example.com" } as Record<string, string | undefined>,
}));
vi.mock("@/env", () => ({ env: mocks.env }));
vi.mock("@/lib/setup/config-cache", () => ({
	isPlatformConfigured: async () => true,
}));
vi.mock("@/lib/domain/platform-domain", () => ({
	classifyDomainHost: () => null,
	resolvePlatformOrganization: async () => null,
}));
vi.mock("@/lib/domain/domain-service", () => ({
	getDomainConfig: async () => null,
}));
vi.mock("@/lib/rate-limit", () => ({
	checkRateLimit: async () => ({ allowed: true }),
	createRateLimitResponse: () => new Response(null, { status: 429 }),
	getClientIp: () => "203.0.113.1",
}));

import { proxy } from "./proxy";

const item = "21030000-0000-4000-8000-000000000040";

function scan(path: string, headers: Record<string, string> = {}) {
	return proxy(
		new NextRequest(`https://z8.example.com${path}`, {
			headers: { host: "z8.example.com", ...headers },
		}),
	);
}

describe("equipment label URL (#2103, Organization ADR 0014)", () => {
	beforeEach(() => {
		mocks.env.APP_URL = "https://z8.example.com";
	});

	it("opens a locale-free item URL in the reader's language", async () => {
		const response = await scan(`/equipment/items/${item}`, {
			"accept-language": "de-DE,de;q=0.9",
		});
		expect([307, 308]).toContain(response.status);
		expect(response.headers.get("location")).toBe(
			`https://z8.example.com/de/equipment/items/${item}`,
		);
	});

	it("prefers the reader's chosen language", async () => {
		const response = await scan(`/equipment/items/${item}`, {
			cookie: "NEXT_LOCALE=fr; better-auth.session_token=session",
			"accept-language": "de-DE,de;q=0.9",
		});
		expect(response.headers.get("location")).toBe(
			`https://z8.example.com/fr/equipment/items/${item}`,
		);
	});

	it("asks a signed-out reader to sign in and returns them to the item", async () => {
		const response = await scan(`/de/equipment/items/${item}`);
		expect(response.headers.get("location")).toBe(
			`https://z8.example.com/de/sign-in?callbackUrl=${encodeURIComponent(`/equipment/items/${item}`)}`,
		);
	});
});
