import { setImmediate as nextTurn } from "node:timers/promises";

/** Judging waits on nothing: after this long other work of the process gets its turn. */
const MILLISECONDS_PER_TURN = 50;

/** Each item, letting other work of the process have its turn between two of them. */
export async function* inTurns<T>(items: Iterable<T>): AsyncGenerator<T> {
	let since = performance.now();
	for (const item of items) {
		yield item;
		if (performance.now() - since < MILLISECONDS_PER_TURN) continue;
		await nextTurn();
		since = performance.now();
	}
}
