import { and, eq, gte, lte } from "drizzle-orm";
import { auditLog, type db as appDb } from "@/db";
import { withoutSevereDisabilityAuditEntries } from "@/lib/absences/severe-disability/audit-filter";

/**
 * The organization's audit entries in an audit pack's period, for its timeline. Never the severe
 * disability record's entries: the pack goes to auditors outside Z8 (#2138).
 */
export function loadAuditPackAuditEvents(
	database: Pick<typeof appDb, "query">,
	input: { organizationId: string; start: Date; end: Date },
): Promise<Array<{ id: string; timestamp: Date }>> {
	return database.query.auditLog.findMany({
		where: and(
			eq(auditLog.organizationId, input.organizationId),
			gte(auditLog.timestamp, input.start),
			lte(auditLog.timestamp, input.end),
			withoutSevereDisabilityAuditEntries(),
		),
		columns: {
			id: true,
			timestamp: true,
		},
	});
}
