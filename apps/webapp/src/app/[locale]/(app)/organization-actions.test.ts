import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	takenSlugs: new Set<string>(),
	askedSlug: "",
	session: { user: { id: "user-1" } } as { user: { id: string } } | null,
}));

vi.mock("drizzle-orm", async (importOriginal) => ({
	...(await importOriginal<typeof import("drizzle-orm")>()),
	eq: (_column: unknown, slug: string) => {
		mocks.askedSlug = slug;
	},
}));
vi.mock("@/db", () => ({
	db: {
		query: {
			organization: {
				findFirst: async () =>
					mocks.takenSlugs.has(mocks.askedSlug) ? { id: "org-1" } : undefined,
			},
		},
	},
}));
vi.mock("@/lib/auth/request-session", () => ({
	getRequestSession: async () => mocks.session,
}));

const { checkSlugAvailability, generateUniqueSlug } = await import("./organization-actions");

beforeEach(() => {
	mocks.takenSlugs = new Set(["acme", "docs-2"]);
	mocks.session = { user: { id: "user-1" } };
});

describe("checkSlugAvailability", () => {
	it.each([
		["free-org", true],
		["acme", false],
		["docs", false],
		["Docs", false],
		["orgid-6f7267", false],
	])("reports %s as available: %s", async (slug, available) => {
		expect(await checkSlugAvailability(slug)).toBe(available);
	});
});

describe("generateUniqueSlug", () => {
	it.each([
		["Free Org", "free-org"],
		["Acme", "acme-2"],
		["API", "api-2"],
		["Docs", "docs-3"],
		["OrgID 6f7267", "org-id-6f7267"],
	])("turns %s into %s", async (name, slug) => {
		expect(await generateUniqueSlug(name)).toBe(slug);
	});

	it("still ends on a free slug when a name starts with the reserved prefix and is taken", async () => {
		mocks.takenSlugs = new Set(["orgid", "org-id", "org-id-2"]);
		expect(await generateUniqueSlug("orgid")).toBe("org-id-3");
	});
});
