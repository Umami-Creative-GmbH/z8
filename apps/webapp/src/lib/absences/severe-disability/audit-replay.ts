/**
 * Undoes audited writes of the severe disability record newest first (#2141), to reconstruct the
 * record as it stood at an earlier instant. Pure.
 *
 * Writes of one key (a period, or one leave year's already granted days) are serialized by the
 * record's per-employee lock, but two of them can still share an audit timestamp to the
 * millisecond, and their ids are random. So among writes with the newest timestamp, `pick` chooses
 * the one whose result is the key's current reconstructed state: the write that happened last.
 * Writes of different keys commute and are undone independently.
 */
export function undoNewestFirst<E>(
	events: readonly E[],
	input: {
		key: (event: E) => string;
		at: (event: E) => number;
		/** Of writes sharing the newest timestamp, the one that produced the current state. */
		pick: (ties: readonly E[]) => E;
		undo: (event: E) => void;
	},
): void {
	for (const group of Map.groupBy(events, input.key).values()) {
		let remaining = [...group];
		while (remaining.length) {
			const newest = Math.max(...remaining.map(input.at));
			const ties = remaining.filter((event) => input.at(event) === newest);
			const next = ties.length === 1 ? ties[0] : input.pick(ties);
			input.undo(next);
			remaining = remaining.filter((event) => event !== next);
		}
	}
}
