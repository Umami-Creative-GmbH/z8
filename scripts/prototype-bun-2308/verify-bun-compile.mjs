// PROTOTYPE (#2308) — Probe Bun 1.5.0 `bun compile` (AOT) and `--no-aot`
// across `db-seed`, `migration`, and `worker`.
//
// Usage: bun scripts/prototype-bun-2308/verify-bun-compile.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");
const outDir = path.join(tmpdir(), `z8-bun-compile-proto-${Date.now()}`);
mkdirSync(outDir, { recursive: true });

function run(bin, args, cwd = webappDir, extraEnv = {}) {
	const start = performance.now();
	const r = spawnSync(bin, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...extraEnv },
		timeout: 180_000,
	});
	return { ...r, durationMs: Math.round(performance.now() - start) };
}

function fmtSize(filePath) {
	if (!existsSync(filePath)) return "n/a";
	const bytes = statSync(filePath).size;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB (${bytes} bytes)`;
}

function snippet(text, max = 600) {
	const cleaned = (text || "").trim();
	if (!cleaned) return "(empty)";
	return cleaned.length > max ? `${cleaned.slice(0, max)}...` : cleaned;
}

const targets = [
	{
		name: "db-seed",
		entry: "src/db/seed/do-seed.ts",
		smokeArgs: ["--list"],
		smokeExpect: "Available Seeders",
		extraCompileArgs: [],
	},
	{
		name: "migration",
		entry: "scripts/migrate-with-lock.js",
		smokeArgs: [],
		smokeExpect: "DATABASE_URL is required",
		extraCompileArgs: [],
	},
	{
		name: "worker",
		entry: "src/worker.ts",
		smokeArgs: [],
		smokeExpect: null,
		extraCompileArgs: [],
	},
];

try {
	for (const t of targets) {
		console.log(`\n========================================`);
		console.log(`TARGET: ${t.name} (${t.entry})`);
		console.log(`========================================`);

		// 1. bun check --aot --explain=trim
		const trimCheck = run("bun", ["check", "--aot", "--explain=trim", "--no-pretty", t.entry]);
		console.log(`[check --aot --explain=trim] exit=${trimCheck.status} (${trimCheck.durationMs}ms)`);
		console.log(`stdout:\n${snippet(trimCheck.stdout, 900)}`);
		if (trimCheck.stderr.trim()) console.log(`stderr:\n${snippet(trimCheck.stderr, 600)}`);

		// 2. bun compile (AOT)
		const aotOut = path.join(outDir, `${t.name}-aot.exe`);
		const aotBuild = run("bun", ["compile", "--outfile", aotOut, ...t.extraCompileArgs, t.entry]);
		console.log(`[bun compile (AOT)] exit=${aotBuild.status} (${aotBuild.durationMs}ms) size=${fmtSize(aotOut)}`);
		if (aotBuild.stdout.trim()) console.log(`stdout: ${snippet(aotBuild.stdout, 500)}`);
		if (aotBuild.stderr.trim()) console.log(`stderr: ${snippet(aotBuild.stderr, 700)}`);

		// 3. bun compile --trim (AOT + trim)
		const trimOut = path.join(outDir, `${t.name}-aot-trim.exe`);
		const trimBuild = run("bun", ["compile", "--trim", "--outfile", trimOut, ...t.extraCompileArgs, t.entry]);
		console.log(`[bun compile --trim] exit=${trimBuild.status} (${trimBuild.durationMs}ms) size=${fmtSize(trimOut)}`);
		if (trimBuild.stdout.trim()) console.log(`stdout: ${snippet(trimBuild.stdout, 500)}`);
		if (trimBuild.stderr.trim()) console.log(`stderr: ${snippet(trimBuild.stderr, 700)}`);

		// 4. bun compile --no-aot (bundled JS executable for baseline comparison)
		const noAotOut = path.join(outDir, `${t.name}-noaot.exe`);
		const noAotBuild = run("bun", ["compile", "--no-aot", "--outfile", noAotOut, ...t.extraCompileArgs, t.entry]);
		console.log(`[bun compile --no-aot] exit=${noAotBuild.status} (${noAotBuild.durationMs}ms) size=${fmtSize(noAotOut)}`);
		if (noAotBuild.stderr.trim()) console.log(`stderr: ${snippet(noAotBuild.stderr, 500)}`);

		// 5. Smoke test compiled binaries if built
		for (const [label, binPath] of [
			["AOT", aotOut],
			["AOT+trim", trimOut],
			["no-AOT", noAotOut],
		]) {
			if (!existsSync(binPath)) continue;
			const smoke = run(binPath, t.smokeArgs, webappDir, {
				SKIP_ENV_VALIDATION: "1",
				VITEST: t.name === "worker" ? "1" : "",
			});
			const combined = `${smoke.stdout}\n${smoke.stderr}`;
			const ok = t.smokeExpect ? combined.includes(t.smokeExpect) : smoke.status === 0;
			console.log(
				`[smoke ${label}] ok=${ok} exit=${smoke.status} (${smoke.durationMs}ms) preview=${JSON.stringify(snippet(combined, 220))}`,
			);
		}
	}
} finally {
	rmSync(outDir, { recursive: true, force: true });
}
