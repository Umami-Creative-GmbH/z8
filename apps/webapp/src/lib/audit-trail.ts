import { auditLog } from "@/db/schema";
import { auditEntityRules } from "@/lib/audit/rules/entities";
import type { AuditEntityRule } from "@/lib/audit/rules/types";
import {
	type AuditAction,
	type AuditLogEntry,
	forwardAuditToExternalService,
} from "@/lib/audit-logger";

/** Any client that can insert inside the caller's transaction. */
export type AuditInsertClient = {
	insert(table: typeof auditLog): {
		values(row: typeof auditLog.$inferInsert): PromiseLike<unknown>;
	};
};

/** One audit entry as a store records it. */
export type AuditRecord = {
	organizationId: string;
	action: AuditAction;
	actorUserId: string;
	actorEmail?: string;
	targetType: NonNullable<AuditLogEntry["targetType"]>;
	targetId: string;
	employeeId?: string | null;
	changes?: Record<string, unknown> | null;
	metadata?: Record<string, unknown> | null;
	ipAddress?: string | null;
	userAgent?: string | null;
	/**
	 * False keeps the row in `audit_log` but never hands the entry to the external audit service:
	 * for entries only a permission may see, such as the severe disability record's (#2138).
	 */
	forward?: boolean;
};

/**
 * The audit entries of one write (spec #761 kiosk, PIN, kiosk-only and
 * assigned-location stores). Each row is inserted in the write's own
 * transaction, so the row commits or rolls back with the change; the entry
 * reaches the external audit service only once that transaction committed.
 */
export class AuditTrail {
	readonly #committedLater: AuditLogEntry[] = [];

	/** Throws, so the change rolls back, when the entity type forbids the employee id it is given (#2122). */
	async record(tx: AuditInsertClient, record: AuditRecord): Promise<void> {
		const entityRule: AuditEntityRule | undefined = auditEntityRules[record.targetType];
		if (entityRule?.employeeIdForbidden && record.employeeId) {
			throw new Error(`An audit entry on ${record.targetType} must not name the employee`);
		}
		const timestamp = new Date();
		const metadata =
			record.actorEmail === undefined
				? record.metadata
				: { ...record.metadata, actorEmail: record.actorEmail };
		await tx.insert(auditLog).values({
			organizationId: record.organizationId,
			entityType: record.targetType,
			entityId: record.targetId,
			action: record.action,
			performedBy: record.actorUserId,
			employeeId: record.employeeId ?? null,
			changes: record.changes ? JSON.stringify(record.changes) : null,
			metadata: metadata ? JSON.stringify(metadata) : null,
			ipAddress: record.ipAddress ?? null,
			userAgent: record.userAgent ?? null,
			timestamp,
		});
		if (record.forward === false) return;
		this.#committedLater.push({
			action: record.action,
			actorId: record.actorUserId,
			actorEmail: record.actorEmail,
			employeeId: record.employeeId ?? undefined,
			targetId: record.targetId,
			targetType: record.targetType,
			organizationId: record.organizationId,
			changes: record.changes ?? undefined,
			metadata: record.metadata ?? undefined,
			ipAddress: record.ipAddress ?? undefined,
			userAgent: record.userAgent ?? undefined,
			timestamp,
		});
	}

	/** Hands the recorded entries to the external audit service; only after the commit. */
	forwardCommitted(): void {
		for (const entry of this.#committedLater.splice(0)) forwardAuditToExternalService(entry);
	}
}

/**
 * Runs a write whose transaction completes inside `run`, then forwards its
 * audit entries. A rejected `run` (a rolled-back transaction) forwards nothing.
 */
export async function withAuditTrail<T>(run: (audit: AuditTrail) => Promise<T>): Promise<T> {
	const audit = new AuditTrail();
	const result = await run(audit);
	audit.forwardCommitted();
	return result;
}
