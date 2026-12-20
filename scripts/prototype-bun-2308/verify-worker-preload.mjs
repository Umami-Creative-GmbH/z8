// PROTOTYPE (#2308) — Verify Bun 1.5.0 worker preload, React Email rendering,
// worker.ts module graph loading, and ops scripts without tsx.
//
// Usage: bun scripts/prototype-bun-2308/verify-worker-preload.mjs

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");
const preloadPath = path.join(webappDir, "src/worker-preload.bun-prototype.mjs");
const preloadUrl = pathToFileURL(preloadPath).href;

const results = [];

function record(name, pass, detail) {
	results.push({ name, pass, detail });
	const icon = pass ? "PASS" : "FAIL";
	console.log(`[${icon}] ${name}${detail ? ` — ${detail}` : ""}`);
}

function runCmd(bin, args, extraEnv = {}) {
	return spawnSync(bin, args, {
		cwd: webappDir,
		encoding: "utf8",
		env: { ...process.env, ...extraEnv },
		timeout: 30_000,
	});
}

// 1. Plain Bun without preload must still reject server-only
{
	const r = runCmd("bun", ["-e", 'await import("server-only");']);
	const pass =
		r.status !== 0 &&
		(r.stderr + r.stdout).includes("cannot be imported from a Client Component module");
	record(
		"1. Bun without preload rejects server-only",
		pass,
		`exit=${r.status}`,
	);
}

