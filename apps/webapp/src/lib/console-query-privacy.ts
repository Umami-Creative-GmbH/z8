import { inspect } from "node:util";
import { withoutBoundValues } from "./query-error-privacy";

const INSTALLED = Symbol.for("z8.console-query-privacy");

/**
 * Bun's console prints a copied error as an empty `Error {}`, because it reads the message and
 * stack of native errors only. `inspect` reads the copy's own fields, on Bun and Node.
 */
function printable(value: unknown): unknown {
	const safe = withoutBoundValues(value);
	return safe === value || typeof safe === "string" ? safe : inspect(safe);
}

/**
 * Makes `console.error` and `console.warn` drop the values a failed query bound (#2355). Next
 * prints uncaught errors there and offers no way to change what it prints; libraries and older
 * routes print theirs there as well.
 */
export function installConsoleQueryPrivacy(): void {
	if (Object.hasOwn(console, INSTALLED)) return;
	Object.defineProperty(console, INSTALLED, { value: true });
	for (const method of ["error", "warn"] as const) {
		const print = console[method];
		console[method] = (...data: unknown[]) => print.apply(console, data.map(printable));
	}
}
