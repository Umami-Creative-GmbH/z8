/**
 * The one way protection records, willingness events and exceptions (#2119, #2121) are written: in a
 * transaction of their own that waits for shifts of the employee just going live
 * (`protection-lock.ts`) and commits with its audit entry or not at all. A failed query names no
 * value it bound (`value-free-failure.ts`). Only `retention.ts` deletes them, under the same lock.
 */
import type { AuditAction } from "@/lib/audit-logger";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { NotFoundError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { lockProtectionRecordsForWrite } from "./protection-lock";
import { withoutBoundValues } from "./value-free-failure";

type Transaction = Parameters<Parameters<DatabaseClient["transaction"]>[0]>[0];

export interface RecordWrite {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly actorUserId: string;
}

/** Runs `write` with the lock held: it reads and writes what no shift going live still judges. */
export async function inRecordWriteTransaction<T>(
	operation: string,
	db: Pick<DatabaseClient, "transaction">,
	scope: RecordWrite,
	write: (tx: Transaction, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	return withoutBoundValues(operation, () =>
		withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				await lockProtectionRecordsForWrite(tx, scope);
				return write(tx, audit);
			}),
		),
	);
}

/** What a write answers whose record is not the employee's, or not active any more. */
export function recordNotFound(recordId: string): NotFoundError {
	return new NotFoundError({
		message: "Record not found",
		entityType: "statutory_context",
		entityId: recordId,
	});
}

/** No employee, dates, kind or reason: only who did what to which record or event. */
export function auditEntry(
	action:
		| AuditAction.STATUTORY_PROTECTION_RECORD_CREATED
		| AuditAction.STATUTORY_PROTECTION_RECORD_VOIDED
		| AuditAction.STATUTORY_PROTECTION_DECLARATION_RECORDED
		| AuditAction.STATUTORY_PROTECTION_REVOCATION_RECORDED
		| AuditAction.STATUTORY_PROTECTION_EXCEPTION_RECORDED
		| AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDED
		| AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDING_WITHDRAWN
		| AuditAction.STATUTORY_PROTECTION_EXCEPTION_VOIDED,
	write: RecordWrite,
	id: string,
) {
	return {
		organizationId: write.organizationId,
		action,
		actorUserId: write.actorUserId,
		targetType: "statutory_context" as const,
		targetId: id,
	};
}
