import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, join, resolve } from "node:path";

/** Bun, which runs the preload-free TypeScript scripts, whichever runtime runs Vitest. */
export function bunExecutable(environment: NodeJS.ProcessEnv = process.env): string {
	return process.versions.bun ? process.execPath : environment.Z8_BUN_BIN || "bun";
}

/**
 * Arguments that keep a `process.execPath` child from reading `.env` files: Bun loads them
 * from the working directory by default (refilling variables a test deleted); Node does not.
 */
export function noEnvFileArgs(): string[] {
	return process.versions.bun ? ["--no-env-file"] : [];
}

/**
 * The real Node executable on PATH. Vitest runs on Bun (`bun --bun vitest`), whose
 * `bun run` puts a `bun-node-*` directory first on PATH that aliases `node` to Bun.
 */
export function nodeExecutable(environment: NodeJS.ProcessEnv = process.env): string {
	const executable = process.platform === "win32" ? "node.exe" : "node";
	for (const directory of (environment.PATH ?? environment.Path ?? "").split(delimiter)) {
		if (!directory || basename(directory).startsWith("bun-node-")) continue;
		const candidate = join(directory, executable);
		if (existsSync(candidate)) return candidate;
	}
	throw new Error("Node.js is not on PATH");
}

/** Resolve the installed Node CLI without executing a platform-specific package-manager shim. */
export function installedCli(name: "vitest" | "tsx"): string {
	const manifest = createRequire(import.meta.url).resolve(`${name}/package.json`);
	const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
		bin: string | Record<string, string>;
	};
	return resolve(dirname(manifest), typeof bin === "string" ? bin : bin[name]);
}
