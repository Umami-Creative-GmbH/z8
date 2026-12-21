import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** The webapp package root (`apps/webapp`). */
export const WEBAPP_ROOT = path.resolve(import.meta.dirname, "../..");

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/;
/** Tests and the code that only tests run: fixtures, seeds and test helpers. */
const TEST_ONLY = [
	/\.test\.[cm]?[jt]sx?$/,
	/\.fixture\.[jt]sx?$/,
	/(?:^|\/)__tests__\//,
	/(?:^|\/)__mocks__\//,
	/(?:^|\/)testing\//,
	/^src\/test\//,
];
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", "dist", "coverage"]);

export interface ProductionSourceFile {
	/** Relative to `apps/webapp`, with forward slashes. */
	path: string;
	text: string;
}

function listFiles(directory: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIPPED_DIRECTORIES.has(entry.name))
				files.push(...listFiles(path.join(directory, entry.name)));
		} else if (entry.isFile() && SOURCE_EXTENSION.test(entry.name)) {
			files.push(path.join(directory, entry.name));
		}
	}
	return files;
}

/**
 * The webapp's production TypeScript and JavaScript under `src/` and `scripts/`: what runs in
 * the app, the worker and the operational scripts, without tests and test-only helpers.
 */
export function readProductionSourceFiles(): ProductionSourceFile[] {
	return ["src", "scripts"]
		.flatMap((root) => listFiles(path.join(WEBAPP_ROOT, root)))
		.map((file) => path.relative(WEBAPP_ROOT, file).split(path.sep).join("/"))
		.filter((file) => !TEST_ONLY.some((pattern) => pattern.test(file)))
		.sort()
		.map((file) => ({ path: file, text: readFileSync(path.join(WEBAPP_ROOT, file), "utf8") }));
}
