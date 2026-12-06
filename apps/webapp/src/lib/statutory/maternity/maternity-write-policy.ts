/**
 * The maternity write policy of the documenting command (#2217): documenting a Sunday and holiday
 * or an evening exception is a write of protection data, so it goes through `record-write.ts` like
 * every other one. In its own transaction, under the advisory lock a shift going live waits for, it
 * checks that the employee is the organization's, then reads the timezone and takes "now": after the
 * lock, so every publication and ending before it is judged. A failed query names no value it bound
 * (`value-free-failure.ts`), and the refusal of an employee outside the organization names none. The opaque audit entry is written in the same transaction, only for a
 * row the acknowledgement created: a retry records nothing new and audits nothing, and a failed audit
 * write takes the acknowledgement back.
 */
import { AuditAction } from "@/lib/audit-logger";
import type { AuditTrail } from "@/lib/audit-trail";
import { dateFromInstant, instantFromDate, systemClock } from "@/lib/datetime/temporal-core";
import { NotFoundError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type {
	DocumentationContext,
	DocumentationWritePolicy,
	EmployeeTarget,
} from "../documenting/write-policy";
import { loadEmployeeInOrganization } from "../employee-scope";
import { auditEntry, inRecordWriteTransaction } from "./record-write";

/** What documenting a maternity exception runs on: the transaction, and its audit trail. */
export interface MaternityDocumentationContext<Target> extends DocumentationContext<Target> {
	readonly audit: AuditTrail;
}

export type MaternityDocumentationWritePolicy<Target extends EmployeeTarget> =
	DocumentationWritePolicy<
		Pick<DatabaseClient, "transaction">,
		Target,
		Target,
		MaternityDocumentationContext<Target>
	>;

/**
 * `loadEmployeeInOrganization`, its refusal naming no employee: that an exception was documented for
 * someone is itself confidential, and the refusal passes `withoutBoundValues` as it is.
 */
async function loadEmployeeNamingNone(
	tx: Pick<DatabaseClient, "select">,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<void> {
	try {
		await loadEmployeeInOrganization(tx, scope);
	} catch (error) {
		if (!(error instanceof NotFoundError)) throw error;
		throw new NotFoundError({ message: error.message, entityType: error.entityType });
	}
}

/**
 * `operation` names the write in the value-free failure's log line. The request's "now" is not
 * used: the policy takes its own after the lock.
 */
export function maternityWritePolicy<Target extends EmployeeTarget>(
	operation: string,
): MaternityDocumentationWritePolicy<Target> {
	return {
		run(db, scope, target, body) {
			const { organizationId, actorUserId } = scope;
			const { employeeId } = target;
			return inRecordWriteTransaction(
				operation,
				db,
				{ organizationId, employeeId, actorUserId },
				async (tx, audit) => {
					await loadEmployeeNamingNone(tx, { organizationId, employeeId });
					const timezone = await loadOrganizationTimezone(tx, organizationId);
					// After the lock: later than every publication and ending before it.
					const now = instantFromDate(dateFromInstant(systemClock.nowInstant()));
					return body({
						db: tx,
						organizationId,
						actorUserId,
						now,
						timezone: async () => timezone,
						target,
						audit,
					});
				},
			);
		},
		async afterRecord(ctx, record, created) {
			if (!created) return;
			await ctx.audit.record(
				ctx.db,
				auditEntry(
					AuditAction.STATUTORY_PROTECTION_EXCEPTION_RECORDED,
					{
						organizationId: ctx.organizationId,
						employeeId: ctx.target.employeeId,
						actorUserId: ctx.actorUserId,
					},
					record.id,
				),
			);
		},
	};
}
