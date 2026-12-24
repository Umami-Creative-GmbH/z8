/**
 * Cron Job Registry
 *
 * Single source of truth for all cron job definitions.
 * Defines schedules, processors, and metadata for each job type.
 *
 * Key benefits:
 * - Type-safe job data and results
 * - Easy to add new cron jobs (single location)
 * - Consistent scheduling configuration
 * - Clear documentation of each job's purpose
 */

import type { JobsOptions } from "bullmq";
import type { ApprovalDeliveryJobResult } from "@/lib/approvals/delivery/scheduled-job";
import type { LegacyEscalationSuppression } from "@/lib/approvals/escalation/legacy-execution";
import type { ApprovalEscalationJobResult } from "@/lib/approvals/escalation/scheduled-job";
import type { AbsenceCategoryNoticesJobResult } from "@/lib/jobs/absence-category-notices";
import type { AbsenceDeputyRemindersJobResult } from "@/lib/jobs/absence-deputy-reminders";
import type { BillingSeatReconciliationResult } from "@/lib/jobs/billing-seat-reconciliation";
import type { DurableChatDispatchMaintenanceResult } from "@/lib/jobs/durable-chat-dispatch-maintenance";
import type { ClosedMonthAutoCloseJobResult } from "@/lib/jobs/closed-month-auto-close";
import type { ContractChangeBatchRecoveryResult } from "@/lib/jobs/contract-change-batches";
import type { DeputyCoverSummariesJobResult } from "@/lib/jobs/deputy-cover-summaries";
import type { EmployeeDepartureMaintenanceResult } from "@/lib/jobs/employee-departures";
import type { FairUseCheckResult } from "@/lib/jobs/fair-use-check";
import type { PersonalDataExportSweepResult } from "@/lib/jobs/personal-data-export-sweep";
import type { PersonalDetailsChangedEmailsJobResult } from "@/lib/jobs/personal-details-changed-emails";
import type { PersonnelFileDocumentRequestRemindersJobResult } from "@/lib/jobs/personnel-file-document-request-reminders";
import type { MaternityRetentionJobResult } from "@/lib/jobs/maternity-retention";
import type { PersonnelFileDocumentRequestRetentionJobResult } from "@/lib/jobs/personnel-file-document-request-retention";
import type { PersonnelFileExpiryRemindersJobResult } from "@/lib/jobs/personnel-file-expiry-reminders";
import type { PersonnelFileRetentionRemindersJobResult } from "@/lib/jobs/personnel-file-retention-reminders";
import type { PersonnelFileUploadCleanupJobResult } from "@/lib/jobs/personnel-file-upload-cleanup";
import type { PositionStampPurgeResult } from "@/lib/jobs/position-stamp-purge";
import type { SCIMMaintenanceResult } from "@/lib/jobs/scim-maintenance";
import type { SkillExpiryRemindersJobResult } from "@/lib/jobs/skill-expiry-reminders";
import type { TravelExpenseReceiptCleanupJobResult } from "@/lib/jobs/travel-expense-receipt-cleanup";
import type { TravelExpenseReferenceRatesJobResult } from "@/lib/jobs/travel-expense-reference-rates";
import type { CleanupJobData } from "@/lib/queue";
import type { WorkBalanceRebuildResult } from "@/lib/work-balance/rebuild-intents";

// ============================================
// TYPES
// ============================================

/**
 * Cron job processor function signature
 *
 * Note: manualParams is typed as `unknown` to allow processors to cast
 * to their specific parameter types internally.
 */
export type CronJobProcessor<TResult = unknown> = (params: {
	triggeredAt: string;
	manualParams?: unknown;
}) => Promise<TResult>;

/**
 * Cron job definition structure
 */
export interface CronJobDefinition<TResult = unknown> {
	/** Cron pattern (e.g., "0 0 * * *" for daily at midnight) */
	schedule: string;
	/** Human-readable description of the job's purpose */
	description: string;
	/** The function that executes the job logic */
	processor: CronJobProcessor<TResult>;
	/** Optional BullMQ job options (attempts, priority, etc.) */
	defaultJobOptions?: Partial<JobsOptions>;
}

// ============================================
// JOB RESULT TYPES (imported from job processors)
// ============================================

