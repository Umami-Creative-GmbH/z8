// PROTOTYPE (#2308 / V1 + V5) — Boot apps/webapp standalone server.js under Bun 1.5.0
// (and optionally Node for side-by-side comparison) with:
//   - Local mock OTLP collector (captures /v1/traces + /v1/logs)
//   - Local mock S3 endpoint (satisfies initializeStorage + /api/health storage check)
//   - Real Postgres + Valkey passed via env (POSTGRES_PORT, REDIS_PORT)
//   - Preloaded unhandledRejection probe (checks oven-sh/bun#39847)
//   - Route exercises: /api/health, /en, /en/sign-in, RSC + partial prefetch requests, /en/setup (privacy check)
//   - Graceful shutdown verification
//
// Usage:
//   POSTGRES_PORT=55432 REDIS_PORT=56379 bun scripts/prototype-bun-2308/verify-nextjs-standalone.mjs [--runtime=bun|node]

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");
const standaloneRoot = path.join(webappDir, ".next/standalone");
const standaloneAppDir = path.join(standaloneRoot, "apps/webapp");
const serverJs = path.join(standaloneAppDir, "server.js");
const probePreload = path.join(rootDir, "scripts/prototype-bun-2308/unhandled-rejection-probe.mjs");

const runtimeArg = process.argv.find((a) => a.startsWith("--runtime="))?.split("=")[1] ?? "bun";

if (!existsSync(serverJs)) {
	console.error(`Standalone server.js not found at ${serverJs}. Run next build first.`);
	process.exit(1);
}

// Copy static + public assets into standalone if missing (mirrors Dockerfile.webapp)
const standaloneStatic = path.join(standaloneAppDir, ".next/static");
if (!existsSync(standaloneStatic) && existsSync(path.join(webappDir, ".next/static"))) {
	cpSync(path.join(webappDir, ".next/static"), standaloneStatic, { recursive: true });
}
const standalonePublic = path.join(standaloneAppDir, "public");
if (!existsSync(standalonePublic) && existsSync(path.join(webappDir, "public"))) {
	cpSync(path.join(webappDir, "public"), standalonePublic, { recursive: true });
}
// Mirror Dockerfile.webapp's standalone-runtime-files.mjs trace (pino-opentelemetry-transport + runtimePackages)
const standalonePinoTransport = path.join(
	standaloneAppDir,
	"node_modules/pino-opentelemetry-transport",
);
if (!existsSync(standalonePinoTransport)) {
	const files = execFileSync("bun", ["docker/scripts/standalone-runtime-files.mjs"], {
		cwd: rootDir,
		encoding: "utf8",
	})
		.trim()
		.split(/\r?\n/)
		.filter(Boolean);
	for (const rel of files) {
		const src = path.join(rootDir, rel);
		const dst = path.join(standaloneRoot, rel);
		if (!existsSync(src)) continue;
		mkdirSync(path.dirname(dst), { recursive: true });
		const st = lstatSync(src);
		if (st.isSymbolicLink() || st.isDirectory()) {
			cpSync(src, dst, { recursive: true, force: true, dereference: true });
		} else {
			cpSync(src, dst, { force: true });
		}
	}
	console.log(`Synced ${files.length} standalone-runtime-files entries into .next/standalone`);
}

// 1. Local OTLP HTTP collector
const otlpTraces = [];
const otlpLogs = [];
const otlpOther = [];
const otlpServer = http.createServer((req, res) => {
	const chunks = [];
	req.on("data", (c) => chunks.push(c));
	req.on("end", () => {
		const buf = Buffer.concat(chunks);
		const entry = {
			method: req.method,
			url: req.url,
			contentType: req.headers["content-type"],
			bytes: buf.length,
			bodyText: buf.toString("utf8"),
		};
		if (req.url?.includes("/traces")) otlpTraces.push(entry);
		else if (req.url?.includes("/logs")) otlpLogs.push(entry);
		else otlpOther.push(entry);
		res.writeHead(200, { "content-type": "application/json" });
		res.end("{}");
	});
});
await new Promise((r) => otlpServer.listen(0, "127.0.0.1", r));
const otlpPort = otlpServer.address().port;

// 2. Local mock S3 server (satisfies HeadBucket / CreateBucket for startup + /api/health)
const s3Server = http.createServer((req, res) => {
	if (req.method === "HEAD" || req.method === "PUT" || req.method === "GET") {
		res.writeHead(200, { "x-amz-request-id": "proto-s3" });
		res.end("");
		return;
	}
	res.writeHead(200);
	res.end("");
});
await new Promise((r) => s3Server.listen(0, "127.0.0.1", r));
const s3Port = s3Server.address().port;

// Pick free port for Next standalone server
const portProbe = http.createServer();
await new Promise((r) => portProbe.listen(0, "127.0.0.1", r));
const appPort = portProbe.address().port;
await new Promise((r) => portProbe.close(r));

