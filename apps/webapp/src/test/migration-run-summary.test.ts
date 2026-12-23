import { describe, expect, it } from "vitest";
import {
	formatCustomMigrateCommandSummary,
	formatMigrationRunSummary,
} from "../../scripts/migration-run-summary.js";

describe("formatCustomMigrateCommandSummary", () => {
	it("says the custom command ran and the boundary engine was skipped, without echoing the command", () => {
		const summary = formatCustomMigrateCommandSummary();

		expect(summary).toBe(
			"[migration] custom command (DRIZZLE_MIGRATE_COMMAND) completed; boundary engine skipped",
		);
	});
});

describe("formatMigrationRunSummary", () => {
	it("says the database is up to date when the boundary engine applied nothing", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: [],
				appliedMigrations: [],
				indexActions: [],
				backfillStats: null,
				preCleanStats: [],
				stoppedAtGate: null,
			}),
		).toBe("[migration] boundary engine: up to date, 0 migrations applied");
	});

	it("lists applied migrations and stages and summarises index actions and backfill counts", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: ["phase2_0326", "post_0327"],
				appliedMigrations: ["0326_seal_prep", "0331_alpha", "0332_beta"],
				indexActions: [
					{ action: "created", indexName: "a_idx" },
					{ action: "reused", indexName: "b_idx" },
					{ action: "created", indexName: "c_idx" },
				],
				backfillStats: [
					{ step: "policy_versions", chunks: 2, totalProcessed: 1500 },
					{ step: "terms", chunks: 1, totalProcessed: 20 },
				],
				preCleanStats: [],
				stoppedAtGate: null,
			}),
		).toBe(
			"[migration] boundary engine: applied 3 migrations (0326_seal_prep, 0331_alpha, 0332_beta) in 2 stages (phase2_0326, post_0327); indexes: 2 created, 1 reused; backfill: 1520 rows in 3 chunks; pre-clean: none; stopped at gate: none",
		);
	});

	it("names the drain gate and the switch that opens it when the run stops at a gate", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: [],
				appliedMigrations: [],
				indexActions: [],
				backfillStats: [{ step: "policy_versions", chunks: 0, totalProcessed: 0 }],
				preCleanStats: [],
				stoppedAtGate: "drain_gate_1",
			}),
		).toBe(
			"[migration] boundary engine: applied 0 migrations; indexes: none; backfill: 0 rows in 0 chunks; pre-clean: none; stopped at gate: drain_gate_1 (DB_ALLOW_CONTRACT_CONSTRAINTS is not 'true')",
		);
		expect(
			formatMigrationRunSummary({
				appliedStages: ["phase2_0324", "phase2_0325", "phase2_0326"],
				appliedMigrations: ["0324_a", "0325_b", "0326_c"],
				indexActions: [{ action: "rebuilt", indexName: "a_idx" }],
				backfillStats: null,
				preCleanStats: [{ step: "pre_0324_policy_delta", chunks: 1, totalProcessed: 3 }],
				stoppedAtGate: "drain_gate_2",
			}),
		).toBe(
			"[migration] boundary engine: applied 3 migrations (0324_a, 0325_b, 0326_c) in 3 stages (phase2_0324, phase2_0325, phase2_0326); indexes: 1 rebuilt; backfill: none; pre-clean: 3 rows in 1 chunk; stopped at gate: drain_gate_2 (DB_ALLOW_POLICY_V1_SEAL is not 'true')",
		);
	});

	it("counts the pre-clean passes separately from the Phase 1 backfill", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: ["phase2_0322", "phase2_0323"],
				appliedMigrations: ["0322_a", "0323_b"],
				indexActions: [],
				backfillStats: null,
				preCleanStats: [
					{ step: "pre_0322_assignment", chunks: 2, totalProcessed: 700 },
					{ step: "pre_0323_terms", chunks: 1, totalProcessed: 1 },
				],
				stoppedAtGate: null,
			}),
		).toBe(
			"[migration] boundary engine: applied 2 migrations (0322_a, 0323_b) in 2 stages (phase2_0322, phase2_0323); indexes: none; backfill: none; pre-clean: 701 rows in 3 chunks; stopped at gate: none",
		);
	});

	it("is not up to date when a pre-clean pass rewrote rows, even with no migrations applied", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: [],
				appliedMigrations: [],
				indexActions: [],
				backfillStats: null,
				preCleanStats: [{ step: "pre_0322_assignment", chunks: 1, totalProcessed: 1 }],
				stoppedAtGate: null,
			}),
		).toBe(
			"[migration] boundary engine: applied 0 migrations; indexes: none; backfill: none; pre-clean: 1 row in 1 chunk; stopped at gate: none",
		);
	});

	it("is still up to date when the pre-clean passes ran but rewrote no rows", () => {
		expect(
			formatMigrationRunSummary({
				appliedStages: [],
				appliedMigrations: [],
				indexActions: [],
				backfillStats: null,
				preCleanStats: [{ step: "pre_0322_assignment", chunks: 0, totalProcessed: 0 }],
				stoppedAtGate: null,
			}),
		).toBe("[migration] boundary engine: up to date, 0 migrations applied");
	});

	it("caps a long migration list so a fresh database still gets one readable line", () => {
		const appliedMigrations = Array.from(
			{ length: 12 },
			(_, index) => `${String(index).padStart(4, "0")}_m`,
		);
		expect(
			formatMigrationRunSummary({
				appliedStages: ["historical_prefix_0000_0317"],
				appliedMigrations,
				indexActions: [],
				backfillStats: null,
				preCleanStats: [],
				stoppedAtGate: null,
			}),
		).toBe(
			"[migration] boundary engine: applied 12 migrations (0000_m, 0001_m, 0002_m, 0003_m, 0004_m, 0005_m, 0006_m, 0007_m, 0008_m, 0009_m, +2 more) in 1 stage (historical_prefix_0000_0317); indexes: none; backfill: none; pre-clean: none; stopped at gate: none",
		);
	});
});
