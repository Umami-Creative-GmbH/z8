import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerCustomDomain, updateOrganizationBranding } from "./domain-service";

const { env, findBranding, findFirst, set, values } = vi.hoisted(() => ({
	env: { PLATFORM_DOMAIN: "Tenants.Example.Net.:443", MAIN_DOMAIN: "ui.example.org" },
	findBranding: vi.fn(),
	findFirst: vi.fn(),
	set: vi.fn(),
	values: vi.fn(),
}));

vi.mock("@/lib/social-oauth", () => ({ getConfiguredProviders: vi.fn() }));
vi.mock("@/env", () => ({ env }));
vi.mock("@/db", () => ({
	db: {
		query: {
			organizationDomain: { findFirst },
			organizationBranding: { findFirst: findBranding },
		},
		update: () => ({ set }),
		insert: () => ({ values }),
	},
}));

describe("custom domain registration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		findFirst.mockResolvedValue(undefined);
		values.mockReturnValue({ returning: async () => [{ id: "domain-id" }] });
	});

	it.each([
		"TENANTS.example.net.:443",
		"one.two.tenants.example.net",
		"ui.example.org",
		"login.ui.example.org.",
		"time.offdot.eu",
		"acme.time.offdot.eu",
		"z8-time.app",
		"ui.z8-time.app",
		"acme.ui.z8-time.app",
	])(
		"reserves the configured, hosted and retired platform domains and their descendants (%s)",
		async (host) => {
			await expect(registerCustomDomain("org", host)).rejects.toThrow("reserved");
			expect(findFirst).not.toHaveBeenCalled();
			expect(values).not.toHaveBeenCalled();
		},
	);

	it("allows a customer hostname that shares only part of a DNS label", async () => {
		await registerCustomDomain("org", "MyTenants.example.net.:443");
		expect(values).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org",
				domain: "mytenants.example.net",
				domainVerified: false,
			}),
		);
	});
});

describe("organization branding update", () => {
	const stored = {
		logoUrl: "/logo.png",
		backgroundImageUrl: "/background.png",
		appName: "Acme",
		primaryColor: "#0f62fe",
		accentColor: "#ff0000",
	};

	beforeEach(() => {
		vi.clearAllMocks();
		findBranding.mockResolvedValue(stored);
		set.mockReturnValue({ where: async () => undefined });
	});

	it("clears fields set to null", async () => {
		const cleared = {
			logoUrl: null,
			backgroundImageUrl: null,
			appName: null,
			primaryColor: null,
			accentColor: null,
		};
		await updateOrganizationBranding("org", cleared);
		expect(set).toHaveBeenCalledWith(cleared);
	});

	it("keeps fields that are left out", async () => {
		await updateOrganizationBranding("org", { primaryColor: "#123456", accentColor: null });
		expect(set).toHaveBeenCalledWith({
			...stored,
			primaryColor: "#123456",
			accentColor: null,
		});
	});
});
