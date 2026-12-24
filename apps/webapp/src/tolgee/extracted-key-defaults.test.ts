import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { IMPLEMENTATION_CHECKLIST_ITEMS } from "@/lib/implementation-checklist/definition";
import extractor from "../../tolgee-extractor.mjs";

// `tolgee sync` creates a key extracted without a default with no English text, and
// `bun run i18n:pull` then omits it from every catalog, so all locales show the code fallback.
// Every key needs a static default at one or more of its call sites (see docs/refs/i18n.md).
const WEBAPP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE_ROOT = join(WEBAPP_ROOT, "src");

// Mirrors the `./src/**/*.ts?(x)` pattern in tolgee.config.cjs.
function sourceFiles(directory: string): string[] {
	return readdirSync(directory).flatMap((entry) => {
		const path = join(directory, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return /\.tsx?$/.test(entry) ? [path] : [];
	});
}

type ExtractedKey = { keyName: string; namespace?: string; defaultValue?: string; line: number };

function extractedKeys() {
	const keys = new Map<string, { hasDefault: boolean; sites: string[] }>();
	for (const file of sourceFiles(SOURCE_ROOT)) {
		const fileName = relative(WEBAPP_ROOT, file).replaceAll("\\", "/");
		const result = extractor(readFileSync(file, "utf8"), fileName) as { keys: ExtractedKey[] };
		for (const key of result.keys) {
			const id = `${key.namespace}:${key.keyName}`;
			const entry = keys.get(id) ?? { hasDefault: false, sites: [] };
			entry.hasDefault ||= key.defaultValue !== undefined;
			entry.sites.push(`${fileName}:${key.line}`);
			keys.set(id, entry);
		}
	}
	return keys;
}

function defaultsIn(fileName: string) {
	const { keys } = extractor(readFileSync(join(WEBAPP_ROOT, fileName), "utf8"), fileName) as {
		keys: ExtractedKey[];
	};
	return new Map(keys.map((key) => [key.keyName, key.defaultValue]));
}

describe("extracted translation keys", () => {
	it("all have a default English value", () => {
		const offenders = [...extractedKeys()]
			.filter(([, { hasDefault }]) => !hasDefault)
			.map(([id, { sites }]) => `${id} (${sites.join(", ")})`);

		expect(offenders).toEqual([]);
	});

	// Keys stored as data and translated later through `t(item.titleKey, item.title)`: a key the
	// extractor misses never reaches Tolgee, so every locale shows its English text (#2426).
	it("include every implementation checklist key with the text the page falls back to", () => {
		const extracted = defaultsIn("src/lib/implementation-checklist/definition.ts");
		for (const item of IMPLEMENTATION_CHECKLIST_ITEMS) {
			const texts: [string | undefined, string | undefined][] = [
				[item.titleKey, item.title],
				[item.descriptionKey, item.description],
				[item.helperTextKey, item.helperText],
				[item.actionLabelKey, item.actionLabel],
				[item.confirmationLabelKey, item.confirmationLabel],
				[item.confirmedLabelKey, item.confirmedLabel],
			];
			for (const [key, text] of texts) {
				if (key) expect(extracted.get(key), key).toBe(text);
			}
		}
	});

	it("include every payroll readiness check key", () => {
		for (const file of [
			"src/lib/payroll-readiness/get-payroll-readiness.ts",
			"src/lib/payroll-readiness/payroll-setup-checks.ts",
		]) {
			const extracted = defaultsIn(file);
			const source = readFileSync(join(WEBAPP_ROOT, file), "utf8");
			const declared = source.match(/"settings\.payrollReadiness\.[\w.]+"/g) ?? [];
			expect(declared.length).toBeGreaterThan(0);
			for (const key of declared) {
				expect(extracted.get(key.slice(1, -1)), key).toEqual(expect.any(String));
			}
		}
	});
});
