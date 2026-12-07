import type { AuditRecord } from "@/lib/audit-trail";

export { auditedTransaction } from "@/lib/audit/audited-transaction";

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
