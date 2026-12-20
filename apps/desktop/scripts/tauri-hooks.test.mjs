import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readJson = async (relativePath) =>
	JSON.parse(await readFile(new URL(relativePath, import.meta.url), "utf8"));

test("Tauri starts and builds the frontend through Bun while Vite stays on Node", async () => {
	const [config, manifest] = await Promise.all([
		readJson("../src-tauri/tauri.conf.json"),
		readJson("../package.json"),
	]);

	assert.equal(config.build.beforeDevCommand, "bun run dev");
	assert.equal(config.build.beforeBuildCommand, "bun run build");
	// Without --bun, Bun honors Vite's Node shebang.
	for (const script of ["dev", "build"]) {
		assert.doesNotMatch(manifest.scripts[script], /--bun\b|\bpnpm\b/, script);
		assert.match(manifest.scripts[script], /\bvite\b/, script);
	}
});
