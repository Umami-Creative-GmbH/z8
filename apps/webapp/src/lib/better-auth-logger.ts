import type { BetterAuthOptions } from "better-auth";
import { createLogger } from "./logger";

const logger = createLogger("BetterAuth");

/**
 * Better Auth's log, through the app logger. Its own goes to the console with the raw error, and
 * a failed session insert binds the client's IP and user agent (#2355). No `level` is set: with
 * one, Better Auth also logs every refused request.
 */
export const betterAuthLogger = {
	log(level, message, ...args: unknown[]) {
		const error = args.find((arg) => arg instanceof Error);
		const details = args.filter((arg) => arg !== error);
		logger[level](
			{ ...(error ? { error } : {}), ...(details.length > 0 ? { details } : {}) },
			message || "Better Auth request failed",
		);
	},
} satisfies BetterAuthOptions["logger"];
