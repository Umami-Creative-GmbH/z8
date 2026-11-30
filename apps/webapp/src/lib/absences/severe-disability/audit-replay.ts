/**
 * Undoes audited writes of the severe disability record newest first (#2141), to reconstruct the
 * record as it stood at an earlier instant. Pure.
 *
 * Every write of an employee's record carries a durable, strictly increasing sequence, assigned
 * under the record's per-employee lock (`nextRecordSequence`). Writes are undone in descending
 * sequence, never inferred from timestamps (which can tie) or values (which can repeat). The
 * replay fails closed: an employee with a write lacking a sequence, or two writes sharing one, is
 * returned as `ambiguous` and left unreplayed, so the caller treats the state as unknown instead
 * of guessing.
 */
export function undoBySequence<E>(
	events: readonly E[],
	input: {
		employee: (event: E) => string;
		sequence: (event: E) => number | null;
		undo: (event: E) => void;
	},
): { ambiguous: Set<string> } {
	const ambiguous = new Set<string>();
	for (const [employeeId, group] of Map.groupBy(events, input.employee)) {
		const sequences = group.map(input.sequence);
		if (
			sequences.some((sequence) => sequence === null) ||
			new Set(sequences).size !== sequences.length
		) {
			ambiguous.add(employeeId);
			continue;
		}
		for (const event of group.toSorted(
			(a, b) => (input.sequence(b) ?? 0) - (input.sequence(a) ?? 0),
		))
			input.undo(event);
	}
	return { ambiguous };
}