const postgresHost = process.env.POSTGRES_HOST || "127.0.0.1";
const postgresPort = process.env.POSTGRES_PORT || "55432";
const postgresDb = process.env.POSTGRES_DB || "z8_proto";
const postgresUser = process.env.POSTGRES_USER || "postgres";
const postgresPassword = process.env.POSTGRES_PASSWORD || "postgres";
const redisHost = process.env.REDIS_HOST || "127.0.0.1";
const redisPort = process.env.REDIS_PORT || "56379";

const env = {
	...process.env,
	NODE_ENV: "production",
	TZ: "UTC",
	PGOPTIONS: "-c timezone=UTC",
	PORT: String(appPort),
	HOSTNAME: "127.0.0.1",
	SKIP_ENV_VALIDATION: "1",
	APP_URL: `http://127.0.0.1:${appPort}`,
	NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${appPort}`,
	BETTER_AUTH_URL: `http://127.0.0.1:${appPort}`,
	BETTER_AUTH_SECRET: "prototype-secret-at-least-32-characters-long-2308",
	SCIM_CREDENTIAL_HASH_SECRET: "prototype-scim-secret-at-least-32-chars-2308",
	POSTGRES_HOST: postgresHost,
	POSTGRES_PORT: postgresPort,
	POSTGRES_DB: postgresDb,
	POSTGRES_USER: postgresUser,
	POSTGRES_PASSWORD: postgresPassword,
	REDIS_HOST: redisHost,
	REDIS_PORT: redisPort,
	S3_PUBLIC_BUCKET: "z8-proto-public",
	S3_PUBLIC_ACCESS_KEY_ID: "proto-key",
	S3_PUBLIC_SECRET_ACCESS_KEY: "proto-secret",
	S3_PUBLIC_ENDPOINT: `http://127.0.0.1:${s3Port}`,
	S3_PUBLIC_URL: `http://127.0.0.1:${s3Port}/z8-proto-public`,
	S3_PUBLIC_REGION: "us-east-1",
	S3_PUBLIC_FORCE_PATH_STYLE: "true",
	// Note: OTLPTraceExporter uses OTEL_EXPORTER_OTLP_ENDPOINT directly as `url` in instrumentation.node.ts,
	// while pino-opentelemetry-transport reads OTEL_EXPORTER_OTLP_LOGS_ENDPOINT or appends /v1/logs.
	OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${otlpPort}/v1/traces`,
	OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${otlpPort}/v1/logs`,
	OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
	OTEL_BSP_SCHEDULE_DELAY: "200",
	LOG_LEVEL: "info",
};

const cmd = runtimeArg === "node" ? "node" : "bun";
const args =
	runtimeArg === "node"
		? ["--import", `file:///${probePreload.replace(/\\/g, "/")}`, "server.js"]
		: ["--preload", probePreload, "server.js"];

console.log(`Booting standalone server via: ${cmd} ${args.join(" ")} on port ${appPort}`);
const child = spawn(cmd, args, {
	cwd: standaloneAppDir,
	env,
	stdio: ["ignore", "pipe", "pipe"],
});

const stdoutLines = [];
const stderrLines = [];
const unhandledEvents = [];

child.stdout.on("data", (chunk) => {
	for (const line of chunk.toString("utf8").split(/\r?\n/).filter(Boolean)) {
		stdoutLines.push(line);
	}
});
child.stderr.on("data", (chunk) => {
	for (const line of chunk.toString("utf8").split(/\r?\n/).filter(Boolean)) {
		stderrLines.push(line);
		if (line.includes("[Z8_PROTO_UNHANDLED_REJECTION]")) {
			unhandledEvents.push(line);
		}
	}
});

async function waitForReady(timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(
				`Server exited early with code ${child.exitCode}\nSTDOUT:\n${stdoutLines.join("\n")}\nSTDERR:\n${stderrLines.join("\n")}`,
			);
		}
		try {
			const res = await fetch(`http://127.0.0.1:${appPort}/api/health`);
			if (res.status === 200 || res.status === 503) {
				return res;
			}
		} catch {
			// not listening yet
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error(
		`Timed out waiting for server\nSTDOUT:\n${stdoutLines.slice(-20).join("\n")}\nSTDERR:\n${stderrLines.slice(-20).join("\n")}`,
	);
}