/** Result from vacation automation job */
export interface VacationAutomationResult {
	carryover?: {
		success: boolean;
		startedAt: Date;
		completedAt: Date;
		organizationsProcessed: number;
		results: Array<{
			organizationId: string;
			organizationName: string;
			error?: string;
		}>;
		errors: string[];
	};
	expiry?: {
		success: boolean;
		startedAt: Date;
		completedAt: Date;
		organizationsProcessed: number;
		results: Array<{
			organizationId: string;
			organizationName: string;
			error?: string;
		}>;
		errors: string[];
	};
	accrual?: {
		success: boolean;
		startedAt: Date;
		completedAt: Date;
		month: number;
		year: number;
		organizationsProcessed: number;
		totalEmployeesProcessed: number;
		totalDaysAccrued: number;
		errors: string[];
	};
}

/** Result from export processor job */
export interface ExportProcessorResult {
	success: boolean;
	exportsProcessed: number;
	errors: string[];
}

/** Result from organization cleanup job */
export interface OrganizationCleanupResult {
	success: boolean;
	organizationsDeleted: number;
	errors: string[];
}

/** Result from cron execution cleanup job */
export interface ExecutionCleanupResult {
	success: true;
	deletedCount: number;
	daysToKeep: number;
}

/** Result from a retention cleanup job (notifications, audit logs) */
export interface RetentionCleanupResult {
	task: CleanupJobData["task"];
	deletedCount: number;
}

/** Result from break enforcement job */
export interface BreakEnforcementResult {
	processedCount: number;
	adjustedCount: number;
	/** Adjustment intents still held by unresolved review or another blocker (#305). */
	deferredCount: number;
	errors: Array<{ workPeriodId: string; error: string }>;
}

/** Result from project deadlines job */
export interface ProjectDeadlinesResult {
	notificationsSent: number;
	projectsChecked: number;
}

/** Result from telemetry job */
export interface TelemetryResult {
	success: boolean;
	message: string;
}

/** Result from scheduled exports job */
export interface ScheduledExportsResult {
	success: boolean;
	processed: number;
	succeeded: number;
	failed: number;
	errors: Array<{ scheduleId: string; error: string }>;
}

export interface WorkBalanceRefreshResult {
	success: boolean;
	employeesProcessed: number;
	balancesUpdated: number;
	skipped: number;
	batchLimit: number;
	errors: Array<{ employeeId: string; organizationId: string; error: string }>;
	rebuildIntents: WorkBalanceRebuildResult;
}

/** Result from Teams daily digest job */
export interface TeamsDailyDigestResult {
	success: boolean;
	tenantsProcessed: number;
	digestsSent: number;
	errors: string[];
}

/** Result from Teams escalation checker job */
export interface TeamsEscalationResult {
	success: boolean;
	tenantsProcessed: number;
	approvalsEscalated: number;
	errors: string[];
	suppressedOrganizations: LegacyEscalationSuppression[];
}

/** Result from Telegram daily digest job */
export interface TelegramDailyDigestResult {
	success: boolean;
	botsProcessed: number;
	digestsSent: number;
	errors: string[];
}

/** Result from Telegram escalation checker job */
export interface TelegramEscalationResult {
	success: boolean;
	botsProcessed: number;
	approvalsEscalated: number;
	errors: string[];
	suppressedOrganizations: LegacyEscalationSuppression[];
}

/** Result from Discord daily digest job */
export interface DiscordDailyDigestResult {
	success: boolean;
	botsProcessed: number;
	digestsSent: number;
	errors: string[];
}

/** Result from Discord escalation checker job */
export interface DiscordEscalationResult {
	success: boolean;
	botsProcessed: number;
	approvalsEscalated: number;
	errors: string[];
	suppressedOrganizations: LegacyEscalationSuppression[];
}

/** Result from Slack daily digest job */
export interface SlackDailyDigestResult {
	success: boolean;
	botsProcessed: number;
	digestsSent: number;
	errors: string[];
}

/** Result from Slack escalation checker job */
export interface SlackEscalationResult {
	success: boolean;
	botsProcessed: number;
	approvalsEscalated: number;
	errors: string[];
	suppressedOrganizations: LegacyEscalationSuppression[];
}

// ============================================
// CRON JOB REGISTRY
// ============================================

/**
 * Central registry of all cron jobs
 *
 * Each job defines:
 * - schedule: Cron pattern for automatic execution
 * - description: What the job does
 * - processor: Function that executes the job logic (lazily imported)
 * - defaultJobOptions: BullMQ options for retry, priority, etc.
 */
