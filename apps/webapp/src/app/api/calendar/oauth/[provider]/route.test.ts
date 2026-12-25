import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	employees: [] as { id: string; userId: string; organizationId: string }[],
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/env", () => ({ env: { BETTER_AUTH_SECRET: "calendar-test-secret" } }));
vi.mock("@/lib/app-url", () => ({ getDefaultAppBaseUrl: () => "https://app.test" }));
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: "user" },
				session: { activeOrganizationId: "org-active" },
			}),
		},
	},
}));
vi.mock("@/lib/calendar-sync/providers", () => ({
	isProviderSupported: () => true,
	getCalendarProvider: () => ({
		getAuthorizationUrl: ({ state }: { state: string }) =>
			`https://provider.test/authorize?state=${state}`,
	}),
}));
vi.mock("@/db", () => ({
	db: {
		query: {
			employee: {
				// Returns the first record that matches every value the route filters by.
				findFirst: async ({ where }: { where: SQL }) => {
					const { params } = new PgDialect().sqlToQuery(where);
					return mocks.employees.find((row) =>
						params.every((param) => param === row.userId || param === row.organizationId),
					);
				},
			},
		},
	},
}));

const { GET } = await import("./route");

const connect = () =>
	GET(new NextRequest("https://app.test/api/calendar/oauth/google"), {
		params: Promise.resolve({ provider: "google" }),
	});

describe("starting a calendar connection (#2469)", () => {
	beforeEach(() => {
		mocks.employees = [{ id: "employee-other", userId: "user", organizationId: "org-other" }];
	});

	it("signs the employee of the active organization", async () => {
		mocks.employees.push({ id: "employee-active", userId: "user", organizationId: "org-active" });

		const response = await connect();

		const state = new URL(response.headers.get("location") ?? "").searchParams.get("state") ?? "";
		const { payload } = JSON.parse(Buffer.from(state, "base64url").toString());
		expect(JSON.parse(payload)).toMatchObject({
			employeeId: "employee-active",
			organizationId: "org-active",
		});
	});

	it("refuses someone who is an employee only in another organization", async () => {
		const response = await connect();

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "Employee not found" });
	});
});
