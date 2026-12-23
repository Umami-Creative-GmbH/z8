/**
 * Runs the real server instrumentation in a child process and captures what leaves it: the console
 * output and the requests to an OTLP collector. The child runs on Bun, as the production web server
 * does. It is a separate process because OpenTelemetry patches modules through the runtime's module
 * loader, which Vitest's module runner bypasses.
 */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Server as TcpServer } from "node:net";
import path from "node:path";
import { bunExecutable } from "@/test/installed-cli";

type OtlpSpan = {
	name: string;
	attributes: { key: string; value: { stringValue?: string; intValue?: number | string } }[];
	events?: unknown[];
};
type OtlpBody = {
	resourceSpans: { scopeSpans: { scope: { name: string }; spans: OtlpSpan[] }[] }[];
};

const servers: (Server | TcpServer)[] = [];

/** Listen on a free local port until `closeServers`. */
export async function listen(server: Server | TcpServer): Promise<number> {
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return (server.address() as AddressInfo).port;
}

export async function closeServers(): Promise<void> {
	await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
}

/** Receives spans, and the application log that the pino transport posts below the same URL. */
export async function startCollector() {
	const received: { url?: string; body: string }[] = [];
	const port = await listen(
		createServer((request, response) => {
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
	return {
		url: `http://127.0.0.1:${port}/v1/traces`,
		/** Everything received, as text. */
		text: () => received.map(({ body }) => body).join("\n"),
		spansOf: (instrumentation: string) =>
			received
				.filter(({ url }) => url === "/v1/traces")
				.flatMap(({ body }) => (JSON.parse(body) as OtlpBody).resourceSpans)
				.flatMap((resource) => resource.scopeSpans)
				.filter(({ scope }) => scope.name === `@opentelemetry/instrumentation-${instrumentation}`)
				.flatMap(({ spans }) => spans),
	};
}

/**
 * Run a script of this directory as an instrumented production server and return its exit code and
 * output. Without a collector URL, the server prints failed spans to the console instead of
 * exporting. `onOutput` gets the output so far each time the script prints.
 */
export async function runInstrumentedChild(
	script: string,
	{
		collectorUrl = "",
		env = {},
		onOutput,
	}: {
		collectorUrl?: string;
		env?: Record<string, string>;
		onOutput?: (output: string) => void;
	} = {},
): Promise<{ exitCode: unknown; output: string }> {
	const child = spawn(bunExecutable(), ["--no-env-file", path.join(__dirname, script)], {
		cwd: path.resolve(__dirname, "../.."),
		env: {
			...process.env,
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
			...env,
		},
	});
	let output = "";
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding("utf8");
		stream.on("data", (chunk) => {
			output += chunk;
			onOutput?.(output);
		});
	}
	const exitCode = await new Promise((done, fail) => {
		child.on("error", fail);
		child.on("close", done);
	});
	return { exitCode, output };
}
