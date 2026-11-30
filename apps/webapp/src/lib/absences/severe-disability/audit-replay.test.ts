import { describe, expect, it } from "vitest";
import { undoNewestFirst } from "./audit-replay";

type Change = { id: string; key: string; at: number; before: number; after: number };

/** Replays `changes` back from `current` per key, picking among ties the change that made it. */
function replay(current: Record<string, number>, changes: readonly Change[]) {
	const state = { ...current };
	undoNewestFirst(changes, {
		key: (change) => change.key,
		at: (change) => change.at,
		pick: (ties) => ties.find((change) => change.after === state[change.key]) ?? ties[0],
		undo: (change) => {
			state[change.key] = change.before;
		},
	});
	return state;
}

describe("undoNewestFirst", () => {
	it("undoes changes of one key sharing a timestamp in the order they happened", () => {
		// 1 → 2 → 3 → 4 → 5, all in the same millisecond, listed in every order.
		const chain: Change[] = [1, 2, 3, 4].map((before, index) => ({
			id: `c${index}`,
			key: "p",
			at: 1000,
			before,
			after: before + 1,
		}));
		const orders = [chain, chain.toReversed(), [chain[2], chain[0], chain[3], chain[1]]];
		for (const order of orders) expect(replay({ p: 5 }, order)).toEqual({ p: 1 });
	});

	it("keeps the newest-first order across timestamps and keys", () => {
		const changes: Change[] = [
			{ id: "a", key: "p", at: 1, before: 1, after: 2 },
			{ id: "b", key: "p", at: 2, before: 2, after: 3 },
			{ id: "c", key: "q", at: 2, before: 7, after: 8 },
		];
		expect(replay({ p: 3, q: 8 }, changes)).toEqual({ p: 1, q: 7 });
	});
});
