import { ne } from "drizzle-orm";
import { auditLog } from "@/db/schema";
import { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } from "./audit-entity";

/**
 * The condition every `audit_log` reader adds that sends entries out of Z8 or shows them outside
 * the permission-checked audit log (#2138): scheduled audit reports, the organization's data
 * export, the audit pack and the works council feed never hold the severe disability record's
 * entries, whoever runs them. The status is not exported to reports or integrations.
 */
export function withoutSevereDisabilityAuditEntries() {
	return ne(auditLog.entityType, SEVERE_DISABILITY_AUDIT_ENTITY_TYPE);
}
