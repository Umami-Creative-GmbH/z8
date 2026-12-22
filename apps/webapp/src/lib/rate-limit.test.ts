import { createHash } from "node:crypto";
import { ReplyError } from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedLog } from "@/test/log-redaction";

const fixture = vi.hoisted(() => ({
	scripts: new Map<string, string>(),
	counts: new Map<string, number>(),
	ready: true,
	error: vi.fn(),
	warn: vi.fn(),
	info: vi.fn(),
	eval: vi.fn(),
	evalsha: vi.fn(),
}));
vi.mock("@/env", () => ({
	env: {
		NODE_ENV: "production",
		RATE_LIMIT_DISABLED: "false",
		RATE_LIMIT_AUTH: "2/60",
	},
}));
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ error: fixture.error, warn: fixture.warn, info: fixture.info }),
}));
vi.mock("@/lib/redis", () => ({
	ensureRedisReady: async () => fixture.ready,
	redis: {
		on: vi.fn(),
		script: async (_operation: string, script: string) => {
			const sha = createHash("sha1").update(script).digest("hex");
			fixture.scripts.set(sha, script);
			return sha;
		},
		eval: (...args: unknown[]) => fixture.eval(...args),
		evalsha: (...args: unknown[]) => fixture.evalsha(...args),
		get: async () => null,
		set: async () => "OK",
	},
}));
afterEach(() => vi.useRealTimers());

describe("rate-limit compatibility with Redis/Valkey", () => {
	it("enforces auth limits with upstream scripts instead of falling back to allow on an unsupported flag", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-10-09T12:00:30Z"));
		fixture.eval.mockImplementation(
			async (script: string, numKeys: number, ...values: string[]) => {
				if (script.startsWith("#!lua flags=allow-key-locking"))
					throw new Error(
						"ERR Unexpected flag in script shebang: allow-key-locking",
					);
				const sha = createHash("sha1").update(script).digest("hex");
				fixture.scripts.set(sha, script);
				const currentKey = values[0];
				const limit = Number(values[numKeys]);
				const count = fixture.counts.get(currentKey) ?? 0;
				if (count >= limit) return [-1, limit];
				fixture.counts.set(currentKey, count + 1);
				return [limit - count - 1, limit];
			},
		);
		fixture.evalsha.mockImplementation(
			async (sha: string, numKeys: number, ...values: string[]) => {
				const script = fixture.scripts.get(sha);
				if (!script)
					throw new Error("NOSCRIPT No matching script. Please use EVAL.");
				return fixture.eval(script, numKeys, ...values);
			},
		);
		const { checkRateLimit, createRateLimitResponse } = await import(
			"./rate-limit"
		);
		expect(await checkRateLimit("fixture-employee", "auth")).toMatchObject({
			allowed: true,
			remaining: 1,
		});
		expect(await checkRateLimit("fixture-employee", "auth")).toMatchObject({
			allowed: true,
			remaining: 0,
		});
		const denied = await checkRateLimit("fixture-employee", "auth");
		expect(denied).toMatchObject({
			allowed: false,
			remaining: 0,
			retryAfter: 30,
		});
		expect(createRateLimitResponse(denied).status).toBe(429);
		expect(fixture.error).not.toHaveBeenCalled();
	});

	it("gives equipment photos the vehicle photo allowance in a bucket of their own", async () => {
		fixture.eval.mockImplementation(
			async (script: string, numKeys: number, ...values: string[]) => {
				const sha = createHash("sha1").update(script).digest("hex");
				fixture.scripts.set(sha, script);
				const currentKey = values[0];
				const limit = Number(values[numKeys]);
				const count = fixture.counts.get(currentKey) ?? 0;
				if (count >= limit) return [-1, limit];
				fixture.counts.set(currentKey, count + 1);
				return [limit - count - 1, limit];
			},
		);
		fixture.evalsha.mockImplementation(
			async (sha: string, numKeys: number, ...values: string[]) => {
				const script = fixture.scripts.get(sha);
				if (!script)
					throw new Error("NOSCRIPT No matching script. Please use EVAL.");
				return fixture.eval(script, numKeys, ...values);
			},
		);
		const { checkRateLimit } = await import("./rate-limit");
		const key = JSON.stringify(["fixture-org", "fixture-user"]);
		for (let i = 0; i < 60; i++)
			expect(await checkRateLimit(key, "equipmentPhotoUpload")).toMatchObject({
				allowed: true,
			});
		expect(await checkRateLimit(key, "equipmentPhotoUpload")).toMatchObject({
			allowed: false,
		});
		expect(await checkRateLimit(key, "vehiclePhotoUpload")).toMatchObject({
			allowed: true,
			remaining: 59,
		});
	});
});

describe("rate-limit log privacy (#2349)", () => {
	const CLIENT_IP = "203.0.113.42";

	beforeEach(() => {
		vi.clearAllMocks();
		fixture.ready = true;
	});

	it("logs an unavailable Redis without the identifier", async () => {
		fixture.ready = false;
		const { checkRateLimit } = await import("./rate-limit");

		expect(await checkRateLimit(CLIENT_IP, "auth")).toMatchObject({ allowed: true });

		expect(fixture.warn).toHaveBeenCalledExactlyOnceWith(
			{ endpoint: "auth" },
			"Rate limiting unavailable - Redis not connected",
		);
	});

	it("logs an exceeded limit without the identifier", async () => {
		fixture.evalsha.mockResolvedValue([-1, 2]);
		// Not CLIENT_IP: the limiter remembers a blocked identifier in memory.
		const { checkRateLimit } = await import("./rate-limit");

		expect(await checkRateLimit("198.51.100.7", "auth")).toMatchObject({ allowed: false });

		expect(fixture.info).toHaveBeenCalledExactlyOnceWith(
			{ endpoint: "auth", retryAfter: expect.any(Number) },
			"Rate limit exceeded",
		);
	});

	it("logs a failed Redis script without the client IP in its arguments", async () => {
		// As ioredis rejects: the error carries the command and all of its arguments.
		fixture.evalsha.mockImplementation(async (...args: unknown[]) => {
			throw Object.assign(new ReplyError("ERR script failed"), {
				command: { name: "evalsha", args: args.map(String) },
			});
		});
		const { checkRateLimit } = await import("./rate-limit");

		expect(await checkRateLimit(CLIENT_IP, "auth")).toMatchObject({ allowed: true });

		expect(fixture.error).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			"Rate limit check failed",
		);
		const [logged] = fixture.error.mock.calls[0];
		// The IP is in the error itself, so its absence below is the serializer's doing.
		expect(JSON.stringify(logged.error.command.args)).toContain(CLIENT_IP);
		const line = await serializedLog(logged);
		expect(line).toContain("ERR script failed");
		expect(line).toContain('"command":{"name":"evalsha"}');
		expect(line).toContain('"endpoint":"auth"');
		expect(line).not.toContain(CLIENT_IP);
	});
});
