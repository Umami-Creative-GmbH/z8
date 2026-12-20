// PROTOTYPE (#2308 / V7 + V10) — Live verification against disposable Postgres + Valkey:
//   1. AOT-compiled `migration` binary with DRIZZLE_MIGRATIONS_FOLDER (and without it, to confirm /$bunfs/ ENOENT)
//   2. AOT-compiled `db-seed` binary against migrated Postgres
//   3. Interpreted `bun --preload ./src/worker-preload.bun-prototype.mjs src/worker.ts` startup, cron scheduler registration, & shutdown
//   4. AOT-compiled `worker` binary (with build-time server-only plugin) startup to empirically observe bullmq@6.7.8 Lua & sharp behavior
//
// Usage:
//   POSTGRES_PORT=55432 REDIS_PORT=56379 bun scripts/prototype-bun-2308/verify-live-worker-and-aot.mjs

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");
const preloadPath = path.join(webappDir, "src/worker-preload.bun-prototype.mjs");
const outDir = path.join(tmpdir(), `z8-live-aot-proto-${Date.now()}`);
mkdirSync(outDir, { recursive: true });

const pgHost = process.env.POSTGRES_HOST || "127.0.0.1";
const pgPort = process.env.POSTGRES_PORT || "55432";
const pgDb = process.env.POSTGRES_DB || "z8_proto";
const pgUser = process.env.POSTGRES_USER || "postgres";
const pgPassword = process.env.POSTGRES_PASSWORD || "postgres";
const redisHost = process.env.REDIS_HOST || "127.0.0.1";
const redisPort = process.env.REDIS_PORT || "56379";

const commonEnv = {
	...process.env,
	NODE_ENV: "production",
	TZ: "UTC",
	PGOPTIONS: "-c timezone=UTC",
	SKIP_ENV_VALIDATION: "1",
	POSTGRES_HOST: pgHost,
	POSTGRES_PORT: pgPort,
	POSTGRES_DB: pgDb,
	POSTGRES_USER: pgUser,
	POSTGRES_PASSWORD: pgPassword,
	DATABASE_URL: `postgresql://${pgUser}:${pgPassword}@${pgHost}:${pgPort}/${pgDb}`,
	REDIS_HOST: redisHost,
	REDIS_PORT: redisPort,
	BETTER_AUTH_SECRET: "prototype-secret-at-least-32-characters-long-2308",
	SCIM_CREDENTIAL_HASH_SECRET: "prototype-scim-secret-at-least-32-chars-2308",
	S3_PUBLIC_BUCKET: "z8-proto-public",
	S3_PUBLIC_ACCESS_KEY_ID: "proto-key",
	S3_PUBLIC_SECRET_ACCESS_KEY: "proto-secret",
	S3_PUBLIC_ENDPOINT: "http://127.0.0.1:9999",
	S3_PUBLIC_URL: "http://127.0.0.1:9999/z8-proto-public",
};

function runSync(bin, args, env = commonEnv, cwd = webappDir) {
	const start = performance.now();
	const r = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: 120_000 });
	return { ...r, durationMs: Math.round(performance.now() - start) };
}

function runUntilLog(bin, args, env, targetText, timeoutMs = 15_000) {
	return new Promise((resolve) => {
		const start = performance.now();
		const child = spawn(bin, args, { cwd: webappDir, env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let matched = false;
		let settled = false;

		const finish = (extra) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({
				matched,
				durationMs: Math.round(performance.now() - start),
				stdout: stdout.trim(),
				stderr: stderr.trim(),
				...extra,
			});
		};

		const check = () => {
			if (!matched && (stdout.includes(targetText) || stderr.includes(targetText))) {
				matched = true;
				child.kill("SIGTERM");
				setTimeout(() => {
					if (child.exitCode === null) child.kill("SIGKILL");
				}, 5000);
			}
		};

		child.stdout.on("data", (d) => {
			stdout += d.toString("utf8");
			check();
		});
		child.stderr.on("data", (d) => {
			stderr += d.toString("utf8");
			check();
		});
		child.on("exit", (code, signal) => finish({ code, signal }));

		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish({ timeout: true });
		}, timeoutMs);
	});
}

