import type { db as appDb } from "@/db";
import { type AuditRecord, type AuditTrail, withAuditTrail } from "@/lib/audit-trail";

type Database = typeof appDb;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A transaction that audits its own change (#2210): the change and its entry commit together or
 * not at all. Notifications, jobs and file deletions belong after it.
 */
export function auditedTransaction<T>(
	database: Pick<Database, "transaction">,
	run: (tx: Transaction, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	return withAuditTrail((audit) => database.transaction((tx) => run(tx, audit)));
}

/**
 * The entry of a change to an expense report or legacy claim. `employeeId` is stored as it is
 * given: some older actions name the administrator or reviewer there (`employeeIdIsActor`).
 */
export function expenseAuditEntry(
	actor: { organizationId: string; userId: string; employeeId: string },
	action: AuditRecord["action"],
	reportId: string,
	metadata: Record<string, unknown>,
): AuditRecord {
	return {
		action,
		organizationId: actor.organizationId,
		actorUserId: actor.userId,
		employeeId: actor.employeeId,
		targetType: "approval",
		targetId: reportId,
		metadata,
	};
}
