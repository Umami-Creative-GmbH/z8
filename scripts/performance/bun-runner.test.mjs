import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bunBin, bunInvocation, bunScriptArgs, nextStartArgs } from "./bun-runner.mjs";

test("performance helpers run Bun from Z8_BUN_BIN, falling back to bun on PATH", () => {
	assert.equal(bunBin({ Z8_BUN_BIN: "C:/tools/bun.exe" }), "C:/tools/bun.exe");
	assert.equal(bunBin({ Z8_BUN_BIN: "" }), "bun");
	assert.equal(bunBin({}), "bun");
	assert.deepEqual(bunInvocation(["run", "build"], { Z8_BUN_BIN: "/opt/bun/bin/bun" }), {
		file: "/opt/bun/bin/bun",
		args: ["run", "build"],
	});
});

test("SUT scripts and next start run on Bun without auto-loaded .env files", () => {
	assert.deepEqual(bunScriptArgs("scripts/check-performance-runtime.ts"), [
		"--no-env-file",
		"scripts/check-performance-runtime.ts",
	]);
	assert.deepEqual(bunScriptArgs("scripts/x.ts", ["--json"], { preload: "./src/worker-preload.mjs" }), [
		"--no-env-file",
		"--preload",
		"./src/worker-preload.mjs",
		"scripts/x.ts",
		"--json",
	]);
	assert.deepEqual(nextStartArgs("node_modules/next/dist/bin/next", ["--port", "3000"], { preload: "/p.cjs" }), [
		"--no-env-file",
		"--bun",
		"--preload",
		"/p.cjs",
		"node_modules/next/dist/bin/next",
		"start",
		"--port",
		"3000",
	]);
});

test("the resolved Bun executable starts", async () => {
	const invocation = bunInvocation(["--version"]);
	const version = await new Promise((resolve, reject) =>
		execFile(invocation.file, invocation.args, { timeout: 5000 }, (error, stdout) =>
			error ? reject(error) : resolve(stdout.trim()),
		),
	);
	assert.match(version, /^\d+\.\d+\.\d+/);
});

const SUT_LAUNCHERS = [
	"absence-indexes.mjs",
	"analytics-consent-fixture.mjs",
	"fixture.mjs",
	"multi-instance-fixture.mjs",
	"projection-initialization.mjs",
	"team-directory-fixture.mjs",
];

test("performance app helpers no longer depend on pnpm or npm_execpath", async () => {
	for (const helper of SUT_LAUNCHERS) {
		const source = await readFile(new URL(helper, import.meta.url), "utf8");
		assert.doesNotMatch(source, /npm_execpath|\bpnpm\b|PNPM_HOME/i, helper);
	}
});

test("the SUT plane starts Next.js, migrations, and scripts on Bun, never on Node or tsx", async () => {
	for (const helper of SUT_LAUNCHERS) {
		const source = await readFile(new URL(helper, import.meta.url), "utf8");
		assert.doesNotMatch(source, /"tsx"|\btsx\/cli\b/, `${helper} must not run tsx`);
		assert.doesNotMatch(source, /"x",\s*"next"/, `${helper} must not start Next.js through its node shebang`);
		assert.doesNotMatch(source, /NODE_OPTIONS: `--require/, `${helper} must preload through bun --preload`);
		assert.doesNotMatch(
			source,
			/spawn\(\s*process\.execPath,\s*\[\s*join\([^)]*(?:next\/dist\/bin\/next|migrate-with-lock\.js)/,
			`${helper} must not start Next.js or migrations on the host Node`,
		);
	}
});