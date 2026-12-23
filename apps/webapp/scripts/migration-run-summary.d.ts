import type { BoundaryMigrationRunResult } from "./boundary-migration-engine.js";

export function formatCustomMigrateCommandSummary(): string;
export function formatMigrationRunSummary(result: BoundaryMigrationRunResult): string;
