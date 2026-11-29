/**
 * Audit Report Executor
 *
 * Handles execution of scheduled audit reports.
 * Creates audit log exports for compliance and monitoring purposes.
 */
import { and, eq, gte, lte } from "drizzle-orm";
import { auditLog, db } from "@/db";
import { withoutSevereDisabilityAuditEntries } from "@/lib/absences/severe-disability/audit-filter";
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { uploadExport } from "@/lib/storage/export-s3-client";
import type { AuditReportConfig, ExecutionResult, ReportConfig } from "../../domain/types";
import { signFileUrl } from "../../infrastructure/signed-file-url";
import type { ExecuteParams, IReportExecutor } from "./base-executor";

const logger = createLogger("AuditReportExecutor");

/**
 * An identifier used as one storage key segment. Refusing separators and dots
 * keeps every key under its own organization's prefix.
 */
function assertKeySegment(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) {
		throw new Error("Invalid identifier for an audit report storage key");
	}
	return id;
}

/**
 * Audit Report Executor
 *
 * Exports audit logs for a date range, optionally filtered by event type.
 */
export class AuditReportExecutor implements IReportExecutor {
	readonly reportType = "audit_report";
	readonly displayName = "Audit Report";

	/**
	 * Execute an audit report export
	 */
	async execute(params: ExecuteParams): Promise<ExecutionResult> {
		const { executionId, organizationId, reportConfig, dateRange } = params;
		const config = reportConfig as AuditReportConfig;

		logger.info(
			{
				organizationId,
				dateRange: {
					start: dateRange.start.toPlainDate().toString(),
					end: dateRange.end.toPlainDate().toString(),
				},
				eventTypes: config.auditEventTypes,
			},
			"Executing audit report",
		);

		try {
			// Build query conditions
			const conditions = [
				eq(auditLog.organizationId, organizationId),
				gte(auditLog.timestamp, dateFromInstant(dateRange.start.toInstant())),
				lte(auditLog.timestamp, dateFromInstant(dateRange.end.toInstant())),
				// The report goes to recipients outside Z8: never the severe disability record (#2138).
				withoutSevereDisabilityAuditEntries(),
			];

			// Fetch audit logs
			const logs = await db.query.auditLog.findMany({
				where: and(...conditions),
				orderBy: (log, { desc }) => [desc(log.timestamp)],
			});

			// Filter by event types if specified
			const auditEventTypeSet = config.auditEventTypes ? new Set(config.auditEventTypes) : null;
			const filteredLogs =
				auditEventTypeSet && auditEventTypeSet.size > 0
					? logs.filter((log) => auditEventTypeSet.has(log.action))
					: logs;

			logger.info({ count: filteredLogs.length }, "Audit logs fetched");

			// Generate CSV content
			const csvContent = this.generateCsv(filteredLogs, config.includeMetadata);

			// One object per run, so a later run never replaces a file an earlier
			// one linked to. The file name keeps the date range readable.
			const start = dateRange.start.toPlainDate().toString().replaceAll("-", "");
			const end = dateRange.end.toPlainDate().toString().replaceAll("-", "");
			const s3Key = `audit-reports/${assertKeySegment(organizationId)}/${assertKeySegment(executionId)}/audit_report_${start}_${end}.csv`;

			// Upload to S3
			await uploadExport(organizationId, s3Key, Buffer.from(csvContent, "utf-8"), "text/csv");

			// Generate a 7-day download link
			const fileUrl = await signFileUrl(organizationId, s3Key, 604800);

			return {
				success: true,
				underlyingJobType: "audit_report",
				s3Key,
				fileUrl,
				fileSizeBytes: csvContent.length,
				recordCount: filteredLogs.length,
			};
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : "Unknown error";
			logger.error({ error: errorMessage, organizationId }, "Audit report execution failed");

			return {
				success: false,
				error: errorMessage,
			};
		}
	}

	/**
	 * Generate CSV content from audit logs
	 */
	private generateCsv(
		logs: Array<{
			id: string;
			action: string;
			entityType: string;
			entityId: string;
			performedBy: string;
			metadata: string | null;
			timestamp: Date;
		}>,
		includeMetadata?: boolean,
	): string {
		// CSV headers
		const headers = ["id", "timestamp", "action", "entity_type", "entity_id", "performed_by"];
		if (includeMetadata) {
			headers.push("metadata");
		}

		// Build rows
		const rows = logs.map((log) => {
			const row = [
				log.id,
				log.timestamp.toISOString(),
				log.action,
				log.entityType || "",
				log.entityId || "",
				log.performedBy || "",
			];
			if (includeMetadata) {
				row.push(log.metadata || "{}");
			}
			return row.map((cell) => this.escapeCsvCell(String(cell))).join(",");
		});

		return [headers.join(","), ...rows].join("\n");
	}

	/**
	 * Escape a CSV cell value to prevent CSV injection attacks
	 * Prefixes formula characters with single quote when opened in spreadsheets
	 */
	private escapeCsvCell(value: string): string {
		let escaped = String(value);
		// Prevent CSV injection by prefixing formula characters with single quote
		if (/^[=+\-@]/.test(escaped)) {
			escaped = `'${escaped}`;
		}
		return `"${escaped.replace(/"/g, '""')}"`;
	}

	/**
	 * Validate audit report configuration
	 */
	validateConfig(_config: ReportConfig): { valid: boolean; errors?: string[] } {
		// Audit reports have minimal validation - all fields are optional
		return { valid: true };
	}
}
