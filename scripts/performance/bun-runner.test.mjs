import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bunBin, bunInvocation } from "./bun-runner.mjs";

test("performance helpers run Bun from Z8_BUN_BIN, falling back to bun on PATH", () => {
	assert.equal(bunBin({ Z8_BUN_BIN: "C:/tools/bun.exe" }), "C:/tools/bun.exe");
	assert.equal(bunBin({ Z8_BUN_BIN: "" }), "bun");
	assert.equal(bunBin({}), "bun");
	assert.deepEqual(bunInvocation(["run", "build"], { Z8_BUN_BIN: "/opt/bun/bin/bun" }), {
		file: "/opt/bun/bin/bun",
		args: ["run", "build"],
	});
	assert.deepEqual(bunInvocation(["x", "tsx", "scripts/check-performance-runtime.ts"], {}), {
		file: "bun",
		args: ["x", "tsx", "scripts/check-performance-runtime.ts"],
	});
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

test("performance app helpers no longer depend on pnpm or npm_execpath", async () => {
	for (const helper of [
		"absence-indexes.mjs",
		"analytics-consent-fixture.mjs",
		"fixture.mjs",
		"multi-instance-fixture.mjs",
		"team-directory-fixture.mjs",
	]) {
		const source = await readFile(new URL(helper, import.meta.url), "utf8");
		assert.doesNotMatch(source, /npm_execpath|\bpnpm\b|PNPM_HOME/i, helper);
	}
});
