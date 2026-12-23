// The performance host scripts stay on Node 26; the System Under Test runs on Bun.
// Z8_BUN_BIN selects a specific Bun build, such as a pinned install outside PATH.
export function bunBin(env = process.env) {
	return env.Z8_BUN_BIN || "bun";
}

/** `args` are Bun CLI arguments, for example `["run", "build"]` or `bunScriptArgs(file)`. */
export function bunInvocation(args, env = process.env) {
	return { file: bunBin(env), args: [...args] };
}

// Bun loads .env files from the working directory by default; tsx and node did not, so the
// SUT never picks up a developer's .env beside the fixture's explicit environment.
const NO_ENV_FILE = "--no-env-file";

/** Run a TypeScript or JavaScript file on Bun, optionally behind a `--preload` module. */
export function bunScriptArgs(file, args = [], { preload } = {}) {
	return [NO_ENV_FILE, ...(preload ? ["--preload", preload] : []), file, ...args];
}

/** `bun --bun next start`: Next.js and every process it starts run on Bun, not a node shebang. */
export function nextStartArgs(nextBin, args = [], { preload } = {}) {
	return [NO_ENV_FILE, "--bun", ...(preload ? ["--preload", preload] : []), nextBin, "start", ...args];
}