// 2. Bun with --preload allows static ESM import, dynamic import, CJS require, AND preserves React.useState
{
	const tempDir = mkdtempSync(path.join(webappDir, ".tmp-preload-probe-"));
	const staticTestFile = path.join(tempDir, "static-probe.mjs");
	writeFileSync(
		staticTestFile,
		[
			'import "server-only";',
			'import { createRequire } from "node:module";',
			'await import("server-only");',
			`const req = createRequire(${JSON.stringify(path.join(webappDir, "package.json"))});`,
			'req("server-only");',
			'const React = await import("react");',
			'if (typeof React.useState !== "function") { console.error("React.useState missing"); process.exit(3); }',
			'console.log("PRELOAD_PARITY_OK");',
		].join("\n"),
	);
	try {
		const r = runCmd("bun", ["--preload", preloadPath, staticTestFile]);
		const pass = r.status === 0 && r.stdout.includes("PRELOAD_PARITY_OK");
		record(
			"2. Bun --preload: static ESM + dynamic ESM + CJS require + React.useState",
			pass,
			pass ? "all 4 checks passed" : `exit=${r.status} stderr=${r.stderr.trim()}`,
		);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

// 2b. Test ONLY onResolve (without onLoad fallback) vs ONLY onLoad to document exact Bun 1.5 behavior
{
	const tempDir = mkdtempSync(path.join(webappDir, ".tmp-preload-only-"));
	const onResolveOnly = path.join(tempDir, "onresolve-only.mjs");
	const probeFile = path.join(tempDir, "probe.mjs");
	writeFileSync(
		onResolveOnly,
		`Bun.plugin({
			name: "onresolve-only",
			setup(build) {
				build.onResolve({ filter: /^server-only$/ }, () => ({
					path: "server-only",
					namespace: "z8-server-only",
				}));
				build.onLoad({ filter: /.*/, namespace: "z8-server-only" }, () => ({
					contents: "export {};",
					loader: "js",
				}));
			},
		});`,
	);
	writeFileSync(
		probeFile,
		[
			'import "server-only";',
			'import { createRequire } from "node:module";',
			'await import("server-only");',
			`const req = createRequire(${JSON.stringify(path.join(webappDir, "package.json"))});`,
			'req("server-only");',
			'console.log("ONRESOLVE_ONLY_OK");',
		].join("\n"),
	);
	try {
		const r = runCmd("bun", ["--preload", onResolveOnly, probeFile]);
		record(
			"2b. Bun --preload with onResolve ONLY (ESM + CJS)",
			r.status === 0 && r.stdout.includes("ONRESOLVE_ONLY_OK"),
			r.status === 0 ? "works for ESM + CJS" : `exit=${r.status} stderr=${r.stderr.trim().slice(0, 200)}`,
		);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

// 3. Dual-runtime check: Node --import still passes with the same file
{
	const r = runCmd("node", [
		"--import",
		preloadUrl,
		"--input-type=module",
		"-e",
		[
			'import { createRequire } from "node:module";',
			'await import("server-only");',
			'createRequire(import.meta.url)("server-only");',
			'const React = await import("react");',
			'if (typeof React.useState !== "function") process.exit(3);',
			'console.log("NODE_DUAL_OK");',
		].join("\n"),
	]);
	const pass = r.status === 0 && r.stdout.includes("NODE_DUAL_OK");
	record(
		"3. Node --import dual-runtime parity",
		pass,
		pass ? "ESM + CJS + React.useState OK" : `exit=${r.status} stderr=${r.stderr.trim()}`,
	);
}

// 4. Render a real Z8 React Email template under Bun --preload
{
	const r = runCmd(
		"bun",
		[
			"--preload",
			preloadPath,
			"-e",
			[
				'import { renderEmailVerification } from "./src/lib/email/render.ts";',
				'const html = await renderEmailVerification({',
				'  userName: "Alex Morgan",',
				'  verificationUrl: "https://app.z8-time.app/verify?token=prototype",',
				'  appUrl: "https://app.z8-time.app",',
				'});',
				'if (!html.includes("Alex Morgan") || !html.includes("<html")) {',
				'  console.error("Unexpected HTML:", html.slice(0, 200));',
				'  process.exit(4);',
				'}',
				'console.log("EMAIL_RENDER_OK bytes=" + html.length);',
			].join("\n"),
		],
		{ SKIP_ENV_VALIDATION: "1" },
	);
	const pass = r.status === 0 && r.stdout.includes("EMAIL_RENDER_OK");
	record(
		"4. Real React Email template render (renderEmailVerification)",
		pass,
		pass ? r.stdout.trim() : `exit=${r.status} stderr=${r.stderr.trim().slice(0, 400)}`,
	);
}

// 5. Import src/worker.ts module graph cleanly under Bun --preload (with VITEST=1 so main() does not connect yet)
{
	const r = runCmd(
		"bun",
		[
			"--preload",
			preloadPath,
			"-e",
			[
				'const mod = await import("./src/worker.ts");',
				'console.log("WORKER_EXPORTS=" + Object.keys(mod).sort().join(","));',
			].join("\n"),
		],
		{
			VITEST: "1",
			SKIP_ENV_VALIDATION: "1",
			DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/z8_proto",
			BETTER_AUTH_SECRET: "prototype-secret-at-least-32-characters-long",
		},
	);
	const pass = r.status === 0 && r.stdout.includes("WORKER_EXPORTS=");
	record(
		"5. Import src/worker.ts module graph without tsx",
		pass,
		pass ? r.stdout.trim().split("\n").pop() : `exit=${r.status} stderr=${r.stderr.trim().slice(0, 400)}`,
	);
}

// 6. Ops scripts boot cleanly under Bun --preload without tsx
const opsScripts = [
	{ name: "close-open-work-periods.ts", args: ["scripts/close-open-work-periods.ts", "--help"], expectIn: "Close prior open work periods" },
	{ name: "repair-work-records-anomalies.ts", args: ["scripts/repair-work-records-anomalies.ts", "--help"], expectIn: null },
	{ name: "attach-missing-work-records.ts", args: ["scripts/attach-missing-work-records.ts", "--help"], expectIn: null },
	{ name: "reconcile-kiosk-seats.ts", args: ["scripts/reconcile-kiosk-seats.ts", "--help"], expectIn: null },
	{ name: "obliterate-job-queue.ts", args: ["scripts/obliterate-job-queue.ts"], expectIn: null },
	{ name: "minimise-purged-document-audits.ts", args: ["scripts/minimise-purged-document-audits.ts", "--help"], expectIn: null },
	{ name: "backfill-former-employees.ts", args: ["scripts/backfill-former-employees.ts", "--help"], expectIn: null },
	{ name: "backfill-member-employees.ts", args: ["scripts/backfill-member-employees.ts", "--help"], expectIn: null },
	{ name: "repair-inbox-decision-surcharges.ts", args: ["scripts/repair-inbox-decision-surcharges.ts", "--help"], expectIn: null },
];

for (const script of opsScripts) {
	const r = runCmd("bun", ["--preload", preloadPath, ...script.args], {
		SKIP_ENV_VALIDATION: "1",
	});
	const output = `${r.stdout}\n${r.stderr}`.trim();
	// No tsx/module/syntax/server-only crash; scripts without --help may exit non-zero due to missing args/env
	const noModuleError =
		!output.includes("cannot be imported from a Client Component") &&
		!output.includes("SyntaxError") &&
		!output.includes("ResolveMessage") &&
		!output.includes("Cannot find module") &&
		!output.includes("registerHooks");
	const matchesExpect = script.expectIn ? output.includes(script.expectIn) : true;
	const pass = noModuleError && matchesExpect;
	record(
		`6. Ops script ${script.name}`,
		pass,
		`exit=${r.status} preview=${JSON.stringify(output.slice(0, 120))}`,
	);
}

const failed = results.filter((r) => !r.pass);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
process.exit(failed.length > 0 ? 1 : 0);