export const CRON_JOBS = {
	"cron:equipment-retention": {
		schedule: "35 2 * * *",
		description:
			"Remove expired closed equipment personal history, protecting outstanding returns and case holds",
		processor: async () =>
			(await import("@/lib/jobs/equipment-retention")).runEquipmentRetentionJob(),
		defaultJobOptions: { attempts: 3, priority: 5 },
	},
	"cron:payroll-baseline-cleanup": {
		schedule: "17 * * * *",
		description: "Remove expired payroll comparison evidence and short-lived reviewed results",
		processor: async (): Promise<{ expired: number }> => {
			const [{ cleanupExpiredPayrollBaselines }, { cleanupExpiredPayrollComparisons }] =
				await Promise.all([
					import("@/lib/payroll-export/baseline-evidence"),
					import("@/lib/payroll-export/comparison-service"),
				]);
			await cleanupExpiredPayrollComparisons();
			return { expired: await cleanupExpiredPayrollBaselines() };
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},
	"cron:driving-licence-retention": {
		schedule: "15 2 * * *",
		description:
			"Delete due driving licence evidence under its dedicated policy and specific-case holds",
		processor: async () => {
			const { runDrivingLicenceRetentionJob } =
				await import("@/lib/jobs/driving-licence-retention");
			return runDrivingLicenceRetentionJob();
		},
		defaultJobOptions: { attempts: 3, priority: 5 },
	},
	"cron:maternity-retention": {
		schedule: "45 * * * *", // Hourly, so each organization's day starts soon after its midnight
		description:
			"Erase maternity protection data two years after its last record ended or last changed (deletes data)",
		processor: async (): Promise<MaternityRetentionJobResult> => {
			const { runMaternityRetentionJob } = await import("@/lib/jobs/maternity-retention");
			return runMaternityRetentionJob();
		},
		defaultJobOptions: { attempts: 3, priority: 9 },
	},
	"cron:equipment-reminders": {
		schedule: "*/15 * * * *",
		description:
			"Remind employees of equipment deadlines and authorized staff of overdue returns and approaching item usable-until dates",
		processor: async () => {
			const { runEquipmentRemindersJob } = await import("@/lib/jobs/equipment-reminders");
			return runEquipmentRemindersJob();
		},
		defaultJobOptions: { attempts: 3, priority: 5 },
	},
	"cron:driving-licence-reminders": {
		schedule: "*/15 * * * *",
		description:
			"Deliver mandatory driving licence deadline and suspension notices to current employees and scoped verifiers",
		processor: async () => {
			const { runDrivingLicenceRemindersJob } =
				await import("@/lib/jobs/driving-licence-reminders");
			return runDrivingLicenceRemindersJob();
		},
		defaultJobOptions: { attempts: 3, priority: 5 },
	},
	"cron:vacation": {
		schedule: "0 0 * * *", // Daily at midnight
		description: "Vacation automation (carryover, expiry, accrual)",
		processor: async () => {
			const { runVacationAutomation } = await import("@/lib/jobs/carryover-automation");
			return runVacationAutomation();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:export": {
		schedule: "*/5 * * * *", // Every 5 minutes
		description: "Process pending data exports",
		processor: async () => {
			const { runExportProcessor } = await import("@/lib/jobs/export-processor");
			return runExportProcessor();
		},
		defaultJobOptions: { attempts: 3, priority: 3 },
	},

	"cron:organization-cleanup": {
		schedule: "0 1 * * *", // Daily at 1 AM
		description: "Delete soft-deleted organizations older than 5 days",
		processor: async () => {
			const { runOrganizationCleanup } = await import("@/lib/jobs/organization-cleanup");
			return runOrganizationCleanup();
		},
		defaultJobOptions: { attempts: 2, priority: 8 },
	},

	"cron:billing-seat-reconciliation": {
		schedule: "0 * * * *", // Hourly
		description: "Run billing seat reconciliation",
		processor: async (): Promise<BillingSeatReconciliationResult> => {
			const { runBillingSeatReconciliation } =
				await import("@/lib/jobs/billing-seat-reconciliation");
			return runBillingSeatReconciliation();
		},
		defaultJobOptions: { attempts: 2, priority: 8 },
	},

	"cron:scim-maintenance": {
		schedule: "* * * * *", // Every minute
		description: "Process durable SCIM seat sync and projection recovery work",
		processor: async (): Promise<SCIMMaintenanceResult> => {
			const { runSCIMMaintenance, SCIMMaintenanceDegradedError } =
				await import("@/lib/jobs/scim-maintenance");
			const result = await runSCIMMaintenance();
			if (result.exhausted > 0 || result.persistenceFailures > 0) {
				throw new SCIMMaintenanceDegradedError(result);
			}
			return result;
		},
		defaultJobOptions: { attempts: 1, priority: 8 },
	},

	"cron:auto-clock-out": {
		schedule: "*/5 * * * *",
		description: "Close overdue uninterrupted work and recover durable automatic clock-out tasks",
		processor: async () => {
			const { runAutoClockOutMaintenance } = await import("@/lib/jobs/auto-clock-out");
			return runAutoClockOutMaintenance();
		},
		defaultJobOptions: { attempts: 1, priority: 8 },
	},

	"cron:clocking-reminders": {
		schedule: "*/5 * * * *",
		description:
			"Remind employees of a missed clock-in, a forgotten clock-out or a break that is about to be due",
		processor: async () => {
			const { runClockingReminders } = await import("@/lib/jobs/clocking-reminders");
			return runClockingReminders();
		},
		defaultJobOptions: { attempts: 1, priority: 8 },
	},

	"cron:employee-departures": {
		schedule: "* * * * *", // Every minute
		description: "Materialize due employee departures and deliver their durable follow-up work",
		processor: async (): Promise<EmployeeDepartureMaintenanceResult> => {
			const { runEmployeeDepartureMaintenance } = await import("@/lib/jobs/employee-departures");
			return runEmployeeDepartureMaintenance();
		},
		defaultJobOptions: { attempts: 1, priority: 8 },
	},

	"cron:contract-batch-recovery": {
		schedule: "* * * * *", // Every minute
		description:
			"Recover stalled pending (>10s) and lease-expired contract change batches across inline and async modes",
		processor: async (): Promise<ContractChangeBatchRecoveryResult> => {
			const { runContractChangeBatchRecoveryJob } =
				await import("@/lib/jobs/contract-change-batches");
			return runContractChangeBatchRecoveryJob();
		},
		defaultJobOptions: { attempts: 1, priority: 8 },
	},

	"cron:execution-cleanup": {
		schedule: "30 2 * * *", // Daily at 2:30 AM
		description: "Delete cron execution records past the configured retention period",
		processor: async (): Promise<ExecutionCleanupResult> => {
			const { runExecutionCleanup } = await import("@/lib/jobs/execution-cleanup");
			return runExecutionCleanup();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:notification-cleanup": {
		schedule: "30 2 * * *", // Daily at 2:30 AM
		description: "Delete notifications older than 90 days",
		processor: async (): Promise<RetentionCleanupResult> => {
			const { runCleanup } = await import("@/lib/cleanup");
			const { deletedCount } = await runCleanup({
				type: "cleanup",
				task: "old_notifications",
			});
			return { task: "old_notifications", deletedCount };
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:audit-log-cleanup": {
		schedule: "30 2 * * *", // Daily at 2:30 AM
		description: "Delete audit log records past the audit-log retention period",
		processor: async (): Promise<RetentionCleanupResult> => {
			const { runCleanup } = await import("@/lib/cleanup");
			const { deletedCount } = await runCleanup({
				type: "cleanup",
				task: "old_audit_logs",
			});
			return { task: "old_audit_logs", deletedCount };
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:report-share-link-sweep": {
		schedule: "*/15 * * * *", // Every 15 minutes
		description:
			"Expire report share links and revoke those whose creator lost access, deleting their snapshots",
		processor: async (): Promise<{
			expired: number;
			creatorLostAccess: number;
		}> => {
			const { runReportShareLinkSweep } = await import("@/lib/jobs/report-share-links");
			return runReportShareLinkSweep();
		},
		defaultJobOptions: { attempts: 2, priority: 8 },
	},

	"cron:personal-data-export-sweep": {
		schedule: "*/15 * * * *", // Every 15 minutes
		description:
			"Delete personal data exports 7 days after completion, give up stuck builds, and delete the stored files of deleted exports",
		processor: async (): Promise<PersonalDataExportSweepResult> => {
			const { runPersonalDataExportSweep } = await import("@/lib/jobs/personal-data-export-sweep");
			return runPersonalDataExportSweep();
		},
		defaultJobOptions: { attempts: 2, priority: 8 },
	},

	"cron:position-stamp-purge": {
		schedule: "0 1 * * *", // Daily at 1 AM
		description:
			"Delete position stamps past their purge date in every organization; clock events stay",
		processor: async (): Promise<PositionStampPurgeResult> => {
			const { runPositionStampPurge } = await import("@/lib/jobs/position-stamp-purge");
			return runPositionStampPurge();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:vehicle-photo-cleanup": {
		schedule: "*/15 * * * *",
		description:
			"Remove private vehicle photos from failed, abandoned uploads and deleted vehicles",
		processor: async () =>
			(await import("@/lib/jobs/vehicle-photo-cleanup")).runVehiclePhotoCleanupJob(),
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:equipment-photo-cleanup": {
		schedule: "*/15 * * * *",
		description:
			"Remove private equipment photos from failed, abandoned uploads and removed photos",
		processor: async () =>
			(await import("@/lib/jobs/equipment-photo-cleanup")).runEquipmentPhotoCleanupJob(),
		defaultJobOptions: { attempts: 2, priority: 9 },
	},
	"cron:travel-expense-receipt-cleanup": {
		schedule: "*/15 * * * *", // Every 15 minutes
		description:
			"Delete private receipt objects that were rejected, failed or abandoned before attaching to a travel expense claim",
		processor: async (): Promise<TravelExpenseReceiptCleanupJobResult> => {
			const { runTravelExpenseReceiptCleanupJob } =
				await import("@/lib/jobs/travel-expense-receipt-cleanup");
			return runTravelExpenseReceiptCleanupJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:personnel-file-upload-cleanup": {
		schedule: "*/15 * * * *", // Every 15 minutes
		description:
			"Delete private personnel file objects of deleted employee documents and of failed or abandoned uploads",
		processor: async (): Promise<PersonnelFileUploadCleanupJobResult> => {
			const { runPersonnelFileUploadCleanupJob } =
				await import("@/lib/jobs/personnel-file-upload-cleanup");
			return runPersonnelFileUploadCleanupJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:personnel-file-expiry-reminders": {
		schedule: "0 * * * *", // Hourly, so each organization's day starts soon after its midnight
		description:
			"Remind officers and employees of personnel file documents expiring within the lead time or today",
		processor: async (): Promise<PersonnelFileExpiryRemindersJobResult> => {
			const { runPersonnelFileExpiryRemindersJob } =
				await import("@/lib/jobs/personnel-file-expiry-reminders");
			return runPersonnelFileExpiryRemindersJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:personnel-file-document-request-reminders": {
		schedule: "0 * * * *", // Hourly, so each organization's day starts soon after its midnight
		description:
			"Remind employees of open document requests 3 days before and on the deadline, and tell them and the officers on the first overdue day",
		processor: async (): Promise<PersonnelFileDocumentRequestRemindersJobResult> => {
			const { runPersonnelFileDocumentRequestRemindersJob } =
				await import("@/lib/jobs/personnel-file-document-request-reminders");
			return runPersonnelFileDocumentRequestRemindersJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:skill-expiry-reminders": {
		schedule: "0 * * * *", // Hourly, so each organization's day starts soon after its midnight
		description:
			"Remind employees and their managers of employee skills expiring within the lead time or today",
		processor: async (): Promise<SkillExpiryRemindersJobResult> => {
			const { runSkillExpiryRemindersJob } = await import("@/lib/jobs/skill-expiry-reminders");
			return runSkillExpiryRemindersJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:absence-deputy-reminders": {
		schedule: "0 * * * *", // Hourly, so each absent employee's day starts soon after their midnight
		description:
			"Remind deputies the day before an approved absence they cover starts (once per absence and deputy)",
		processor: async (): Promise<AbsenceDeputyRemindersJobResult> => {
			const { runAbsenceDeputyRemindersJob } = await import("@/lib/jobs/absence-deputy-reminders");
			return runAbsenceDeputyRemindersJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:deputy-cover-summaries": {
		schedule: "*/15 * * * *", // Each absent approver's day, and a late approval, are told soon
		description:
			"Tell covering deputies what waits when cover starts, and approvers what their deputy decided when back (once per absence and deputy)",
		processor: async (): Promise<DeputyCoverSummariesJobResult> => {
			const { runDeputyCoverSummariesJob } = await import("@/lib/jobs/deputy-cover-summaries");
			return runDeputyCoverSummariesJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:closed-month-auto-close": {
		schedule: "30 * * * *", // Hourly; each organization day is attempted once
		description:
			"Close the previous month for organizations with automatic close on, N days after it ended (#762)",
		processor: async (): Promise<ClosedMonthAutoCloseJobResult> => {
			const { runClosedMonthAutoCloseJob } = await import("@/lib/jobs/closed-month-auto-close");
			return runClosedMonthAutoCloseJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},

	"cron:personnel-file-retention-reminders": {
		schedule: "0 * * * *", // Hourly; at most one reminder per recipient and organization day
		description:
			"Tell personnel file officers about employee documents newly due for deletion (never deletes)",
		processor: async (): Promise<PersonnelFileRetentionRemindersJobResult> => {
			const { runPersonnelFileRetentionRemindersJob } =
				await import("@/lib/jobs/personnel-file-retention-reminders");
			return runPersonnelFileRetentionRemindersJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:personnel-file-document-request-retention": {
		schedule: "15 * * * *", // Hourly, so each organization's day starts soon after its midnight
		description:
			"Delete closed document requests without documents once their category's retention period has passed (deletes data)",
		processor: async (): Promise<PersonnelFileDocumentRequestRetentionJobResult> => {
			const { runPersonnelFileDocumentRequestRetentionJob } =
				await import("@/lib/jobs/personnel-file-document-request-retention");
			return runPersonnelFileDocumentRequestRetentionJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:absence-category-notices": {
		schedule: "0 * * * *", // Hourly; pending notices exist only after migration 0195
		description:
			"Tell owners and admins once that the time off in lieu absence category is available",
		processor: async (): Promise<AbsenceCategoryNoticesJobResult> => {
			const { runAbsenceCategoryNoticesJob } = await import("@/lib/jobs/absence-category-notices");
			return runAbsenceCategoryNoticesJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:travel-expense-reference-rates": {
		schedule: "0 * * * *", // Hourly; ECB publishes around 16:00 Frankfurt time
		description:
			"Fetch ECB euro reference rates for organizations that approved them as a travel expense conversion basis",
		processor: async (): Promise<TravelExpenseReferenceRatesJobResult> => {
			const { runTravelExpenseReferenceRatesJob } =
				await import("@/lib/jobs/travel-expense-reference-rates");
			return runTravelExpenseReferenceRatesJob();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:break-enforcement": {
		schedule: "* * * * *", // Every minute
		description:
			"Recover committed automatic break adjustments (any date) and check today's legacy work periods",
		processor: async ({ manualParams }) => {
			const { runBreakEnforcementCheck } = await import("@/lib/jobs/break-enforcement");
			const params = manualParams as { organizationId?: string; date?: string } | undefined;
			return runBreakEnforcementCheck(
				params
					? {
							organizationId: params.organizationId,
							date: params.date ? new Date(params.date) : undefined,
						}
					: undefined,
			);
		},
		defaultJobOptions: { attempts: 2, priority: 4 },
	},

	"cron:project-deadlines": {
		schedule: "0 * * * *", // Hourly
		description: "Send project deadline notifications",
		processor: async () => {
			const { checkAndSendDeadlineNotifications } =
				await import("@/lib/notifications/project-notification-triggers");
			return checkAndSendDeadlineNotifications();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},

	"cron:telemetry": {
		schedule: "0 0 * * *", // Daily at UTC midnight
		description: "Collect and export telemetry data",
		processor: async (): Promise<TelemetryResult> => {
			const { env } = await import("@/env");
			if (env.TELEMETRY_ENABLED === "false") {
				return { success: true, message: "Telemetry disabled" };
			}

			const { calculateTelemetryMetrics, getOrCreateTelemetryIdentity, sendTelemetryReport } =
				await import("@/lib/telemetry");
			const { deploymentId } = await getOrCreateTelemetryIdentity();
			const metrics = await calculateTelemetryMetrics();
			const outcome = await sendTelemetryReport(deploymentId, metrics);
			if (outcome === "failed") {
				throw new Error("Telemetry send failed");
			}
			// The sender has logged these. Throwing would log them twice more.
			if (outcome !== "sent") {
				return { success: false, message: `Telemetry report ${outcome}` };
			}

			return { success: true, message: "Telemetry sent" };
		},
		defaultJobOptions: { attempts: 1, priority: 9 },
	},

	"cron:fair-use-check": {
		schedule: "0 * * * *", // Hourly; counts once per UTC day, normally at midnight like the usage report
		description:
			"Count active users once a day and tell platform administrators when the fair use limit is exceeded",
		processor: async (): Promise<FairUseCheckResult> => {
			const { runFairUseCheck } = await import("@/lib/jobs/fair-use-check");
			return runFairUseCheck();
		},
		defaultJobOptions: { attempts: 2, priority: 9 },
	},

	"cron:scheduled-exports": {
		schedule: "*/5 * * * *", // Every 5 minutes
		description: "Process due scheduled exports (payroll, data, audit reports)",
		processor: async (): Promise<ScheduledExportsResult> => {
			const { runScheduledExportsProcessor } =
				await import("@/lib/jobs/scheduled-exports-processor");
			return runScheduledExportsProcessor();
		},
		defaultJobOptions: { attempts: 2, priority: 4 },
	},

	"cron:work-balance": {
		schedule: "0 */3 * * *",
		description: "Refresh materialized all-time employee work balances",
		processor: async (): Promise<WorkBalanceRefreshResult> => {
			const { runWorkBalanceRefresh } = await import("@/lib/jobs/work-balance");
			return runWorkBalanceRefresh();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:teams-daily-digest": {
		schedule: "*/15 * * * *", // Every 15 minutes (checks configured digest times)
		description: "Send Teams daily digest cards to managers",
		processor: async (): Promise<TeamsDailyDigestResult> => {
			const { runDailyDigestJob } = await import("@/lib/teams/jobs/daily-digest");
			return runDailyDigestJob();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:teams-escalation": {
		schedule: "*/30 * * * *", // Every 30 minutes
		description: "Check and escalate stale approval requests via Teams",
		processor: async (): Promise<TeamsEscalationResult> => {
			const { runEscalationCheckerJob } = await import("@/lib/teams/jobs/escalation-checker");
			return runEscalationCheckerJob();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},

	"cron:telegram-daily-digest": {
		schedule: "*/15 * * * *", // Every 15 minutes (checks configured digest times)
		description: "Send Telegram daily digest messages to managers",
		processor: async (): Promise<TelegramDailyDigestResult> => {
			const { runTelegramDailyDigestJob } = await import("@/lib/telegram/jobs/daily-digest");
			return runTelegramDailyDigestJob();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:telegram-escalation": {
		schedule: "*/30 * * * *", // Every 30 minutes
		description: "Check and escalate stale approval requests via Telegram",
		processor: async (): Promise<TelegramEscalationResult> => {
			const { runTelegramEscalationCheckerJob } =
				await import("@/lib/telegram/jobs/escalation-checker");
			return runTelegramEscalationCheckerJob();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},

	"cron:discord-daily-digest": {
		schedule: "*/15 * * * *", // Every 15 minutes (checks configured digest times)
		description: "Send Discord daily digest messages to managers",
		processor: async (): Promise<DiscordDailyDigestResult> => {
			const { runDiscordDailyDigestJob } = await import("@/lib/discord/jobs/daily-digest");
			return runDiscordDailyDigestJob();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:discord-escalation": {
		schedule: "*/30 * * * *", // Every 30 minutes
		description: "Check and escalate stale approval requests via Discord",
		processor: async (): Promise<DiscordEscalationResult> => {
			const { runDiscordEscalationCheckerJob } =
				await import("@/lib/discord/jobs/escalation-checker");
			return runDiscordEscalationCheckerJob();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},

	"cron:slack-daily-digest": {
		schedule: "*/15 * * * *", // Every 15 minutes (checks configured digest times)
		description: "Send Slack daily digest messages to managers",
		processor: async (): Promise<SlackDailyDigestResult> => {
			const { runSlackDailyDigestJob } = await import("@/lib/slack/jobs/daily-digest");
			return runSlackDailyDigestJob();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},

	"cron:approval-escalation": {
		schedule: "*/5 * * * *", // Every 5 minutes
		description:
			"Transfer overdue approval assignments for organizations whose escalation ownership moved to the shared module",
		processor: async (): Promise<ApprovalEscalationJobResult> => {
			const { runApprovalEscalationJob } = await import("@/lib/approvals/escalation/scheduled-job");
			return runApprovalEscalationJob();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},

	"cron:approval-delivery": {
		schedule: "* * * * *", // Every minute: the first retry is due after 1 minute
		description:
			"Deliver, refresh and retry approval cards for organizations whose delivery moved to the approval delivery owner",
		processor: async (): Promise<ApprovalDeliveryJobResult> => {
			const { runApprovalDeliveryJob } = await import("@/lib/approvals/delivery/scheduled-job");
			return runApprovalDeliveryJob();
		},
		defaultJobOptions: { attempts: 1, priority: 6 },
	},

	"cron:slack-escalation": {
		schedule: "*/30 * * * *", // Every 30 minutes
		description: "Check and escalate stale approval requests via Slack",
		processor: async (): Promise<SlackEscalationResult> => {
			const { runSlackEscalationCheckerJob } = await import("@/lib/slack/jobs/escalation-checker");
			return runSlackEscalationCheckerJob();
		},
		defaultJobOptions: { attempts: 2, priority: 6 },
	},
	"cron:organization-mfa-notices": {
		schedule: "* * * * *",
		description: "Deliver mandatory organization MFA enrollment, reminder and security notices",
		processor: async () => {
			const { deliverMfaNotices } = await import("@/lib/organization-mfa/delivery");
			return deliverMfaNotices();
		},
		defaultJobOptions: { attempts: 2, priority: 5 },
	},
	"cron:durable-chat-dispatch-maintenance": {
		schedule: "0 * * * *",
		description:
			"Close unresolved uncertain durable chat notification dispatches as unknown after 7 days",
		processor: async (): Promise<DurableChatDispatchMaintenanceResult> => {
			const { runDurableChatDispatchMaintenance } =
				await import("@/lib/jobs/durable-chat-dispatch-maintenance");
			return runDurableChatDispatchMaintenance();
		},
		defaultJobOptions: { attempts: 2, priority: 8 },
	},

	"cron:personal-details-changed-emails": {
		schedule: "*/5 * * * *", // A failed mandatory email is retried soon after its backoff
		description:
			"Retry the mandatory personal details changed emails that failed or never finished (each sent once)",
		processor: async (): Promise<PersonalDetailsChangedEmailsJobResult> => {
			const { runPersonalDetailsChangedEmailsJob } =
				await import("@/lib/jobs/personal-details-changed-emails");
			return runPersonalDetailsChangedEmailsJob();
		},
		defaultJobOptions: { attempts: 2, priority: 7 },
	},
} as const satisfies Record<string, CronJobDefinition>;

// ============================================
// TYPE EXPORTS
// ============================================

/**
 * Union type of all cron job names
 */
export type CronJobName = keyof typeof CRON_JOBS;

/**
 * Data payload for cron jobs in the queue
 */
export interface CronJobData<T extends CronJobName = CronJobName> {
	/** Job type identifier */
	type: T;
	/** ISO timestamp when the job was triggered */
	triggeredAt: string;
	/** Reference to the database execution record */
	executionId: string;
	/** Optional parameters for manual triggers */
	manualParams?: Record<string, unknown>;
}

/**
 * Infer the result type for a specific cron job
 */
export type CronJobResult<T extends CronJobName> = Awaited<
	ReturnType<(typeof CRON_JOBS)[T]["processor"]>
>;

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Get a cron job definition by name
 */
export function getCronJobDefinition<T extends CronJobName>(name: T): (typeof CRON_JOBS)[T] {
	return CRON_JOBS[name];
}

/**
 * Get all cron job names
 */
export function getAllCronJobNames(): CronJobName[] {
	return Object.keys(CRON_JOBS) as CronJobName[];
}

/**
 * Check if a string is a valid cron job name
 */
export function isCronJobName(name: string): name is CronJobName {
	return name in CRON_JOBS;
}

/**
 * Get schedule info for all jobs (useful for worker setup)
 */
export function getCronSchedules(): Record<CronJobName, { pattern: string; description: string }> {
	return Object.fromEntries(
		Object.entries(CRON_JOBS).map(([name, def]) => [
			name,
			{ pattern: def.schedule, description: def.description },
		]),
	) as Record<CronJobName, { pattern: string; description: string }>;
}
