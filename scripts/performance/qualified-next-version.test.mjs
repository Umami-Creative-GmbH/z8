import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { targetedPrefetchProducerChain } from "./fixture-browser.mjs";
import { qualifiedNextVersion } from "./qualified-next-version.mjs";

const manifest = createRequire(
	new URL("../../apps/webapp/package.json", import.meta.url),
).resolve("next/package.json");
const requalify =
	"Requalify the performance harness for the installed Next version; see docs/performance/2340-next-16-4-6-requalification.md.";

test("the harness is qualified for the Next version installed for the webapp", async () => {
	const installed = JSON.parse(await readFile(manifest, "utf8")).version;
	assert.equal(qualifiedNextVersion, installed, requalify);
	assert.equal(targetedPrefetchProducerChain.version, installed, requalify);
});

test("the qualified prefetch producer files are the installed ones", async () => {
	for (const { file, bytes, sha256 } of targetedPrefetchProducerChain.files) {
		const content = await readFile(join(dirname(manifest), file));
		assert.deepEqual(
			{ bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") },
			{ bytes, sha256 },
			`${file}: ${requalify}`,
		);
	}
});
