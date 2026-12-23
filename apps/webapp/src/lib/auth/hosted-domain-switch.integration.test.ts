/**
 * #2357: the release goes live before the deployment's domain settings are
 * switched, so production's own `auth` must sign people in under both. Only
 * the settings and Redis are replaced; the settings are read once per process,
 * so each case loads the module again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const settings = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));

vi.mock("@/env", async (importOriginal) => {
	const { env } = await importOriginal<typeof import("@/env")>();
	return {
		env: new Proxy(env, {
			get: (target, name: string) =>
				name in settings.current
					? settings.current[name]
					: (target as Record<string, unknown>)[name],
		}),
	};
});
vi.mock("@/lib/redis", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/redis")>()),
	secondaryStorage: {
		increment: async () => 1,
		getAndDelete: async () => null,
		get: async () => null,
		set: async () => undefined,
		delete: async () => undefined,
		deleteOrThrow: async () => undefined,
	},
}));

const database = await import("@/db");

const user = "t2357-user";
const organization = "t2357-org";
const slug = "t2357-acme";
const password = "t2357-test-password";

const beforeSwitch = {
	APP_URL: "https://ui.z8-time.app",
	BETTER_AUTH_URL: "https://ui.z8-time.app",
	NEXT_PUBLIC_APP_URL: undefined,
	PLATFORM_DOMAIN: "ui.z8-time.app",
	MAIN_DOMAIN: "z8-time.app",
	TURNSTILE_SITE_KEY: undefined,
};
const afterSwitch = {
	APP_URL: "https://time.offdot.eu",
	BETTER_AUTH_URL: "https://time.offdot.eu",
	NEXT_PUBLIC_APP_URL: undefined,
	PLATFORM_DOMAIN: "time.offdot.eu",
	MAIN_DOMAIN: "time.offdot.eu",
	TURNSTILE_SITE_KEY: undefined,
};

async function loadAuth(deployment: Record<string, string | undefined>) {
	settings.current = deployment;
	vi.resetModules();
	// The suite's own pool, which the integration setup closes.
	vi.doMock("@/db", () => database);
	return (await import("@/lib/auth")).auth;
}

describe("sign-in across the hosted domain switch", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const pool = integrationAdminPool();

	async function cleanup() {
		await pool.query("delete from organization where id = $1", [organization]);
		await pool.query('delete from "user" where id = $1', [user]);
	}

	beforeEach(async () => {
		await cleanup();
		await pool.query(
			`insert into "user" (id, name, email, email_verified, created_at, updated_at)
			 values ($1, $1, $2, true, now(), now())`,
			[user, `${user}@example.test`],
		);
		await pool.query(
			"insert into organization (id, name, slug, created_at) values ($1, $1, $2, now())",
			[organization, slug],
		);
	});
	afterEach(cleanup);

	async function signIn(deployment: Record<string, string | undefined>, host: string) {
		const auth = await loadAuth(deployment);
		await pool.query(
			`insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at)
			 values ($1, $1, 'credential', $1, $2, now(), now())`,
			[user, await (await auth.$context).password.hash(password)],
		);
		const origin = `https://${host}`;
		const request = (path: string, init: RequestInit = {}) =>
			auth.handler(
				new Request(`${origin}/api/auth${path}`, {
					...init,
					headers: { host, origin, "content-type": "application/json", ...init.headers },
				}),
			);
		const response = await request("/sign-in/email", {
			method: "POST",
			body: JSON.stringify({ email: `${user}@example.test`, password }),
		});
		return { request, response, cookies: response.headers.getSetCookie() };
	}

	it.each([
		["the current settings, on the main host", beforeSwitch, "ui.z8-time.app"],
		["the current settings, on an organization host", beforeSwitch, `${slug}.ui.z8-time.app`],
		["the new settings, on the main host", afterSwitch, "time.offdot.eu"],
		["the new settings, on an organization host", afterSwitch, `${slug}.time.offdot.eu`],
	])("signs in with %s, and keeps the session on that host", async (_case, deployment, host) => {
		const { request, response, cookies } = await signIn(deployment, host);

		expect(response.status).toBe(200);
		expect(cookies.some((cookie) => cookie.includes("session_token="))).toBe(true);
		expect(cookies.filter((cookie) => /;\s*domain=/i.test(cookie))).toEqual([]);

		const session = await request("/get-session", {
			headers: { cookie: cookies.map((cookie) => cookie.split(";")[0]).join("; ") },
		});
		expect(await session.json()).toMatchObject({ user: { id: user } });
	});

	it.each(["ui.z8-time.app", `${slug}.ui.z8-time.app`])(
		"refuses a sign-in that still reaches the retired host %s under the new settings",
		async (host) => {
			const { response, cookies } = await signIn(afterSwitch, host);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ code: "TURNSTILE_POLICY_UNAVAILABLE" });
			expect(cookies).toEqual([]);
		},
	);
});
