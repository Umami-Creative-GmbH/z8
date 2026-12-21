import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bunExecutable, nodeExecutable } from "@/test/installed-cli";

// Vitest aliases server-only to a no-op, so exercise each runtime the way the worker and
// the operational scripts start: `bun --preload` and `node --import`. Vitest itself runs
// on Bun, so resolve the real Node rather than reusing process.execPath.
const webappDir = path.resolve(__dirname, "..");
const preloadPath = path.resolve(__dirname, "worker-preload.mjs");
// Probes live inside the web app so bare specifiers resolve from its node_modules.
const probeDir = mkdtempSync(path.join(webappDir, ".tmp-worker-preload-"));
let probeCount = 0;

afterAll(() => rmSync(probeDir, { recursive: true, force: true }));

type Runtime = "bun" | "node";

function run(runtime: Runtime, source: string, withPreload: boolean) {
	probeCount += 1;
	const probe = path.join(probeDir, `probe-${probeCount}.mjs`);
	writeFileSync(probe, source);
	const args =
		runtime === "bun"
			? ["--no-env-file", ...(withPreload ? ["--preload", preloadPath] : []), probe]
			: [...(withPreload ? ["--import", pathToFileURL(preloadPath).href] : []), probe];
	return spawnSync(runtime === "bun" ? bunExecutable() : nodeExecutable(), args, {
		cwd: webappDir,
		encoding: "utf8",
	});
}

describe.each<Runtime>(["bun", "node"])("worker preload under %s", (runtime) => {
	it("rejects server-only without the preload", () => {
		const result = run(runtime, 'await import("server-only");\n', false);

		expect(result.status).not.toBe(0);
		expect(result.stderr).toContain("cannot be imported from a Client Component module");
	});

	it("loads server-only through static import, dynamic import and require", () => {
		const result = run(
			runtime,
			[
				'import "server-only";',
				'import { createRequire } from "node:module";',
				'await import("server-only");',
				'createRequire(import.meta.url)("server-only");',
				'console.log("loaded");',
			].join("\n"),
			true,
		);

		expect(result.stderr).toBe("");
		expect(result.stdout.trim()).toBe("loaded");
		expect(result.status).toBe(0);
	});

	it("keeps the client React build for email rendering", () => {
		const result = run(
			runtime,
			'const React = await import("react"); if (typeof React.useState !== "function") process.exit(3);\n',
			true,
		);

		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
	});
});
