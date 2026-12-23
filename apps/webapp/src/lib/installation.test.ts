import { beforeEach, describe, expect, it, vi } from "vitest";

const { env } = vi.hoisted(() => ({
	env: {} as Record<string, string | undefined>,
}));

vi.mock("@/env", () => ({ env }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/social-oauth", () => ({ getConfiguredProviders: vi.fn() }));

import vectorFile from "./telemetry-protocol-vectors.json";
import { getInstallationDomain, getInstallationLicenseType } from "./installation";

beforeEach(() => {
	for (const key of Object.keys(env)) delete env[key];
});

describe("getInstallationDomain", () => {
	it("is unknown without a configured main address", () => {
		env.PLATFORM_DOMAIN = "platform.example.com";
		expect(getInstallationDomain()).toBeNull();
	});

	it("prefers APP_URL over the other main addresses", () => {
		env.NEXT_PUBLIC_APP_URL = "https://public.example.com";
		expect(getInstallationDomain()).toBe("public.example.com");
		env.BETTER_AUTH_URL = "https://auth.example.com";
		expect(getInstallationDomain()).toBe("auth.example.com");
		env.APP_URL = "https://app.example.com";
		expect(getInstallationDomain()).toBe("app.example.com");
	});

	it.each([
		["https://Time.Example.COM:8443/login?x=1", "time.example.com"],
		["https://münchen.de", "xn--mnchen-3ya.de"],
		["http://localhost:3000", "localhost"],
		["http://time.local", "time.local"],
		["https://time.example.com.", "time.example.com"],
	])("reports only the host name of %s", (url, domain) => {
		env.APP_URL = url;
		expect(getInstallationDomain()).toBe(domain);
	});

	it.each([
		"http://192.168.1.10:3000",
		"http://0x7f.1",
		"http://[::1]:3000",
		"https://time_1.example.com",
	])("reports no domain for %s, not another configured address", (url) => {
		env.APP_URL = url;
		env.BETTER_AUTH_URL = "https://auth.example.com";
		expect(getInstallationDomain()).toBeNull();
	});

	it.each(vectorFile.domains.accepted)("keeps the accepted domain %s", (domain) => {
		env.APP_URL = `https://${domain}`;
		expect(getInstallationDomain()).toBe(domain);
	});
});

describe("getInstallationLicenseType", () => {
	it("is community unless the operator declares an enterprise license", () => {
		expect(getInstallationLicenseType()).toBe("community");
		env.LICENSE_TYPE = "community";
		expect(getInstallationLicenseType()).toBe("community");
		env.LICENSE_TYPE = "enterprise";
		expect(getInstallationLicenseType()).toBe("enterprise");
	});
});