try {
	const healthRes = await waitForReady();
	const healthBody = await healthRes.text();
	console.log(`[health] status=${healthRes.status} body=${healthBody.slice(0, 300)}`);

	// Exercise SSR streaming, cacheComponents, partialPrefetching, and privacy route
	const routes = [
		{ name: "GET /en (HTML SSR)", url: "/en", headers: { accept: "text/html" } },
		{ name: "GET /en/sign-in (HTML SSR / PPR)", url: "/en/sign-in", headers: { accept: "text/html" } },
		{ name: "GET /de/sign-in (localized SSR / PPR)", url: "/de/sign-in", headers: { accept: "text/html" } },
		{ name: "GET /en/licenses (HTML SSR / PPR)", url: "/en/licenses", headers: { accept: "text/html" } },
		{ name: "GET /en/forgot-password (HTML SSR / PPR)", url: "/en/forgot-password", headers: { accept: "text/html" } },
		{
			name: "GET /en/sign-in (RSC full)",
			url: "/en/sign-in",
			headers: { rsc: "1", accept: "text/x-component" },
		},
		{
			name: "GET /en/sign-in (RSC partial prefetch _tree)",
			url: "/en/sign-in",
			headers: {
				rsc: "1",
				"next-router-prefetch": "1",
				"next-router-segment-prefetch": "/_tree",
			},
		},
		{
			name: "GET /en/sign-in (RSC partial prefetch __PAGE__)",
			url: "/en/sign-in",
			headers: {
				rsc: "1",
				"next-router-prefetch": "1",
				"next-router-segment-prefetch": "/__PAGE__",
			},
		},
		{
			name: "GET /en/licenses (RSC partial prefetch _tree)",
			url: "/en/licenses",
			headers: {
				rsc: "1",
				"next-router-prefetch": "1",
				"next-router-segment-prefetch": "/_tree",
			},
		},
		{ name: "GET /en/setup (privacy span drop test)", url: "/en/setup", headers: { accept: "text/html" } },
		{ name: "GET /api/health (2nd call)", url: "/api/health", headers: {} },
	];

	for (const route of routes) {
		const start = performance.now();
		const res = await fetch(`http://127.0.0.1:${appPort}${route.url}`, {
			headers: route.headers,
			redirect: route.headers.rsc ? "follow" : "manual",
		});
		const text = await res.text();
		const ms = Math.round(performance.now() - start);
		console.log(
			`[route] ${route.name} -> status=${res.status} bytes=${text.length} (${ms}ms) location=${res.headers.get("location") ?? "-"}`,
		);
	}

	// Give BatchSpanProcessor + Pino OTLP worker time to flush
	await new Promise((r) => setTimeout(r, 2000));

	// Trigger shutdown
	console.log("Sending SIGTERM...");
	const exitPromise = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
	child.kill("SIGTERM");
	const exitResult = await Promise.race([
		exitPromise,
		new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 8000)),
	]);
	if (exitResult.timeout) {
		child.kill("SIGKILL");
	}

	// Inspect OTLP payloads (parse OTLP JSON scopes & spans)
	const traceStrings = otlpTraces.map((t) => t.bodyText).join("\n");
	const logStrings = otlpLogs.map((l) => l.bodyText).join("\n");
	const scopes = new Map();
	const spanNames = new Set();
	for (const batch of otlpTraces) {
		try {
			const parsed = JSON.parse(batch.bodyText);
			for (const rs of parsed.resourceSpans ?? []) {
				for (const ss of rs.scopeSpans ?? []) {
					const sName = ss.scope?.name ?? "unknown";
					scopes.set(sName, (scopes.get(sName) ?? 0) + (ss.spans?.length ?? 0));
					for (const sp of ss.spans ?? []) {
						spanNames.add(`${sName}::${sp.name}`);
					}
				}
			}
		} catch {
			// non-JSON
		}
	}
	const hasSetupLeakInTraces = traceStrings.includes("/en/setup") || traceStrings.includes("/api/setup");
	const hasPgSpan = [...scopes.keys()].some((s) => s.includes("pg"));
	const hasHttpSpan = [...scopes.keys()].some((s) => s.includes("http") || s.includes("next"));
	const hasTraceIdInLogs = logStrings.includes("trace_id") || logStrings.includes("traceId");

	console.log("\n=== PROTOTYPE STANDALONE SUMMARY ===");
	console.log(
		JSON.stringify(
			{
				runtime: runtimeArg,
				exitResult,
				unhandledRejectionCount: unhandledEvents.length,
				unhandledSamples: unhandledEvents.slice(0, 5),
				otlpTraceBatches: otlpTraces.length,
				otlpTraceTotalBytes: otlpTraces.reduce((s, x) => s + x.bytes, 0),
				otlpScopes: Object.fromEntries(scopes),
				otlpSampleSpans: [...spanNames].slice(0, 20),
				otlpLogBatches: otlpLogs.length,
				otlpLogTotalBytes: otlpLogs.reduce((s, x) => s + x.bytes, 0),
				hasHttpSpan,
				hasPgSpan,
				hasSetupLeakInTraces,
				hasTraceIdInLogs,
				stdoutTail: stdoutLines.slice(-8),
				stderrTail: stderrLines.slice(-10),
			},
			null,
			2,
		),
	);
} finally {
	if (child.exitCode === null) child.kill("SIGKILL");
	otlpServer.close();
	s3Server.close();
}
