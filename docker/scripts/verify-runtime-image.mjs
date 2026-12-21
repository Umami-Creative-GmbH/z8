import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The Bun runtime images carry no Node.js, tsx or curl: not on PATH and not as an
// installed package, including packages a dependency pulls in transitively. The image's
// Dockerfile runs this check as the runtime user, so it also proves that user can read
// the whole application tree.
export const forbiddenExecutables = ["node", "nodejs", "tsx", "curl"];
export const forbiddenPackages = ["tsx"];

async function exists(filename) {
	try {
		await access(filename);
		return true;
	} catch {
		return false;
	}
}

async function isExecutableFile(filename) {
	try {
		const stats = await stat(filename);
		if (!stats.isFile()) return false;
		await access(filename, constants.X_OK);
		// Windows reports no execute bits and treats X_OK as existence; POSIX images need them.
		return process.platform === "win32" || (stats.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

/**
 * Walks `root`, reporting every directory or file the current user cannot read and every
 * installed package named in `names` (hoisted, nested, or in Bun's isolated `.bun` store).
 */
async function inspectTree(root, names, violations) {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch (error) {
		violations.push(`unreadable directory ${root} (${error.code ?? error.message})`);
		return;
	}
	const parent = path.basename(root);
	for (const entry of entries) {
		const filename = path.join(root, entry.name);
		if (parent === "node_modules" && names.includes(entry.name))
			violations.push(`forbidden package ${filename}`);
		// Bun's isolated store names entries `<name>@<version>`.
		if (parent === ".bun" && names.some((name) => entry.name.startsWith(`${name}@`)))
			violations.push(`forbidden package ${filename}`);
		if (entry.isDirectory()) {
			await inspectTree(filename, names, violations);
		} else if (entry.isFile()) {
			try {
				await access(filename, constants.R_OK);
			} catch {
				violations.push(`unreadable file ${filename}`);
			}
		}
	}
}

/** Returns every violation of the Bun runtime image contract; empty when the image complies. */
export async function verifyRuntimeImage({
	root = "/app",
	searchPath = process.env.PATH ?? "",
	tini = "/usr/bin/tini",
} = {}) {
	const violations = [];
	if (!(await isExecutableFile(tini))) violations.push(`missing or non-executable ${tini}`);
	for (const directory of searchPath.split(path.delimiter).filter(Boolean)) {
		for (const name of forbiddenExecutables) {
			const filename = path.join(directory, name);
			if (await exists(filename)) violations.push(`forbidden executable ${filename}`);
		}
	}
	let rootStats;
	try {
		rootStats = await stat(root);
	} catch (error) {
		violations.push(`missing application tree ${root} (${error.code ?? error.message})`);
	}
	if (rootStats && !rootStats.isDirectory()) violations.push(`application tree ${root} is not a directory`);
	else if (rootStats) await inspectTree(root, forbiddenPackages, violations);
	return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const violations = await verifyRuntimeImage({ root: process.argv[2] ?? "/app" });
	if (violations.length > 0) {
		console.error(["Runtime image violates the Bun image contract:", ...violations].join("\n- "));
		process.exit(1);
	}
	console.log("Runtime image verified: tini executable, application tree readable; no node, tsx or curl.");
}
