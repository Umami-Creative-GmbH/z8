import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
	env: {
		MAIN_DOMAIN: "time.offdot.eu" as string | undefined,
		PLATFORM_DOMAIN: "time.offdot.eu" as string | undefined,
		APP_URL: undefined as string | undefined,
		BETTER_AUTH_URL: undefined as string | undefined,
		NEXT_PUBLIC_APP_URL: undefined as string | undefined,
	},
	db: {
		query: {
			organization: {
				findFirst: vi.fn(),
			},
			organizationBranding: {
				findFirst: vi.fn(),
			},
		},
	},
	getConfiguredProviders: vi.fn(),
	getPlatformAuthConfig: vi.fn(),
}));

vi.mock("@/env", () => ({ env: mockState.env }));
vi.mock("@/db", () => ({ db: mockState.db }));
vi.mock("@/lib/social-oauth", () => ({ getConfiguredProviders: mockState.getConfiguredProviders }));
vi.mock("./host-auth-config", () => ({ getPlatformAuthConfig: mockState.getPlatformAuthConfig }));

const ENTRA_ONLY = {
	emailPasswordEnabled: false,
	socialProvidersEnabled: [],
	ssoEnabled: true,
	ssoProviderId: "entra-acme",
	passkeyEnabled: false,
	registrationEnabled: false,
};

const {
	classifyDomainHost,
	getPlatformDomainConfig,
	getPlatformOrganizationAliasLabel,
	getPlatformOrganizationLabel,
	normalizeDomainHost,
	resolvePlatformOrganization,
} = await import("./platform-domain");

describe("platform domain host helpers", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.db.query.organization.findFirst.mockReset();
		mockState.db.query.organizationBranding.findFirst.mockReset();
		mockState.getConfiguredProviders.mockReset();
		mockState.env.MAIN_DOMAIN = "time.offdot.eu";
		mockState.env.PLATFORM_DOMAIN = "time.offdot.eu";
		mockState.env.APP_URL = undefined;
		mockState.env.BETTER_AUTH_URL = undefined;
		mockState.env.NEXT_PUBLIC_APP_URL = undefined;
		mockState.getConfiguredProviders.mockResolvedValue({
			google: false,
			github: false,
			linkedin: false,
			apple: false,
		});
	});

	it("normalizes hosts by lowercasing and removing ports", () => {
		expect(normalizeDomainHost("Acme.Time.OffDot.EU:443")).toBe("acme.time.offdot.eu");
		expect(normalizeDomainHost("https://Acme.Time.OffDot.EU/login")).toBe("acme.time.offdot.eu");
		expect(normalizeDomainHost("  ")).toBeNull();
	});

	it("classifies the main domain and localhost as main", () => {
		expect(classifyDomainHost("time.offdot.eu")).toEqual({
			type: "main",
			hostname: "time.offdot.eu",
		});
		expect(classifyDomainHost("localhost:3000")).toEqual({ type: "main", hostname: "localhost" });
		expect(classifyDomainHost("tenant.localhost:3000")).toEqual({
			type: "main",
			hostname: "tenant.localhost",
		});
	});

	it("classifies one-label platform organization subdomains", () => {
		expect(classifyDomainHost("acme.time.offdot.eu")).toEqual({
			type: "platformOrganization",
			hostname: "acme.time.offdot.eu",
			label: "acme",
			rootDomain: "time.offdot.eu",
		});
		expect(getPlatformOrganizationLabel("org_123.time.offdot.eu")).toBe("org_123");
	});

	it("builds a dns-safe organization id alias label", () => {
		expect(getPlatformOrganizationAliasLabel("Org_ID-123")).toBe("orgid-4f72675f49442d313233");
	});

	it("classifies one-label localhost platform subdomains as organizations", () => {
		mockState.env.PLATFORM_DOMAIN = "localhost:3000";
		mockState.env.MAIN_DOMAIN = "localhost:3000";

		expect(classifyDomainHost("acme.localhost:3000")).toEqual({
			type: "platformOrganization",
			hostname: "acme.localhost",
			label: "acme",
			rootDomain: "localhost",
		});
	});

	it("uses the hosted platform domain when none is configured", () => {
		mockState.env.PLATFORM_DOMAIN = undefined;
		mockState.env.MAIN_DOMAIN = undefined;

		expect(classifyDomainHost("time.offdot.eu")?.type).toBe("main");
		expect(getPlatformOrganizationLabel("acme.time.offdot.eu")).toBe("acme");
		expect(classifyDomainHost("a.b.time.offdot.eu")?.type).toBe("unknownPlatform");
	});

	it("does not classify multi-level platform hosts as organization subdomains", () => {
		expect(classifyDomainHost("deep.acme.time.offdot.eu")).toEqual({
			type: "unknownPlatform",
			hostname: "deep.acme.time.offdot.eu",
			rootDomain: "time.offdot.eu",
		});
	});

	it("classifies unrelated hosts as custom domain candidates", () => {
		expect(classifyDomainHost("login.acme.test")).toEqual({
			type: "customDomain",
			hostname: "login.acme.test",
		});
	});

	it.each(["APP_URL", "BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL"] as const)(
		"classifies the exact valid %s hostname as main without broadening tenant subdomains",
		(setting) => {
			mockState.env[setting] = "https://SELFHOST.example.net:8443/sign-in";
			expect(classifyDomainHost("selfhost.example.net:8443")).toEqual({
				type: "main", hostname: "selfhost.example.net",
			});
			for (const host of ["team.selfhost.example.net", "selfhost.example.net.attacker.org", "login.acme.test"]) {
				expect(classifyDomainHost(host)).toEqual({ type: "customDomain", hostname: host });
			}
		},
	);

	it.each(["ftp://selfhost.example.net", "https://user:password@selfhost.example.net", "https://*.example.net", "selfhost.example.net"])(
		"does not recognize invalid/non-web operator URL %s as a main host",
		(url) => {
			mockState.env.APP_URL = url;
			expect(classifyDomainHost("selfhost.example.net")?.type).toBe("customDomain");
		},
	);
});

