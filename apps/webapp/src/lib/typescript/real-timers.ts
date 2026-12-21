import * as nodeTimers from "node:timers";

/*
 * TypeScript 7's asynchronous client schedules its message handling on the global timers.
 * With fake timers in place it waits forever. The `node:timers` exports are the reference:
 * on Node and Bun they are the very functions the globals start as, and fake timers (Vitest's
 * @sinonjs/fake-timers) replace only the globals, never these exports. Comparing against them
 * holds however late or early this module was first imported, and it also catches timers
 * replaced by hand, which carry no fake-timer marker.
 */

/** Rejects when the global timers are not the real ones the TypeScript client needs. */
export function assertRealTimers(user: string): void {
	if (
		globalThis.setTimeout !== nodeTimers.setTimeout ||
		globalThis.setImmediate !== nodeTimers.setImmediate ||
		globalThis.clearTimeout !== nodeTimers.clearTimeout
	) {
		throw new Error(
			`${user} needs real timers: its TypeScript client would wait on fake ones forever`,
		);
	}
}

/**
 * Settles with `work`, or rejects with `message` once `timeoutMs` passed on a real timer that
 * neither fake timers nor a replaced global can stop. The timer does not keep the process alive.
 */
export function withRealDeadline<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
	let timer: ReturnType<typeof nodeTimers.setTimeout> | undefined;
	const deadline = new Promise<never>((_resolve, reject) => {
		timer = nodeTimers.setTimeout(() => reject(new Error(message)), timeoutMs);
		timer.unref?.();
	});
	return Promise.race([work, deadline]).finally(() => nodeTimers.clearTimeout(timer));
}
