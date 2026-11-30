import { describe, expect, it } from "vitest";
import { undoBySequence } from "./audit-replay";

/** Every ordering of `items`. */
function permutations<T>(items: readonly T[]): T[][] {
	if (items.length <= 1) return [[...items]];
	return items.flatMap((item, index) =>
		permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
			item,
			...rest,
		]),
	);
}

type Statement = { employee: string; sequence: number | null; previous: number };

/** Already granted days as they stood before `statements`, from `current`. */
function replayDays(current: number, statements: readonly Statement[]) {
	let days = current;
	const result = undoBySequence(statements, {
		employee: (statement) => statement.employee,
		sequence: (statement) => statement.sequence,
		undo: (statement) => {
			days = statement.previous;
		},
	});
	return { days, ambiguous: result.ambiguous };
}

/** The statements of a chain of values, numbered in the order they were written. */
function chain(values: readonly number[]): Statement[] {
	return values
		.slice(1)
		.map((_, index) => ({ employee: "e", sequence: index + 1, previous: values[index] }));
}

describe("undoBySequence", () => {
	it.each([[[0, 2, 1, 2]], [[0, 2, 3, 2]]])(
		"undoes already granted statements %j in sequence, in every row order",
		(values) => {
			for (const order of permutations(chain(values)))
				expect(replayDays(values.at(-1) ?? 0, order)).toEqual({ days: 0, ambiguous: new Set() });
		},
	);

	type PeriodWrite = {
		employee: string;
		sequence: number;
		action: "recorded" | "changed" | "removed";
		before?: string;
		dates?: string;
	};

	/** The period's dates before `writes`, from `current` (undefined when absent). */
	function replayPeriod(current: string | undefined, writes: readonly PeriodWrite[]) {
		let state = current;
		undoBySequence(writes, {
			employee: (write) => write.employee,
			sequence: (write) => write.sequence,
			undo: (write) => {
				if (write.action === "recorded") state = undefined;
				else if (write.action === "changed") state = write.before;
				else state = write.dates;
			},
		});
		return state;
	}

	it("undoes a period changed A → B → C → B back to A, in every row order", () => {
		const writes: PeriodWrite[] = [
			{ employee: "e", sequence: 2, action: "changed", before: "A" },
			{ employee: "e", sequence: 3, action: "changed", before: "B" },
			{ employee: "e", sequence: 4, action: "changed", before: "C" },
		];
		for (const order of permutations(writes)) expect(replayPeriod("B", order)).toBe("A");
	});

	it("undoes a recorded, changed and removed period's lifecycle, in every row order", () => {
		const writes: PeriodWrite[] = [
			{ employee: "e", sequence: 1, action: "recorded" },
			{ employee: "e", sequence: 2, action: "changed", before: "A" },
			{ employee: "e", sequence: 3, action: "removed", dates: "B" },
		];
		for (const order of permutations(writes))
			expect(replayPeriod(undefined, order)).toBeUndefined();
		// Only the removal after the cutoff: the period comes back with its last dates.
		expect(replayPeriod(undefined, [writes[2]])).toBe("B");
	});

	it("fails closed on a missing or shared sequence, per employee", () => {
		const shared = [
			{ employee: "e", sequence: 1, previous: 0 },
			{ employee: "e", sequence: 1, previous: 2 },
		];
		expect(replayDays(1, shared).ambiguous).toEqual(new Set(["e"]));
		expect(replayDays(1, [{ employee: "e", sequence: null, previous: 0 }]).ambiguous).toEqual(
			new Set(["e"]),
		);
		// Another employee's writes still replay.
		const mixed = [...shared, { employee: "f", sequence: 5, previous: 3 }];
		const { ambiguous } = undoBySequence(mixed, {
			employee: (statement) => statement.employee,
			sequence: (statement) => statement.sequence,
			undo: () => {},
		});
		expect(ambiguous).toEqual(new Set(["e"]));
	});
});
