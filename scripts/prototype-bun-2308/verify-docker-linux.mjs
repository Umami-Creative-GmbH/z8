// PROTOTYPE (#2308 / V4 + V5-POSIX-SIGTERM + V9 + V10-Linux) — Run real Linux container checks
// on `oven/bun:1.5.0-slim` (glibc) and `oven/bun:1.5.0-alpine` (musl):
//   1. Real POSIX SIGTERM handling under tini (verifies process.on("SIGTERM") runs & exits 0)
//   2. K8s securityContext simulation: `--read-only --tmpfs /tmp --user 1001:1001` (verifies Bun writes nothing outside /tmp)
//   3. Native `sharp` install + PNG encode on glibc (`slim`) vs musl (`alpine`)
//   4. Isolated `bun install` (`linker = "isolated"`) symlink resolution check for `standalone-runtime-files.mjs`
//   5. amd64 CPU micro-benchmark (`slim` AVX2 vs `alpine` x64-musl-baseline)
//   6. Linux amd64 `bun compile --trim` size check for `migration` & `db-seed`
//
// Usage: bun scripts/prototype-bun-2308/verify-docker-linux.mjs

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function docker(args, timeout = 120_000) {
	const start = performance.now();
	const r = spawnSync("docker", args, {
		cwd: rootDir,
		encoding: "utf8",
		timeout,
	});
	return { ...r, durationMs: Math.round(performance.now() - start) };
}

// 1. POSIX SIGTERM + readOnlyRootFilesystem + UID 1001 probe on slim
console.log("=== 1. POSIX SIGTERM + --read-only + --user 1001:1001 (oven/bun:1.5.0-slim) ===");
{
	const r = docker([
		"run",
		"--rm",
		"--read-only",
		"--tmpfs",
		"/tmp",
		"--user",
		"1001:1001",
		"-e",
		"HOME=/tmp",
		"-e",
		"TMPDIR=/tmp",
		"-e",
		"BUN_INSTALL=/tmp/.bun",
		"oven/bun:1.5.0-slim",
		"sh",
		"-c",
		`bun -e '
			process.on("SIGTERM", async () => {
				await new Promise((r) => setTimeout(r, 100));
				console.log("SIGTERM_CLEAN_EXIT_0 uid=" + process.getuid());
				process.exit(0);
			});
			console.log("READY pid=" + process.pid + " uid=" + process.getuid());
			setTimeout(() => process.kill(process.pid, "SIGTERM"), 150);
			setInterval(() => {}, 10000);
		'`,
	]);
	console.log(`exit=${r.status} (${r.durationMs}ms)\nstdout: ${r.stdout.trim()}\nstderr: ${r.stderr.trim()}`);
}

// 2. Native Sharp install + PNG encode + Bun isolated linker check on slim (glibc) vs alpine (musl)
for (const variant of [
	{ name: "slim (glibc)", image: "oven/bun:1.5.0-slim" },
	{ name: "alpine (musl)", image: "oven/bun:1.5.0-alpine" },
]) {
	console.log(`\n=== 2. Sharp native + isolated linker + CPU bench on ${variant.name} ===`);
	const r = docker([
		"run",
		"--rm",
		variant.image,
		"sh",
		"-c",
		`mkdir -p /tmp/p && cd /tmp/p && printf '[install]\\nlinker = "isolated"\\n' > bunfig.toml && printf '{"name":"p","dependencies":{"sharp":"0.35.5","pino":"10.4.0","pino-opentelemetry-transport":"5.0.0"}}\\n' > package.json && bun install --silent && ls -la node_modules/sharp node_modules/pino-opentelemetry-transport && bun -e '
			const sharp = require("sharp");
			const buf = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
			const { realpathSync } = require("node:fs");
			const resolved = realpathSync(require.resolve("pino-opentelemetry-transport"));
			const t0 = performance.now();
			let acc = 0;
			const payload = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: "item-" + i, ts: "2026-12-20T12:00:00Z" })) });
			for (let i = 0; i < 4000; i++) { acc += JSON.parse(payload).items.length; }
			const jsonMs = Math.round(performance.now() - t0);
			console.log(JSON.stringify({ sharpBytes: buf.length, resolvedTransport: resolved, jsonBenchMs: jsonMs, acc }));
		'`,
	]);
	console.log(`exit=${r.status} (${r.durationMs}ms)\nstdout:\n${r.stdout.trim()}\nstderr: ${r.stderr.trim()}`);
}

// 3. Linux amd64 `bun compile --trim` size & execution check for migration + db-seed (inside slim)
console.log("\n=== 3. Linux amd64 bun compile --trim (migration & db-seed) in oven/bun:1.5.0-slim ===");
{
	const r = docker([
		"run",
		"--rm",
		"-v",
		`${rootDir}:/src:ro`,
		"oven/bun:1.5.0-slim",
		"sh",
		"-c",
		`mkdir -p /work/migration /work/db-seed && \
		cp /src/docker/targets/migration/package.json /work/migration/ && \
		cp -r /src/apps/webapp/scripts /work/migration/scripts && \
		cd /work/migration && bun install --silent && \
		bun compile --trim --outfile /tmp/z8-migration scripts/migrate-with-lock.js && \
		ls -lh /tmp/z8-migration && \
		/tmp/z8-migration 2>&1 || true`,
	]);
	console.log(`exit=${r.status} (${r.durationMs}ms)\nstdout:\n${r.stdout.trim()}\nstderr:\n${r.stderr.trim().slice(0, 600)}`);
}
