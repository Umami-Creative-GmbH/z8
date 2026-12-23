import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	rows: vi.fn(),
	select: vi.fn(),
	where: vi.fn(),
	findOrganization: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/env", () => ({
	env: { MAIN_DOMAIN: "time.offdot.eu", PLATFORM_DOMAIN: "time.offdot.eu" },
}));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ warn: state.warn }) }));
vi.mock("@/lib/social-oauth", () => ({ getConfiguredProviders: vi.fn() }));
vi.mock("./host-auth-config", () => ({ getPlatformAuthConfig: vi.fn() }));
vi.mock("@/db", () => {
	const query = {
		from: () => query,
		innerJoin: () => query,
		where: (condition: unknown) => {
			state.where(condition);
			return query;
		},
		limit: () => state.rows(),
	};
	return {
		db: {
			select: (columns: unknown) => {
				state.select(columns);
				return query;
			},
			query: { organization: { findFirst: state.findOrganization } },
		},
	};
});

import { getHostBrandColors } from "./request-branding";

const colors = { primaryColor: "#0f62fe", accentColor: null };
const whereParams = () => new PgDialect().sqlToQuery(state.where.mock.calls[0]?.[0] as SQL).params;

describe("getHostBrandColors", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		state.rows.mockResolvedValue([colors]);
	});

	it.each([null, "time.offdot.eu", "localhost:3000", "a.b.time.offdot.eu"])(
		"keeps the default theme without a query on %s",
		async (host) => {
			await expect(getHostBrandColors(host)).resolves.toBeNull();
			expect(state.select).not.toHaveBeenCalled();
			expect(state.findOrganization).not.toHaveBeenCalled();
		},
	);

	it("reads a custom domain's colors only when the domain is verified", async () => {
		await expect(getHostBrandColors("Login.Acme.test:443")).resolves.toEqual(colors);
		expect(state.select).toHaveBeenCalledOnce();
		expect(whereParams()).toEqual(["login.acme.test", true]);
	});

	it("reads the colors of a platform subdomain's organization", async () => {
		state.findOrganization.mockResolvedValue({ id: "org-1", slug: "acme", name: "Acme" });
		await expect(getHostBrandColors("acme.time.offdot.eu")).resolves.toEqual(colors);
		expect(whereParams()).toEqual(["org-1"]);
	});

	it("keeps the default theme for unknown organizations and missing branding", async () => {
		await expect(getHostBrandColors("nobody.time.offdot.eu")).resolves.toBeNull();
		expect(state.select).not.toHaveBeenCalled();

		state.rows.mockResolvedValue([]);
		await expect(getHostBrandColors("login.plain.test")).resolves.toBeNull();
	});

	it("keeps the default theme when the lookup fails", async () => {
		state.rows.mockRejectedValue(new Error("database down"));
		await expect(getHostBrandColors("login.broken.test")).resolves.toBeNull();
		expect(state.warn).toHaveBeenCalledOnce();
	});
});