describe("platform organization resolution", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.db.query.organization.findFirst.mockReset();
		mockState.db.query.organizationBranding.findFirst.mockReset();
		mockState.getConfiguredProviders.mockReset();
		mockState.env.MAIN_DOMAIN = "time.offdot.eu";
		mockState.env.PLATFORM_DOMAIN = "time.offdot.eu";
		mockState.getConfiguredProviders.mockResolvedValue({
			google: false,
			github: false,
			linkedin: false,
			apple: false,
		});
	});

	it("resolves platform labels by slug when no id matches", async () => {
		mockState.db.query.organization.findFirst
			.mockResolvedValueOnce({ id: "org_slug", slug: "acme", name: "Acme" })
			.mockResolvedValueOnce(null);

		const result = await resolvePlatformOrganization("acme");

		expect(result).toEqual({ id: "org_slug", slug: "acme", name: "Acme" });
		expect(mockState.db.query.organization.findFirst).toHaveBeenCalledTimes(2);
	});

	it("prefers organization id aliases when a slug shadows another organization id", async () => {
		mockState.db.query.organization.findFirst
			.mockResolvedValueOnce({ id: "org_shadow", slug: "org_victim", name: "Shadow" })
			.mockResolvedValueOnce({ id: "org_victim", slug: "victim", name: "Victim" });

		const result = await resolvePlatformOrganization("org_victim");

		expect(result).toEqual({ id: "org_victim", slug: "victim", name: "Victim" });
		expect(mockState.db.query.organization.findFirst).toHaveBeenCalledTimes(2);
	});

	it("falls back to organization id when no slug matches", async () => {
		mockState.db.query.organization.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "org_123", slug: "acme", name: "Acme" });

		const result = await resolvePlatformOrganization("org_123");

		expect(result).toEqual({ id: "org_123", slug: "acme", name: "Acme" });
		expect(mockState.db.query.organization.findFirst).toHaveBeenCalledTimes(2);
	});

	it("resolves encoded organization id aliases without lowercasing the id", async () => {
		mockState.db.query.organization.findFirst
			.mockResolvedValueOnce({ id: "Org_ID-123", slug: "acme", name: "Acme" })
			.mockResolvedValueOnce(null);

		const result = await resolvePlatformOrganization("orgid-4f72675f49442d313233");

		expect(result).toEqual({ id: "Org_ID-123", slug: "acme", name: "Acme" });
		expect(mockState.db.query.organization.findFirst).toHaveBeenCalledTimes(2);
	});

	it("returns null when neither slug nor id matches", async () => {
		mockState.db.query.organization.findFirst.mockResolvedValue(null);

		await expect(resolvePlatformOrganization("missing")).resolves.toBeNull();
	});

	it("builds a domain auth context for platform organization subdomains", async () => {
		mockState.db.query.organization.findFirst.mockResolvedValueOnce({
			id: "org_123",
			slug: "acme",
			name: "Acme",
		});
		mockState.getPlatformAuthConfig.mockResolvedValueOnce(ENTRA_ONLY);
		mockState.db.query.organizationBranding.findFirst.mockResolvedValueOnce({
			logoUrl: "https://cdn.example/logo.png",
			backgroundImageUrl: null,
			appName: "Acme Time",
			primaryColor: "#2563eb",
			accentColor: "#0ea5e9",
		});
		mockState.getConfiguredProviders.mockResolvedValueOnce({
			google: true,
			github: false,
			linkedin: false,
			apple: false,
		});

		const result = await getPlatformDomainConfig("acme.time.offdot.eu");

		expect(mockState.getPlatformAuthConfig).toHaveBeenCalledWith("org_123");
		expect(result).toEqual({
			organizationId: "org_123",
			organizationSlug: "acme",
			domain: "acme.time.offdot.eu",
			canonicalDomain: "acme.time.offdot.eu",
			isCanonical: true,
			// The organization's own canonical-domain sign-in methods, SSO included (#1885).
			authConfig: ENTRA_ONLY,
			branding: {
				logoUrl: "https://cdn.example/logo.png",
				backgroundImageUrl: null,
				appName: "Acme Time",
				primaryColor: "#2563eb",
				accentColor: "#0ea5e9",
			},
			socialOAuthConfigured: {
				google: true,
				github: false,
				linkedin: false,
				apple: false,
			},
			turnstile: {
				enabled: false,
				siteKey: null,
				isEnterprise: false,
			},
		});
	});

	it("marks organization id hosts as aliases with slug canonical domain", async () => {
		mockState.db.query.organization.findFirst
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: "org_123", slug: "acme", name: "Acme" });
		mockState.db.query.organizationBranding.findFirst.mockResolvedValueOnce(null);
		mockState.getPlatformAuthConfig.mockResolvedValueOnce(ENTRA_ONLY);

		const result = await getPlatformDomainConfig("org_123.time.offdot.eu");

		expect(result?.organizationId).toBe("org_123");
		expect(result?.organizationSlug).toBe("acme");
		expect(result?.domain).toBe("org_123.time.offdot.eu");
		expect(result?.canonicalDomain).toBe("acme.time.offdot.eu");
		expect(result?.isCanonical).toBe(false);
	});
});
