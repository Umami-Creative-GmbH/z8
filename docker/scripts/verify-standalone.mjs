import { createRequire } from "node:module";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const runtimePackages = [
	"next",
	"react",
	"pg",
	"sharp",
	"pino",
	"pino-opentelemetry-transport",
	"@opentelemetry/sdk-node",
	"@tus/server",
	"exceljs",
	"@react-pdf/renderer",
];

async function isFile(filename) {
	return stat(filename).then(
		(stats) => stats.isFile(),
		() => false,
	);
}

/** Every package directory below `root`. Links are not followed: their targets are found themselves. */
async function* installedPackages(root) {
	const inModules =
		path.basename(root) === "node_modules" ||
		(path.basename(root).startsWith("@") && path.basename(path.dirname(root)) === "node_modules");
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const directory = path.join(root, entry.name);
		if (inModules && (await isFile(path.join(directory, "package.json")))) yield directory;
		yield* installedPackages(directory);
	}
}

/** The file an `exports` entry gives for these conditions: the first match wins. */
function exportTarget(entry, conditions) {
	if (typeof entry === "string") return entry;
	const options = Array.isArray(entry)
		? entry
		: Object.entries(entry ?? {})
				.filter(([condition]) => condition === "default" || conditions.includes(condition))
				.map(([, value]) => value);
	for (const option of options) {
		const target = exportTarget(option, conditions);
		if (target) return target;
	}
	return undefined;
}

/**
 * Next traces the files Node would load. Bun prefers a package's `bun` export, so a package whose
 * Node file was traced can still miss the file Bun loads (#2366). Returns those, relative to `root`.
 */
export async function missingBunExports(root) {
	const missing = new Set();
	for await (const directory of installedPackages(root)) {
		const { exports } = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
		if (typeof exports !== "object" || exports === null) continue;
		const entries = Object.keys(exports).some((key) => key.startsWith("."))
			? Object.values(exports)
			: [exports];
		for (const entry of entries) {
			for (const syntax of ["import", "require"]) {
				const conditions = ["node", "node-addons", "module-sync", syntax];
				const nodeTarget = exportTarget(entry, conditions);
				const bunTarget = exportTarget(entry, ["bun", ...conditions]);
				if (!nodeTarget || !bunTarget || nodeTarget === bunTarget || bunTarget.includes("*")) continue;
				if (!(await isFile(path.join(directory, nodeTarget)))) continue;
				const filename = path.join(directory, bunTarget);
				if (!(await isFile(filename))) missing.add(path.relative(root, filename));
			}
		}
	}
	return [...missing].sort();
}

function isWithin(root, filename) {
	const relative = path.relative(root, filename);
	return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Validate the assembled image root, never the builder's dependency tree. */
export async function verifyStandalone(root, { native = false, packages = runtimePackages } = {}) {
	const artifactRoot = await realpath(root);
	const appRoot = path.join(artifactRoot, "apps/webapp");
	for (const filename of [
		"server.js",
		".next/BUILD_ID",
		".next/static",
		"public/fonts/avv/NotoSans-Regular.ttf",
		"public/fonts/avv/DroidSansFallbackFull.ttf",
	]) {
		const resolved = await realpath(path.join(appRoot, filename));
		if (!isWithin(artifactRoot, resolved))
			throw new Error(`Standalone asset escapes artifact: ${filename}`);
		await stat(resolved);
	}
	const require = createRequire(path.join(appRoot, "package.json"));
	const resolvedPackages = {};
	for (const name of packages) {
		const resolved = await realpath(require.resolve(name));
		if (!isWithin(artifactRoot, resolved))
			throw new Error(`Standalone dependency escapes artifact: ${name}`);
		resolvedPackages[name] = resolved;
	}
	const missing = await missingBunExports(artifactRoot);
	if (missing.length > 0)
		throw new Error(`Standalone artifact misses files that Bun loads: ${missing.join(", ")}`);
	if (packages.includes("pino-opentelemetry-transport")) {
		const transportRequire = createRequire(resolvedPackages["pino-opentelemetry-transport"]);
		const logs = await realpath(transportRequire.resolve("@opentelemetry/sdk-logs"));
		if (!isWithin(artifactRoot, logs))
			throw new Error("Standalone transport dependency escapes artifact");
	}
	if (native) {
		// Loading and encoding exercises the target architecture's Sharp binary without network/DB.
		const sharp = require("sharp");
		await sharp({ create: { width: 1, height: 1, channels: 3, background: "white" } })
			.png()
			.toBuffer();
	}
	return { packages: Object.keys(resolvedPackages).length, native };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const result = await verifyStandalone(process.argv[2] ?? ".", {
		native: process.argv.includes("--native"),
	});
	console.log(
		`Standalone artifact verified (${result.packages} runtime packages; native=${result.native}).`,
	);
}
