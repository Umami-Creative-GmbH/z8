import type { Effect } from "effect";
import type { AuditInsertClient, AuditRecord, AuditTrail, AuditVerbRecord } from "./trail";

/** The caller's `DatabaseService`, bound to its transaction where it has one. */
interface AuditDatabaseService<E> {
	db: AuditInsertClient;
	query: <T>(name: string, fn: () => Promise<T>) => Effect.Effect<T, E>;
}

/** `AuditTrail.record` as an effect, on the caller's `DatabaseService`. */
export function recordAuditEntry<E>(
	dbService: AuditDatabaseService<E>,
	audit: AuditTrail,
	name: string,
	entry: AuditRecord | AuditVerbRecord,
): Effect.Effect<string, E> {
	return dbService.query(name, () => audit.record(dbService.db, entry));
}

/** `AuditTrail.recordBatch` as an effect, on the caller's `DatabaseService`. */
export function recordAuditEntries<E>(
	dbService: AuditDatabaseService<E>,
	audit: AuditTrail,
	name: string,
	entries: readonly (AuditRecord | AuditVerbRecord)[],
): Effect.Effect<string[], E> {
	return dbService.query(name, () => audit.recordBatch(dbService.db, entries));
}
