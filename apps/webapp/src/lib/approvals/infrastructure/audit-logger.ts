/**
 * Approval Audit Logger
 *
 * Logs all approval state transitions to the audit log table.
 */

import { Context, Effect, Layer } from "effect";
import { recordAuditEntries, recordAuditEntry } from "@/lib/audit/effect";
import { type AuditRecord, type AuditVerbRecord, unforwardedAuditTrail } from "@/lib/audit/trail";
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

function normalizeEntry(entry: ApprovalAuditEntry): AuditVerbRecord {
	const bulkOperation = entry.action === "bulk_approve" || entry.action === "bulk_reject";
	const action =
		entry.action === "bulk_approve"
			? "approve"
			: entry.action === "bulk_reject"
				? "reject"
				: entry.action;
	const metadata = {
		...entry.metadata,
		...(bulkOperation ? { bulkOperation: true } : {}),
	};

	return {
		organizationId: entry.organizationId,
		targetType: "approval_request",
		targetId: entry.approvalId,
		action,
		actorUserId: entry.performedBy,
		changes: {
			from: entry.previousStatus,
			to: entry.newStatus,
			approvalType: entry.approvalType,
			targetEntityId: entry.entityId,
			...(entry.reason && { reason: entry.reason }),
		},
		metadata: Object.keys(metadata).length > 0 ? metadata : null,
		ipAddress: entry.ipAddress || null,
		userAgent: entry.userAgent || null,
	};
}

function normalizePolicyEvent(event: ApprovalPolicyAuditEvent): AuditRecord {
	return {
		organizationId: event.organizationId,
		targetType: event.entityType,
		targetId: event.entityId,
		action: event.eventName,
		actorUserId: event.actorUserId,
		employeeId: event.actorEmployeeId ?? null,
		changes:
			event.previousStatus || event.newStatus
				? { from: event.previousStatus ?? null, to: event.newStatus ?? null }
				: null,
		metadata: {
			eventName: event.eventName,
			...(event.policyId ? { policyId: event.policyId } : {}),
			...(event.chainId ? { chainId: event.chainId } : {}),
			...(event.stageId ? { stageId: event.stageId } : {}),
			...(event.reason ? { reason: event.reason } : {}),
		},
		timestamp: event.createdAt,
	};
}

/**
 * Records a chain or policy event in the caller's transaction. Always writes: an entry that cannot
 * be stored, also one whose stored chain names an entity type that must not name the employee,
 * fails the decision it belongs to.
 */
export function logApprovalPolicyEvent(
	dbService: ApprovalDbService,
	event: ApprovalPolicyAuditEvent,
): Effect.Effect<void, AnyAppError, never> {
	return recordAuditEntry(
		dbService,
		unforwardedAuditTrail(),
		"logApprovalPolicyEvent",
		normalizePolicyEvent(event),
	).pipe(Effect.asVoid);
}

export function createApprovalAuditLogger(dbService: ApprovalDbService) {
	return ApprovalAuditLogger.of({
		log: (entry) =>
			recordAuditEntry(
				dbService,
				unforwardedAuditTrail(),
				"logApprovalAudit",
				normalizeEntry(entry),
			).pipe(Effect.asVoid),

		logBatch: (entries) =>
			entries.length === 0
				? Effect.void
				: recordAuditEntries(
						dbService,
						unforwardedAuditTrail(),
						"logApprovalAuditBatch",
						entries.map(normalizeEntry),
					).pipe(Effect.asVoid),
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
