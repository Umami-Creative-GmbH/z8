import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bunExecutable } from "@/test/installed-cli";
import { checkWorkerRedis, workerHealthcheckOptions } from "./worker-healthcheck";

const webappDir = path.resolve(__dirname, "../..");
// Nothing listens on port 1, so a connection is refused at once.
const closedRedis = { REDIS_HOST: "127.0.0.1", REDIS_PORT: "1" };

function fakeClient(ping: () => Promise<unknown>) {
	return { ping: vi.fn(ping), disconnect: vi.fn(), on: vi.fn() };
}

describe("workerHealthcheckOptions", () => {
	it("connects with the canonical REDIS_* settings, including the optional username", () => {
		expect(
			workerHealthcheckOptions({
				REDIS_HOST: "valkey.internal",
				REDIS_PORT: "6380",
				REDIS_USERNAME: "worker",
				REDIS_PASSWORD: "secret",
				REDIS_TLS: "true",
				REDIS_CA_CERT: "ca",
			}),
		).toMatchObject({
			host: "valkey.internal",
			port: 6380,
			username: "worker",
			password: "secret",
			tls: { ca: "ca" },
		});
	});

	it("ignores the retired VALKEY_* names", () => {
		const options = workerHealthcheckOptions({
			VALKEY_HOST: "valkey.internal",
			VALKEY_PORT: "6380",
			VALKEY_PASSWORD: "secret",
		} as NodeJS.ProcessEnv);

		expect(options).toMatchObject({ host: "localhost", port: 6379 });
		expect(options.password).toBeUndefined();
	});

	it("connects at once, never retries, and bounds connecting and the ping below 5 seconds", () => {
		const options = workerHealthcheckOptions({});

		expect(options.lazyConnect).toBe(false);
		expect(options.maxRetriesPerRequest).toBe(0);
		expect(options.retryStrategy?.(1)).toBeNull();
		expect(options.connectTimeout).toBeGreaterThan(0);
		expect(options.connectTimeout).toBeLessThan(5_000);
		expect(options.commandTimeout).toBeGreaterThan(0);
		expect(options.commandTimeout).toBeLessThan(5_000);
	});
});

describe("checkWorkerRedis", () => {
	it("is healthy when Redis answers the ping, and disconnects", async () => {
		const client = fakeClient(async () => "PONG");
		const connect = vi.fn(() => client);

		await expect(checkWorkerRedis({ REDIS_USERNAME: "worker" }, connect)).resolves.toBe(true);

		expect(connect).toHaveBeenCalledWith(expect.objectContaining({ username: "worker" }));
		expect(client.disconnect).toHaveBeenCalledTimes(1);
	});

	it("is unhealthy when the ping fails, and still disconnects", async () => {
		const client = fakeClient(async () => {
			throw new Error("Connection is closed.");
		});

		await expect(checkWorkerRedis({}, () => client)).resolves.toBe(false);

		expect(client.disconnect).toHaveBeenCalledTimes(1);
	});

	it("reports an unreachable Redis as unhealthy within the probe's 5 second timeout", async () => {
		const started = performance.now();

		await expect(checkWorkerRedis(closedRedis)).resolves.toBe(false);

		expect(performance.now() - started).toBeLessThan(5_000);
	});
});

describe("worker healthcheck script", () => {
	it("exits non-zero when Redis is unreachable", () => {
		const result = spawnSync(bunExecutable(), ["--no-env-file", "scripts/worker-healthcheck.ts"], {
			cwd: webappDir,
			encoding: "utf8",
			env: { ...process.env, ...closedRedis },
			timeout: 10_000,
		});

		expect(result.error).toBeUndefined();
		expect(result.status).toBe(1);
	});
});
