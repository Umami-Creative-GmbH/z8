// PROTOTYPE (#2308 / V10 addendum) — Verify individual AOT worker failure modes:
//   1. Sharp native addon inside AOT binary
//   2. Pino OTLP worker transport inside AOT binary
//   3. Dynamic Tolgee locale import (src/tolgee/shared.ts: TS100064) inside AOT binary
//
// Usage: bun scripts/prototype-bun-2308/verify-aot-worker-blockers.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");
const outDir = path.join(tmpdir(), `z8-aot-blockers-${Date.now()}`);
mkdirSync(outDir, { recursive: true });

const cases = [
	{
		name: "sharp",
		code: `import sharp from "sharp";
const buf = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
console.log("SHARP_OK bytes=" + buf.length);`,
	},
	{
		name: "pino-otel",
		code: `import pino from "pino";
const logger = pino({ transport: { target: "pino-opentelemetry-transport" } });
logger.info("hello from aot pino otel");
await new Promise((r) => setTimeout(r, 800));
console.log("PINO_OTEL_DONE");`,
	},
	{
		name: "tolgee",
		code: `import { loadNamespaces } from "./src/tolgee/shared.ts";
const data = await loadNamespaces("en", ["common"], { strict: true });
console.log("TOLGEE_OK keys=" + Object.keys(data.en ?? {}).slice(0, 5).join(","));`,
	},
];

const tempFiles = [];
try {
	for (const c of cases) {
		console.log(`\n=== AOT BLOCKER CASE: ${c.name} ===`);
		const entry = path.join(webappDir, `.tmp-aot-${c.name}-${Date.now()}.ts`);
		tempFiles.push(entry);
		writeFileSync(entry, c.code);
		const bin = path.join(outDir, `${c.name}.exe`);

		const build = spawnSync("bun", ["compile", "--outfile", bin, entry], {
			cwd: webappDir,
			encoding: "utf8",
			timeout: 120_000,
		});
		console.log(`compile exit=${build.status}`);
		if (build.status !== 0) {
			const errorLines = (build.stderr || "")
				.split(/\r?\n/)
				.filter((l) => l.includes("error:") || l.includes("Error"))
				.slice(0, 10);
			console.log(`compile errors:\n${errorLines.join("\n") || build.stderr.slice(-800)}`);
			continue;
		}
		// Run from outDir (outside repo) so disk node_modules doesn't mask /$bunfs/ failures
		const run = spawnSync(bin, [], {
			cwd: outDir,
			encoding: "utf8",
			timeout: 15_000,
			env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1/v1/logs" },
		});
		console.log(`run exit=${run.status}`);
		if (run.stdout.trim()) console.log(`stdout: ${run.stdout.trim().slice(0, 300)}`);
		if (run.stderr.trim()) console.log(`stderr: ${run.stderr.trim().slice(0, 600)}`);
	}
} finally {
	for (const f of tempFiles) rmSync(f, { force: true });
	rmSync(outDir, { recursive: true, force: true });
}
