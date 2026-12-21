import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyRuntimeImage } from "./verify-runtime-image.mjs";

async function image(t) {
	const root = await mkdtemp(path.join(tmpdir(), "z8-runtime-image-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const bin = path.join(root, "bin");
	const tini = path.join(root, "tini");
	const app = path.join(root, "app");
	await mkdir(bin, { recursive: true });
	await mkdir(path.join(app, "node_modules/.bun/pg@8.0.0/node_modules/pg"), { recursive: true });
	await writeFile(tini, "");
	await writeFile(path.join(bin, "bun"), "");
	return { root, bin, tini, app, options: { root: app, searchPath: bin, tini } };
}

test("a Bun-only image with tini passes", async (t) => {
	const { options } = await image(t);
	assert.deepEqual(await verifyRuntimeImage(options), []);
});

test("node, tsx or curl on PATH and a missing tini fail", async (t) => {
	const { bin, tini, options } = await image(t);
	for (const name of ["node", "tsx", "curl"]) await writeFile(path.join(bin, name), "");
	await rm(tini);

	const violations = await verifyRuntimeImage(options);

	assert.ok(violations.some((violation) => violation.startsWith("missing ")));
	for (const name of ["node", "tsx", "curl"]) {
		assert.ok(violations.some((violation) => violation.endsWith(`${path.sep}${name}`)), name);
	}
});

test("a transitively installed tsx package fails, in Bun's isolated store or hoisted", async (t) => {
	const { app, options } = await image(t);
	// Bun's isolated linker: the store entry and its package directory.
	await mkdir(path.join(app, "node_modules/.bun/tsx@4.23.13/node_modules/tsx"), { recursive: true });
	await mkdir(path.join(app, "node_modules/tsx"), { recursive: true });

	const violations = await verifyRuntimeImage(options);

	assert.ok(violations.some((violation) => violation.includes("tsx@4.23.13")));
	assert.ok(violations.some((violation) => violation.endsWith(path.join("node_modules", "tsx"))));
});
