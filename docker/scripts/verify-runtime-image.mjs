import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The Bun runtime images carry no Node.js, tsx or curl: not on PATH and not as an
// installed package, including packages a dependency pulls in transitively.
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

/** Installed package directories named `name` anywhere below `root`'s node_modules trees. */
async function findPackages(root, names, found = []) {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch {
		return found;
	}
	const insideNodeModules = path.basename(root) === "node_modules";
	for (const entry of entries) {
		const filename = path.join(root, entry.name);
		if (insideNodeModules && names.includes(entry.name)) found.push(filename);
		// Bun's isolated store names entries `<name>@<version>`.
		if (path.basename(root) === ".bun" && names.some((name) => entry.name.startsWith(`${name}@`)))
			found.push(filename);
		if (entry.isDirectory() && !entry.isSymbolicLink()) await findPackages(filename, names, found);
	}
	return found;
}

/** Returns every violation of the Bun runtime image contract; empty when the image complies. */
export async function verifyRuntimeImage({
	root = "/app",
	searchPath = process.env.PATH ?? "",
	tini = "/usr/bin/tini",
} = {}) {
	const violations = [];
	if (!(await exists(tini))) violations.push(`missing ${tini}`);
	for (const directory of searchPath.split(path.delimiter).filter(Boolean)) {
		for (const name of forbiddenExecutables) {
			const filename = path.join(directory, name);
			if (await exists(filename)) violations.push(`forbidden executable ${filename}`);
		}
	}
	for (const filename of await findPackages(root, forbiddenPackages)) {
		violations.push(`forbidden package ${filename}`);
	}
	return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const violations = await verifyRuntimeImage({ root: process.argv[2] ?? "/app" });
	if (violations.length > 0) {
		console.error(["Runtime image violates the Bun image contract:", ...violations].join("\n- "));
		process.exit(1);
	}
	console.log("Runtime image verified: tini present; no node, tsx or curl.");
}
