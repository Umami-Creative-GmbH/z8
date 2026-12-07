/**
 * Approval Audit Logger
 *
 * Logs all approval state transitions to the audit log table.
 */

import { Context, Effect, Layer } from "effect";
import { auditLog } from "@/db/schema";
import type { AuditAction } from "@/lib/audit-logger";
import type { AnyAppError } from "@/lib/effect/errors";
import { DatabaseService } from "@/lib/effect/services/database.service";
import type { ApprovalStatus, ApprovalType } from "../domain/types";
import type { ApprovalDbService } from "../server/types";

// ============================================
// TYPES
// ============================================

export type ApprovalAuditAction =
	| "approve"
	| "reject"
	| "escalate"
	| "bulk_approve"
	| "bulk_reject"
	| "cancel"
	/** A travel expense report returned for changes (#603); not a rejection. */
	| "return";

export interface ApprovalAuditEntry {
	organizationId: string;
	approvalId: string;
	approvalType: ApprovalType;
	entityId: string;
	action: ApprovalAuditAction;
	performedBy: string;
	previousStatus: ApprovalStatus;
	newStatus: ApprovalStatus;
	reason?: string;
	metadata?: Record<string, unknown>;
	ipAddress?: string;
	userAgent?: string;
}

export interface ApprovalPolicyAuditEvent {
	organizationId: string;
	eventName: Extract<`${AuditAction}`, `approval_chain.${string}` | `approval_policy.${string}`>;
	policyId?: string;
	chainId?: string;
	stageId?: string;
	entityType: ApprovalType;
	entityId: string;
	actorUserId: string;
	actorEmployeeId?: string;
	previousStatus?: string;
	newStatus?: string;
	reason?: string;
	createdAt: Date;
}

// ============================================
// SERVICE DEFINITION
// ============================================

export class ApprovalAuditLogger extends Context.Service<
	ApprovalAuditLogger,
	{
		/**
		 * Log an approval action.
		 */
		readonly log: (entry: ApprovalAuditEntry) => Effect.Effect<void, AnyAppError, never>;

		/**
		 * Log multiple actions in batch (for bulk operations).
		 */
		readonly logBatch: (entries: ApprovalAuditEntry[]) => Effect.Effect<void, AnyAppError, never>;
	}
>()("ApprovalAuditLogger") {}

function normalizeEntry(entry: ApprovalAuditEntry) {
	const bulkOperation = entry.action === "bulk_approve" || entry.action === "bulk_reject";
	const action =
		entry.action === "bulk_approve"
			? "approve"
			: entry.action === "bulk_reject"
				? "reject"
				: entry.action;
	const metadata = {
		...(entry.metadata ?? {}),
		...(bulkOperation ? { bulkOperation: true } : {}),
	};

	return {
		organizationId: entry.organizationId,
		entityType: "approval_request" as const,
		entityId: entry.approvalId,
		action,
		performedBy: entry.performedBy,
		changes: JSON.stringify({
			from: entry.previousStatus,
			to: entry.newStatus,
			approvalType: entry.approvalType,
			targetEntityId: entry.entityId,
			...(entry.reason && { reason: entry.reason }),
		}),
		metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null,
		ipAddress: entry.ipAddress || null,
		userAgent: entry.userAgent || null,
		timestamp: new Date(),
	};
}

function normalizePolicyEvent(event: ApprovalPolicyAuditEvent) {
	return {
		organizationId: event.organizationId,
		entityType: event.entityType,
		entityId: event.entityId,
		action: event.eventName,
		performedBy: event.actorUserId,
		employeeId: event.actorEmployeeId ?? null,
		changes:
			event.previousStatus || event.newStatus
				? JSON.stringify({ from: event.previousStatus ?? null, to: event.newStatus ?? null })
				: null,
		metadata: JSON.stringify({
			eventName: event.eventName,
			...(event.policyId ? { policyId: event.policyId } : {}),
			...(event.chainId ? { chainId: event.chainId } : {}),
			...(event.stageId ? { stageId: event.stageId } : {}),
			...(event.reason ? { reason: event.reason } : {}),
		}),
		ipAddress: null,
		userAgent: null,
		timestamp: event.createdAt,
	};
}

export function logApprovalPolicyEvent(
	dbService: ApprovalDbService,
	event: ApprovalPolicyAuditEvent,
): Effect.Effect<void, AnyAppError, never> {
	return dbService.query("logApprovalPolicyEvent", async () => {
		const relationalQuery = (dbService.db as { query?: Record<string, unknown> }).query;
		if (!relationalQuery || !("auditLog" in relationalQuery)) {
			return;
		}

		await dbService.db.insert(auditLog).values(normalizePolicyEvent(event));
	});
}

export function createApprovalAuditLogger(dbService: ApprovalDbService) {
	const logSingle = (entry: ApprovalAuditEntry) =>
		dbService.query("logApprovalAudit", async () => {
			await dbService.db.insert(auditLog).values(normalizeEntry(entry));
		});

	return ApprovalAuditLogger.of({
		log: (entry) => logSingle(entry),

		logBatch: (entries) =>
			Effect.gen(function* () {
				if (entries.length === 0) return;

				yield* dbService.query("logApprovalAuditBatch", async () => {
					await dbService.db.insert(auditLog).values(entries.map(normalizeEntry));
				});
			}),
	});
}

/**
 * The return owner closes the request through the shared legacy reject
 * mutation (#603); its audit entry records a return, never a rejection.
 */
export function createApprovalReturnAuditLogger(dbService: ApprovalDbService) {
	const base = createApprovalAuditLogger(dbService);
	const asReturn = (entry: ApprovalAuditEntry): ApprovalAuditEntry =>
		entry.action === "reject"
			? { ...entry, action: "return", metadata: { ...entry.metadata, disposition: "returned" } }
			: entry;
	return ApprovalAuditLogger.of({
		log: (entry) => base.log(asReturn(entry)),
		logBatch: (entries) => base.logBatch(entries.map(asReturn)),
	});
}

// ============================================
// LIVE IMPLEMENTATION
// ============================================

export const ApprovalAuditLoggerLive = Layer.effect(
	ApprovalAuditLogger,
	Effect.gen(function* () {
		const dbService = yield* DatabaseService;

		return createApprovalAuditLogger(dbService);
	}),
);
