import type { db as appDb } from "@/db";
import { type AuditTrail, withAuditTrail } from "./trail";

type Database = typeof appDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A transaction that audits its own change (#2210): the change and its entry commit together or
 * not at all. Notifications, jobs, file deletions and revalidation belong after it.
 */
export function auditedTransaction<T>(
	database: Pick<Database, "transaction">,
	run: (tx: Transaction, audit: AuditTrail) => Promise<T>,
	config?: Parameters<Database["transaction"]>[1],
): Promise<T> {
	return withAuditTrail((audit) => database.transaction((tx) => run(tx, audit), config));
}
