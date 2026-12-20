// The performance host scripts stay on Node 26; they start the app's package scripts
// and binaries through Bun. Z8_BUN_BIN selects a specific Bun build, such as a pinned
// install outside PATH.
export function bunBin(env = process.env) {
	return env.Z8_BUN_BIN || "bun";
}

/** `args` are Bun CLI arguments, for example `["run", "build"]` or `["x", "tsx", file]`. */
export function bunInvocation(args, env = process.env) {
	return { file: bunBin(env), args: [...args] };
}
