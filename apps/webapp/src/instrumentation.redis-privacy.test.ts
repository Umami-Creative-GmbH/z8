import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Server } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installedCli, nodeExecutable } from "@/test/installed-cli";

const CLIENT_IP = "203.0.113.42";
const SESSION_KEY = "session-key-credential";
const SESSION_VALUE = "session-value-credential";

type OtlpSpan = {
	name: string;
	attributes: { key: string; value: { stringValue?: string } }[];
	events?: unknown[];
};
type OtlpBody = {
	resourceSpans: { scopeSpans: { scope: { name: string }; spans: OtlpSpan[] }[] }[];
};

const servers: Server[] = [];

async function listen(server: Server): Promise<number> {
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return (server.address() as AddressInfo).port;
}

/** A Redis server that has no script cached: EVALSHA misses, and the EVAL fallback succeeds. */
function startRedisWithoutCachedScripts(): Promise<number> {
	const replies: Record<string, string> = {
		EVALSHA: "-NOSCRIPT No matching script. Please use EVAL.\r\n",
		EVAL: "*2\r\n:9\r\n:10\r\n",
		INFO: "$9\r\nloading:0\r\n",
		PING: "+PONG\r\n",
		HELLO: "%1\r\n+proto\r\n:3\r\n",
	};
	return listen(
		createTcpServer((socket) => {
			let buffer = "";
			socket.on("error", () => {});
			socket.on("data", (chunk) => {
				// latin1 keeps one character per byte, as RESP lengths count bytes.
				buffer += chunk.toString("latin1");
				for (let command = takeCommand(); command; command = takeCommand()) {
					socket.write(replies[command.toUpperCase()] ?? "+OK\r\n");
				}
			});

			/** Remove one complete RESP array from the buffer and return its command name. */
			function takeCommand(): string | undefined {
				const header = /^\*(\d+)\r\n/.exec(buffer);
				if (!header) return undefined;
				let offset = header[0].length;
				let name: string | undefined;
				for (let index = 0; index < Number(header[1]); index++) {
					const length = /^\$(\d+)\r\n/.exec(buffer.slice(offset, offset + 16));
					if (!length) return undefined;
					const start = offset + length[0].length;
					offset = start + Number(length[1]) + 2;
					if (buffer.length < offset) return undefined;
					name ??= buffer.slice(start, offset - 2);
				}
				buffer = buffer.slice(offset);
				return name;
			}
		}),
	);
}

/** Receives spans, and the application log that the pino transport posts below the same URL. */
async function startCollector() {
	const received: { url?: string; body: string }[] = [];
	const port = await listen(
		createHttpServer((request, response) => {
			let body = "";
			request.setEncoding("utf8");
			request.on("data", (chunk) => {
				body += chunk;
			});
			request.on("end", () => {
				received.push({ url: request.url, body });
				response.setHeader("content-type", "application/json").end("{}");
			});
		}),
	);
	return { url: `http://127.0.0.1:${port}/v1/traces`, received };
}

/**
 * Run one rate-limit check and one SET in the instrumented server runtime and return its output.
 * Without a collector URL, the server prints failed spans to the console instead of exporting.
 */
async function runInstrumentedRequest(collectorUrl = ""): Promise<string> {
	const redisPort = await startRedisWithoutCachedScripts();
	const child = spawn(
		nodeExecutable(),
		[installedCli("tsx"), path.join(__dirname, "test/redis-span-privacy-child.ts")],
		{
			cwd: path.resolve(__dirname, ".."),
			env: {
				...process.env,
				TEST_CLIENT_IP: CLIENT_IP,
				TEST_SESSION_KEY: SESSION_KEY,
				TEST_SESSION_VALUE: SESSION_VALUE,
				NODE_ENV: "production",
				NEXT_RUNTIME: "nodejs",
				NEXT_PHASE: "",
				npm_lifecycle_event: "start",
				SKIP_ENV_VALIDATION: "1",
				Z8_PERFORMANCE_OBSERVER: "",
				OTEL_EXPORTER_OTLP_ENDPOINT: collectorUrl,
				// Traces only: the SDK also sends metrics and logs, to localhost without an endpoint.
				OTEL_METRICS_EXPORTER: "none",
				OTEL_LOGS_EXPORTER: "none",
				RATE_LIMIT_DISABLED: "false",
				RATE_LIMIT_AUTH: "10/60",
				REDIS_HOST: "127.0.0.1",
				REDIS_PORT: String(redisPort),
				REDIS_USERNAME: "",
				REDIS_PASSWORD: "",
				REDIS_TLS: "false",
				REDIS_COMMAND_TIMEOUT_MS: "10000",
				REDIS_MAX_RETRIES_PER_REQUEST: "1",
			},
		},
	);
	let output = "";
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding("utf8");
		stream.on("data", (chunk) => {
			output += chunk;
		});
	}
	const exitCode = await new Promise((done, fail) => {
		child.on("error", fail);
		child.on("close", done);
	});
	expect(exitCode, output).toBe(0);
	// The limiter fails open with 100, so 9 proves the EVAL fallback answered after NOSCRIPT.
	expect(output).toContain("RATE_LIMIT_REMAINING=9");
	return output;
}

function expectNoRedisArguments(received: string) {
	for (const secret of [CLIENT_IP, SESSION_KEY, SESSION_VALUE, "ratelimit:"]) {
		expect(received).not.toContain(secret);
	}
}

describe("Redis span privacy (#2347)", () => {
	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
	});

	it("prints a NOSCRIPT span to the console without the rate-limited client IP", async () => {
		const output = await runInstrumentedRequest();

		expect(output).toContain("name: 'evalsha'");
		expect(output).toContain("NOSCRIPT No matching script");
		expectNoRedisArguments(output);
	}, 60_000);

	it("exports Redis spans over OTLP with command names only", async () => {
		const collector = await startCollector();
		await runInstrumentedRequest(collector.url);

		const redisSpans = collector.received
			.filter(({ url }) => url === "/v1/traces")
			.flatMap(({ body }) => (JSON.parse(body) as OtlpBody).resourceSpans)
			.flatMap((resource) => resource.scopeSpans)
			.filter(({ scope }) => scope.name === "@opentelemetry/instrumentation-ioredis")
			.flatMap(({ spans }) => spans);
		const statements = redisSpans.map((span) => [
			span.name,
			span.attributes.find(({ key }) => key === "db.query.text" || key === "db.statement")?.value
				.stringValue,
		]);
		expect(statements).toEqual(
			expect.arrayContaining([
				["evalsha", "evalsha"],
				["eval", "eval"],
				["set", "set"],
			]),
		);
		expect(JSON.stringify(redisSpans.find(({ name }) => name === "evalsha")?.events)).toContain(
			"NOSCRIPT",
		);
		expectNoRedisArguments(collector.received.map(({ body }) => body).join("\n"));
	}, 60_000);
});
