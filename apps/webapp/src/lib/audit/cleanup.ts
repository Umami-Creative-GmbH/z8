import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { auditLog, db } from "@/db";
import { createLogger } from "@/lib/logger";
import { ON_CALL_FRAME_CHANGE_ACTION } from "@/lib/statutory/on-call/frame-change-audit";
import { AUDIT_LOG_RETENTION_DAYS } from "./retention";

const logger = createLogger("AuditCleanup");

/**
 * Delete old audit logs (cleanup job).
 * Preserves durable `work_policy.retired` retirement boundaries permanently so historical
 * past-departure corrections never extend assignments past a policy retirement (F11-2 / M9), and
 * on-call frame changes of employees who still exist, so an agreement made before one is never
 * revived (#2061). Of those only what the agreement reads (id and days) stays: no other audit entry
 * records the frames, so they are dropped only at the retention limit. Deleting an employee detaches
 * their entries, which then expire like any other.
 */
export async function deleteOldAuditLogs(
	olderThanDays: number = AUDIT_LOG_RETENTION_DAYS,
): Promise<number> {
	try {
		const cutoffDate = DateTime.utc().minus({ days: olderThanDays }).toJSDate();

		await db
			.update(auditLog)
			.set({ changes: null })
			.where(
				and(
					lt(auditLog.timestamp, cutoffDate),
					eq(auditLog.action, ON_CALL_FRAME_CHANGE_ACTION),
					isNotNull(auditLog.changes),
				),
			);

		const result = await db
			.delete(auditLog)
			.where(
				sql`${auditLog.timestamp} < ${cutoffDate} AND NOT (${auditLog.entityType} = 'work_policy' AND ${auditLog.action} = 'work_policy.retired') AND NOT (${auditLog.action} = ${ON_CALL_FRAME_CHANGE_ACTION} AND ${auditLog.employeeId} IS NOT NULL)`,
			)
			.returning({ id: auditLog.id });

		const deletedCount = result.length;
		logger.info({ deletedCount, olderThanDays }, "Old audit logs cleaned up");

		return deletedCount;
	} catch (error) {
		logger.error({ error, olderThanDays }, "Failed to delete old audit logs");
		return 0;
	}
}