try {
	// 1. Compile migration AOT
	const migBin = path.join(outDir, "migration.exe");
	console.log("--- 1. Compiling migration AOT ---");
	const migCompile = runSync("bun", ["compile", "--trim", "--outfile", migBin, "scripts/migrate-with-lock.js"]);
	console.log(`compile exit=${migCompile.status} (${migCompile.durationMs}ms)`);

	// 1a. Run migration AOT WITHOUT DRIZZLE_MIGRATIONS_FOLDER (verify /$bunfs/ failure)
	console.log("--- 1a. Running migration AOT WITHOUT DRIZZLE_MIGRATIONS_FOLDER ---");
	const migNoFolder = runSync(migBin, [], { ...commonEnv, DRIZZLE_MIGRATIONS_FOLDER: "" });
	console.log(`exit=${migNoFolder.status} (${migNoFolder.durationMs}ms)`);
	console.log(`stderr=${migNoFolder.stderr.trim().slice(0, 400)}`);

	// 1b. Run migration AOT WITH DRIZZLE_MIGRATIONS_FOLDER
	console.log("--- 1b. Running migration AOT WITH DRIZZLE_MIGRATIONS_FOLDER ---");
	const migWithFolder = runSync(migBin, [], {
		...commonEnv,
		DRIZZLE_MIGRATIONS_FOLDER: path.join(webappDir, "drizzle"),
	});
	console.log(`exit=${migWithFolder.status} (${migWithFolder.durationMs}ms)`);
	console.log(`stdout=${migWithFolder.stdout.trim().slice(0, 400)}`);
	if (migWithFolder.stderr.trim()) console.log(`stderr=${migWithFolder.stderr.trim().slice(0, 400)}`);

	// 2. Compile & run db-seed AOT against migrated Postgres
	const seedBin = path.join(outDir, "db-seed.exe");
	console.log("\n--- 2. Compiling & running db-seed AOT ---");
	const seedCompile = runSync("bun", ["compile", "--trim", "--outfile", seedBin, "src/db/seed/do-seed.ts"]);
	console.log(`compile exit=${seedCompile.status} (${seedCompile.durationMs}ms)`);
	const seedRun = runSync(seedBin, []);
	console.log(`db-seed live run exit=${seedRun.status} (${seedRun.durationMs}ms)`);
	console.log(`stdout=${seedRun.stdout.trim().slice(-500)}`);
	if (seedRun.stderr.trim()) console.log(`stderr=${seedRun.stderr.trim().slice(0, 400)}`);

	// 3. Boot interpreted worker under Bun --preload against live Valkey + Postgres
	console.log("\n--- 3. Live interpreted worker under Bun --preload ---");
	const workerInterpreted = await runUntilLog(
		"bun",
		["--preload", preloadPath, "src/worker.ts"],
		{ ...commonEnv, ENABLE_CRON_JOBS: "true" },
		"Worker started with job schedulers",
		20_000,
	);
	console.log(
		JSON.stringify(
			{
				matched: workerInterpreted.matched,
				code: workerInterpreted.code,
				signal: workerInterpreted.signal,
				timeout: workerInterpreted.timeout,
				durationMs: workerInterpreted.durationMs,
				stdoutPreview: workerInterpreted.stdout.slice(-700),
				stderrPreview: workerInterpreted.stderr.slice(-400),
			},
			null,
			2,
		),
	);

	// 4. Build & boot AOT worker (with build-time server-only plugin) to test bullmq@6.7.8 Lua & runtime behavior
	console.log("\n--- 4. Build & boot AOT worker (with server-only build plugin) ---");
	const buildScript = path.join(outDir, "build-worker-aot.mjs");
	const workerBin = path.join(outDir, "worker-aot.exe");
	writeFileSync(
		buildScript,
		`
const result = await Bun.build({
	entrypoints: [${JSON.stringify(path.join(webappDir, "src/worker.ts"))}],
	compile: { outfile: ${JSON.stringify(workerBin)}, aot: true },
	plugins: [
		{
			name: "server-only-empty",
			setup(build) {
				build.onResolve({ filter: /^server-only$/ }, () => ({
					path: "server-only",
					namespace: "empty",
				}));
				build.onLoad({ filter: /.*/, namespace: "empty" }, () => ({
					contents: "export {};",
					loader: "js",
				}));
			},
		},
	],
});
console.log("BUILD_SUCCESS=" + result.success + " logs=" + result.logs.length);
for (const l of result.logs.slice(0, 10)) console.log(l.level, l.message);
if (!result.success) process.exit(1);
`,
	);
	const workerBuild = runSync("bun", [buildScript]);
	console.log(`worker AOT build exit=${workerBuild.status} (${workerBuild.durationMs}ms)`);
	console.log(`stdout=${workerBuild.stdout.trim().slice(0, 500)}`);
	if (workerBuild.stderr.trim()) console.log(`stderr=${workerBuild.stderr.trim().slice(0, 500)}`);

	if (workerBuild.status === 0) {
		const workerAotRun = await runUntilLog(
			workerBin,
			[],
			{ ...commonEnv, ENABLE_CRON_JOBS: "true" },
			"Worker started with job schedulers",
			15_000,
		);
		console.log(
			JSON.stringify(
				{
					matched: workerAotRun.matched,
					code: workerAotRun.code,
					signal: workerAotRun.signal,
					timeout: workerAotRun.timeout,
					durationMs: workerAotRun.durationMs,
					stdoutPreview: workerAotRun.stdout.slice(-700),
					stderrPreview: workerAotRun.stderr.slice(-700),
				},
				null,
				2,
			),
		);
	}
} finally {
	rmSync(outDir, { recursive: true, force: true });
}
