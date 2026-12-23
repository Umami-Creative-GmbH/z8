import { Writable } from "node:stream";
import { inspect } from "node:util";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { DrizzleQueryError } from "drizzle-orm/errors";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notNullFailure } from "@/test/log-redaction";
import { betterAuthLogger } from "./better-auth-logger";
import { installConsoleQueryPrivacy } from "./console-query-privacy";
import { logger } from "./logger";

const CLIENT_IP = "203.0.113.42";
const USER_AGENT = "client-user-agent-canary";

/** Better Auth over a database that refuses every session, with the query that did it. */
function authWithFailingSessions(query: string) {
	return betterAuth({
		baseURL: "http://localhost:3000",
		secret: "test-secret-value-with-at-least-32-characters",
		emailAndPassword: { enabled: true },
		logger: betterAuthLogger,
		database: (options) => {
			const tables = { user: [], session: [], account: [], verification: [] };
			const adapter = memoryAdapter(tables)(options);
			const create = async (data: Parameters<typeof adapter.create>[0]) => {
				if (data.model !== "session") return adapter.create(data);
				throw new DrizzleQueryError(
					query,
					[CLIENT_IP, USER_AGENT],
					notNullFailure([CLIENT_IP, USER_AGENT]),
				);
			};
			const failing = { ...adapter, create: create as typeof adapter.create };
			// Sign-up runs in a transaction, which would otherwise use the working adapter.
			return { ...failing, transaction: (run) => run(failing) };
		},
	});
}

describe("Better Auth's log (#2355)", () => {
	const internals = logger as unknown as Record<symbol, unknown>;
	let stream: unknown;
	let lines: string[];

	beforeEach(() => {
		lines = [];
		stream = internals[pino.symbols.streamSym];
		internals[pino.symbols.streamSym] = new Writable({
			write(chunk, _encoding, done) {
				lines.push(String(chunk));
				done();
			},
		});
	});
	afterEach(() => {
		internals[pino.symbols.streamSym] = stream;
		vi.unstubAllGlobals();
	});

	it.each([
		["the error", 'insert into "session" ("ip_address", "user_agent") values ($1, $2)'],
		// Better Auth logs only the message, as text, when it mentions a table or column.
		["its message", 'insert into "session" ("ip_address", "table") values ($1, $2)'],
	])("logs a failed session insert without the client when it logs %s", async (_what, query) => {
		const printed: string[] = [];
		const print = (...data: unknown[]) => printed.push(inspect(data, { depth: null }));
		vi.stubGlobal("console", { ...console, error: print, warn: print, log: print });
		// As the server does on start: the router also prints the raw error, past the log option.
		installConsoleQueryPrivacy();

		const response = await authWithFailingSessions(query).handler(
			new Request("http://localhost:3000/api/auth/sign-up/email", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: "http://localhost:3000",
					"user-agent": USER_AGENT,
					"x-forwarded-for": CLIENT_IP,
				},
				body: JSON.stringify({ name: "A", email: "a@example.com", password: "long-password-1" }),
			}),
		);

		expect(response.ok).toBe(false);
		expect(printed.join("")).toContain("# SERVER_ERROR");
		expect(printed.join("")).not.toContain("[Better Auth]");
		const output = lines.join("") + printed.join("");
		expect(output).toContain('"component":"BetterAuth"');
		expect(output).toContain("Failed query: insert into");
		expect(output).not.toContain(CLIENT_IP);
		expect(output).not.toContain(USER_AGENT);
	});

	it("keeps the error's SQLSTATE and the other arguments", () => {
		betterAuthLogger.log("warn", "Hook failed", notNullFailure([CLIENT_IP]), {
			provider: "github",
		});

		expect(JSON.parse(lines[0] ?? "")).toMatchObject({
			msg: "Hook failed",
			error: { code: "23502", table: "session" },
			details: [{ provider: "github" }],
		});
	});
});
