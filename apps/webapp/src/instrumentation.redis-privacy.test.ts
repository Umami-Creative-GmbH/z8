import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
	closeServers,
	listen,
	runInstrumentedChild,
	startCollector,
} from "@/test/instrumented-child";

const CLIENT_IP = "203.0.113.42";
const SESSION_KEY = "session-key-credential";
const SESSION_VALUE = "session-value-credential";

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
		createServer((socket) => {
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

/**
 * Run one rate-limit check and one SET in the instrumented server runtime and return its output.
 * Without a collector URL, the server prints failed spans to the console instead of exporting.
 */
async function runInstrumentedRequest(collectorUrl = ""): Promise<string> {
	const redisPort = await startRedisWithoutCachedScripts();
	const { exitCode, output } = await runInstrumentedChild("redis-span-privacy-child.ts", {
		collectorUrl,
		env: {
			TEST_CLIENT_IP: CLIENT_IP,
			TEST_SESSION_KEY: SESSION_KEY,
			TEST_SESSION_VALUE: SESSION_VALUE,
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
	afterEach(closeServers);

	it("prints a NOSCRIPT span to the console without the rate-limited client IP", async () => {
		const output = await runInstrumentedRequest();

		expect(output).toContain("name: 'evalsha'");
		expect(output).toContain("NOSCRIPT No matching script");
		expectNoRedisArguments(output);
	}, 60_000);

	it("exports Redis spans over OTLP with command names only", async () => {
		const collector = await startCollector();
		await runInstrumentedRequest(collector.url);

		const redisSpans = collector.spansOf("ioredis");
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
		expectNoRedisArguments(collector.text());
	}, 60_000);
});
