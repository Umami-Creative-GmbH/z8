import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializedLog } from "@/test/log-redaction";

const mocks = vi.hoisted(() => {
	const rows = vi.fn();
	return {
		requestHeaders: new Headers(),
		getSession: vi.fn(),
		rows,
		select: () => ({ from: () => ({ where: () => ({ limit: rows }) }) }),
		log: vi.fn(),
	};
});

vi.mock("@/env", () => ({ env: { NODE_ENV: "production" } }));
vi.mock("next/headers", () => ({ headers: async () => mocks.requestHeaders }));
vi.mock("next/server", async () => ({
	...(await vi.importActual<typeof import("next/server")>("next/server")),
	connection: async () => {},
}));
vi.mock("@/lib/auth", () => ({
	auth: { api: { getSession: mocks.getSession, setActiveOrganization: vi.fn() } },
}));
vi.mock("@/lib/auth-helpers", () => ({ getUserOrganizations: async () => [] }));
vi.mock("@/lib/app-url", () => ({ getDefaultAppBaseUrl: () => "https://app.example.com" }));
vi.mock("@/lib/organization-mfa/organization-access", () => ({
	getOrganizationAccessRequirement: async () => ({ allowed: true, reason: "disabled" }),
}));
vi.mock("@/db", () => ({ db: { select: mocks.select } }));
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ warn: mocks.log, info: mocks.log, error: mocks.log }),
}));

const { POST: switchOrganization } = await import("@/app/api/organizations/switch/route");
const { GET: organizationStatus } = await import("@/app/api/session/organization-status/route");

const requestSwitch = () =>
	switchOrganization(
		new Request("https://app.example.com/api/organizations/switch", {
			method: "POST",
			body: JSON.stringify({ organizationId: "org-1" }),
		}) as NextRequest,
	);

const signedIn = { user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } };

describe("auth request diagnostics in the log (#2353)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.rows
			.mockReset()
			.mockResolvedValueOnce([{ status: "approved" }])
			.mockResolvedValueOnce([{ isActive: true }]);
	});

	describe.each([
		["one address", "203.0.113.42", ["203.0.113.42"]],
		["a list", "203.0.113.42, 198.51.100.7", ["203.0.113.42", "198.51.100.7"]],
		["an IPv6 address", "2001:db8::42", ["2001:db8::42"]],
	])("with %s in x-forwarded-for", (_, forwardedFor, addresses) => {
		it.each([
			["Organization switch requested without an authenticated session", requestSwitch, null],
			["Organization switched successfully", requestSwitch, signedIn],
			["Organization status requested without an authenticated session", organizationStatus, null],
			["Organization status resolved", organizationStatus, signedIn],
		])("logs no client address: %s", async (message, send, session) => {
			mocks.requestHeaders = new Headers({
				host: "app.example.com",
				"x-forwarded-for": forwardedFor,
			});
			mocks.getSession.mockResolvedValue(session);

			await send();

			expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ host: "app.example.com" }),
				message,
			);
			const logged = await serializedLog(mocks.log.mock.calls[0][0]);
			for (const address of addresses) expect(logged).not.toContain(address);
		});
	});
});
