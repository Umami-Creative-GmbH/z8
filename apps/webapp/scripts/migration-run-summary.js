// Pure formatting for the one-line summary `migrate-with-lock.js` prints after
// every run. No Node-only APIs, so it survives the Bun entrypoint and a
// `bun compile` bundle unchanged. Never pass connection strings, credentials,
// commands or row data in here: only stage ids, journal tags and counts.

const MAX_LISTED_MIGRATIONS = 10;

function plural(count, noun) {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function formatMigrationList(tags) {
	const listed = tags.slice(0, MAX_LISTED_MIGRATIONS);
	const hidden = tags.length - listed.length;
	return hidden > 0 ? [...listed, `+${hidden} more`].join(", ") : listed.join(", ");
}

function formatIndexActions(indexActions) {
	const counts = new Map();
	for (const { action } of indexActions) {
		counts.set(action, (counts.get(action) ?? 0) + 1);
	}
	if (counts.size === 0) return "none";
	return [...counts].map(([action, count]) => `${count} ${action}`).join(", ");
}

// Sums the Phase 1 backfill steps or the pre-clean passes; both are `BackfillStepStats[]`.
function backfillTotals(backfillStats) {
	let rows = 0;
	let chunks = 0;
	for (const step of backfillStats ?? []) {
		rows += step.totalProcessed;
		chunks += step.chunks;
	}
	return { rows, chunks };
}

function formatBackfill(backfillStats) {
	if (!backfillStats || backfillStats.length === 0) return "none";
	const { rows, chunks } = backfillTotals(backfillStats);
	return `${plural(rows, "row")} in ${plural(chunks, "chunk")}`;
}

// The switch an operator sets to let the next run past each drain gate.
const GATE_SWITCHES = {
	drain_gate_1: "DB_ALLOW_CONTRACT_CONSTRAINTS",
	drain_gate_2: "DB_ALLOW_POLICY_V1_SEAL",
};

function formatGate(stoppedAtGate) {
	if (!stoppedAtGate) return "none";
	const gateSwitch = GATE_SWITCHES[stoppedAtGate];
	return gateSwitch ? `${stoppedAtGate} (${gateSwitch} is not 'true')` : stoppedAtGate;
}

/**
 * One line for a run that used `DRIZZLE_MIGRATE_COMMAND`. The command itself is
 * never echoed: it may carry a connection string.
 */
export function formatCustomMigrateCommandSummary() {
	return "[migration] custom command (DRIZZLE_MIGRATE_COMMAND) completed; boundary engine skipped";
}

/**
 * One line describing a boundary engine run, from its `BoundaryMigrationRunResult`.
 */
export function formatMigrationRunSummary(result) {
	const {
		appliedStages,
		appliedMigrations,
		indexActions,
		backfillStats,
		preCleanStats,
		stoppedAtGate,
	} = result;

	if (
		appliedMigrations.length === 0 &&
		indexActions.length === 0 &&
		!stoppedAtGate &&
		backfillTotals(backfillStats).rows === 0 &&
		backfillTotals(preCleanStats).rows === 0
	) {
		return "[migration] boundary engine: up to date, 0 migrations applied";
	}

	const applied =
		appliedMigrations.length === 0
			? "applied 0 migrations"
			: `applied ${plural(appliedMigrations.length, "migration")} (${formatMigrationList(appliedMigrations)}) in ${plural(appliedStages.length, "stage")} (${appliedStages.join(", ")})`;

	return `[migration] boundary engine: ${applied}; indexes: ${formatIndexActions(indexActions)}; backfill: ${formatBackfill(backfillStats)}; pre-clean: ${formatBackfill(preCleanStats)}; stopped at gate: ${formatGate(stoppedAtGate)}`;
}
