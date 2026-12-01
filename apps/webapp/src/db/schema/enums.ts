import { pgEnum } from "drizzle-orm/pg-core";
import { absenceTypes } from "@/lib/absences/absence-types";
import {
	APPROVAL_ACTOR_KINDS,
	APPROVAL_ASSIGNMENT_STATUSES,
	APPROVAL_COMMAND_STATES,
	APPROVAL_OUTBOX_CHANNELS,
	APPROVAL_OUTBOX_DISPOSITIONS,
	APPROVAL_OUTBOX_EXPANSION_STATUSES,
	APPROVAL_OUTBOX_STATUSES,
	APPROVAL_STAGE_STATUSES,
	APPROVAL_WORKFLOW_STATUSES,
	APPROVAL_WORKFLOW_TYPES,
} from "@/lib/approvals/workflow/types";

// ============================================
// ENUMS
// ============================================

export const roleEnum = pgEnum("role", ["admin", "manager", "employee"]);
export const absenceTypeEnum = pgEnum("absence_type", absenceTypes);
export const approvalStatusEnum = pgEnum("approval_status", [
	"pending",
	"approved",
	"rejected",
]);
export const approvalWorkflowTypeEnum = pgEnum(
	"approval_workflow_type",
	APPROVAL_WORKFLOW_TYPES,
);
export const approvalWorkflowStatusEnum = pgEnum(
	"approval_workflow_status",
	APPROVAL_WORKFLOW_STATUSES,
);
export const approvalStageStatusEnum = pgEnum(
	"approval_stage_status",
	APPROVAL_STAGE_STATUSES,
);
export const approvalAssignmentStatusEnum = pgEnum(
	"approval_assignment_status",
	APPROVAL_ASSIGNMENT_STATUSES,
);
export const approvalActorKindEnum = pgEnum(
	"approval_actor_kind",
	APPROVAL_ACTOR_KINDS,
);
export const approvalCommandStateEnum = pgEnum(
	"approval_command_state",
	APPROVAL_COMMAND_STATES,
);
export const approvalOutboxDispositionEnum = pgEnum(
	"approval_outbox_disposition",
	APPROVAL_OUTBOX_DISPOSITIONS,
);
export const approvalOutboxStatusEnum = pgEnum(
	"approval_outbox_status",
	APPROVAL_OUTBOX_STATUSES,
);
export const approvalOutboxExpansionStatusEnum = pgEnum(
	"approval_outbox_expansion_status",
	APPROVAL_OUTBOX_EXPANSION_STATUSES,
);
export const approvalOutboxChannelEnum = pgEnum(
	"approval_outbox_channel",
	APPROVAL_OUTBOX_CHANNELS,
);
export const approvalWorkflowLifecycleModeEnum = pgEnum(
	"approval_workflow_lifecycle_mode",
	["legacy", "shadow", "ready", "canonical", "complete"],
);
export const approvalSideEffectModeEnum = pgEnum("approval_side_effect_mode", [
	"legacy",
	"canonical",
]);
export const approvalPolicyConditionTypeEnum = pgEnum(
	"approval_policy_condition_type",
	[
		"approval_type",
		"team",
		"location",
		"absence_category",
		"travel_expense_amount",
		"overtime_risk",
		"employee_group",
	],
);

export const approvalPolicyConditionOperatorEnum = pgEnum(
	"approval_policy_condition_operator",
	["equals", "in", "gte", "lte", "between"],
);

export const approvalPolicyApproverTypeEnum = pgEnum(
	"approval_policy_approver_type",
	["direct_manager", "manager_manager", "org_admin", "specific_employee"],
);

export const approvalChainStatusEnum = pgEnum("approval_chain_status", [
	"pending",
	"approved",
	"rejected",
	"cancelled",
]);

export const approvalPolicyOvertimeRiskEnum = pgEnum(
	"approval_policy_overtime_risk",
	["none", "warning", "violation"],
);
export const timeEntryTypeEnum = pgEnum("time_entry_type", [
	"clock_in",
	"clock_out",
	"correction",
]);
export const timeRecordKindEnum = pgEnum("time_record_kind", [
	"work",
	"absence",
	"break",
	"adjustment",
]);
export const timeRecordApprovalStateEnum = pgEnum(
	"time_record_approval_state",
	["draft", "pending", "approved", "rejected"],
);
export const timeRecordOriginEnum = pgEnum("time_record_origin", [
	"manual",
	"clock",
	"import",
	"system",
]);
export const timeRecordAllocationKindEnum = pgEnum(
	"time_record_allocation_kind",
	["project", "cost_center"],
);
export const timeRecordApprovalDecisionActionEnum = pgEnum(
	"time_record_approval_decision_action",
	["submitted", "approved", "rejected"],
);
export const holidayCategoryEnum = pgEnum("holiday_category_type", [
	"public_holiday",
	"company_holiday",
	"training_day",
	"custom",
]);
export const recurrenceTypeEnum = pgEnum("recurrence_type", [
	"none",
	"yearly",
	"custom",
]);
export const holidayPresetAssignmentTypeEnum = pgEnum(
	"holiday_preset_assignment_type",
	["organization", "team", "employee"],
);
export const genderEnum = pgEnum("gender", ["male", "female", "other"]);
export const contractTypeEnum = pgEnum("contract_type", ["fixed", "hourly"]);
export const employmentStatusEnum = pgEnum("employment_status", [
	"active",
	"inactive",
	"terminated",
	"leave",
]);
export const workModelEnum = pgEnum("work_model", [
	"onsite",
	"hybrid",
	"remote",
	"flexible",
]);
export const employmentReviewStateEnum = pgEnum("employment_review_state", [
	"draft",
	"pending",
	"confirmed",
]);
export const scheduleCycleEnum = pgEnum("schedule_cycle", [
	"daily",
	"weekly",
	"biweekly",
	"monthly",
	"yearly",
]);
export const scheduleTypeEnum = pgEnum("schedule_type", ["simple", "detailed"]);
export const workingDaysPresetEnum = pgEnum("working_days_preset", [
	"weekdays",
	"weekends",
	"all_days",
	"custom",
]);
export const dayOfWeekEnum = pgEnum("day_of_week", [
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
]);

// Day period for half-day absences
export const dayPeriodEnum = pgEnum("day_period", ["full_day", "am", "pm"]);
export const sickDetailEnum = pgEnum("sick_detail", [
	"child_sick",
	"with_certificate",
	"without_certificate",
	"other",
]);

// Notification enums
export const notificationTypeEnum = pgEnum("notification_type", [
	"approval_request_submitted",
	"approval_request_approved",
	"approval_request_rejected",
	"time_correction_submitted",
	"time_correction_approved",
	"time_correction_rejected",
	"absence_request_submitted",
	"absence_request_approved",
	"absence_request_rejected",
	"approved_absence_cancelled",
	"team_member_added",
	"team_member_removed",
	"password_changed",
	"two_factor_enabled",
	"two_factor_disabled",
	"birthday_reminder",
	"vacation_balance_alert",
	// Shift scheduling notifications
	"schedule_published",
	"shift_assigned",
	"shift_swap_requested",
	"shift_swap_approved",
	"shift_swap_rejected",
	"shift_pickup_available",
	"shift_pickup_requested",
	"shift_pickup_approved",
	// Project notifications
	"project_budget_warning_70",
	"project_budget_warning_90",
	"project_budget_warning_100",
	"project_deadline_warning_14d",
	"project_deadline_warning_7d",
	"project_deadline_warning_1d",
	"project_deadline_warning_0d",
	"project_deadline_overdue",
	// Wellness notifications
	"water_reminder",
	// ArbZG Compliance notifications
	"rest_period_warning", // Proactive warning about rest period
	"rest_period_violation", // Rest period violation occurred
	"overtime_warning", // Approaching overtime threshold
	"overtime_violation", // Overtime threshold exceeded
	"compliance_exception_requested", // Exception request submitted to manager
	"compliance_exception_approved", // Exception approved by manager
	"compliance_exception_rejected", // Exception rejected by manager
	"compliance_exception_expired", // Pre-approval expired
	// Approval escalation administrative attention (admins/owners)
	"approval_escalation_attention",
	// Employee offboarding follow-up review (admins/owners, primary manager)
	"employee_offboarding_review",
	"automatic_clock_out",
	// Money recorded on the employee's own travel expense (#752)
	"travel_expense_reimbursed",
	"travel_expense_partially_reimbursed",
	"travel_expense_recovery_recorded",
	// Reimbursement work arriving for expense officers (#756)
	"travel_expense_ready_for_reimbursement",
	// A payroll run awaits the officer's confirmation (#855)
	"travel_expense_payroll_run_awaiting_confirmation",
	// Clocking reminders to the employee about their own clocking (#827)
	"missed_clock_in_reminder",
	"forgotten_clock_out_reminder",
	// Break-due reminder before live work breaks the policy's break rules (#833)
	"break_due_reminder",
	// An employee document became visible to its employee (#865)
	"personnel_file_document_shared",
	// An employee uploaded a document into their own personnel file (#867)
	"personnel_file_employee_upload",
	// Expiry reminders for certificates and other documents (#869)
	"personnel_file_expiry_upcoming",
	"personnel_file_expired_today",
	// Documents newly due for deletion, for covering officers (#870)
	"personnel_file_due_for_deletion",
	// Document requests (#1307): to the employee on a new request, a decision
	// (accepted, returned, cancelled) and before the deadline; to the covering
	// officers on a submission; to both when the request is overdue.
	"personnel_file_document_requested",
	"personnel_file_document_request_decided",
	"personnel_file_document_request_reminder",
	"personnel_file_document_request_submitted",
	"personnel_file_document_request_overdue",
	// Closed months (#762): automatic close, its blockers, and reopenings
	"month_closed_automatically",
	"month_close_blocked",
	"month_reopened",
	// One-time notice to owners and admins that time off in lieu is available (#1000)
	"time_off_in_lieu_available",
	// A balance adjustment on the employee's own work balance (#996)
	"work_balance_adjustment_recorded",
	"work_balance_adjustment_cancelled",
	// Deputy on an absence: named, removed, new dates, day-before reminder (#1013)
	"absence_deputy_assigned",
	"absence_deputy_removed",
	"absence_deputy_dates_changed",
	"absence_deputy_reminder",
	// A departed or deactivated deputy was cleared from an absence (#1014)
	"absence_deputy_unavailable",
	// Cover summaries: to the deputy when cover starts, to the approver on return (#1018)
	"approval_cover_started",
	"approval_cover_return_summary",
	// Reminders to the employee to submit an ended submission period (#1064)
	"period_submission_reminder",
	// A submitted period sent back to the employee after a change (#1062)
	"period_submission_sent_back",
	// A submitted period approved or rejected, to the employee (#805)
	"period_submission_decided",
	// A scheduled export paused because its owner is no longer an org admin, to every org admin (#988)
	"scheduled_export_paused",
	// The requester's personal data export is ready to download, with no file link (#811)
	"personal_data_export_ready",
	// To a current employee when an org admin's export of their personal data completes (#1166)
	"personal_data_export_admin_exported",
	// Download your personal data on My data before your departure cutoff (#1173)
	"personal_data_export_reminder",
	// Skill expiry reminders to the employee and their managers (#1143)
	"skill_expiry_upcoming",
	"skill_expired_today",
	// The morning-after reminder about work lacking its vehicle or a reading (#1127)
	"driving_details_missing_reminder",
	"driving_licence_reminder",
	"equipment_return_reminder",
	"equipment_usable_until_reminder",
	"driving_authorization_suspended",
	// A clocking queued on an offline kiosk was refused on arrival (#1290)
	"kiosk_command_refused",
	"organization_mfa_notice",
	// A deactivation opened the person's upcoming shifts, to their planners once (#1440)
	"employee_deactivation_shifts_opened",
	// Reports kept a former manager because no current one was left; to org admins (#1442)
	"former_employee_reports_without_manager",
	// A former employee regained a membership but needs a rehire; to who brought them in (#1672)
	"former_employee_needs_rehire",
	// A kiosk fob was registered to the employee at a kiosk; kiosk-only: their managers (#1507)
	"kiosk_fob_registered",
	// The employee's personal details changed; mandatory in-app and email (#2069)
	"personal_details_changed",
	// Someone else changed the employee's emergency contacts or private phone number;
	// mandatory in-app and email, no values (#2110)
	"emergency_contacts_changed",
]);

export const notificationChannelEnum = pgEnum("notification_channel", [
	"in_app",
	"push",
	"email",
	"teams",
	"telegram",
	"discord",
	"slack",
]);

// Shift scheduling enums
export const shiftStatusEnum = pgEnum("shift_status", ["draft", "published"]);
export const shiftRequestTypeEnum = pgEnum("shift_request_type", [
	"swap",
	"assignment",
	"pickup",
]);
export const shiftRequestStatusEnum = pgEnum("shift_request_status", [
	"pending",
	"approved",
	"rejected",
	"cancelled",
]);
export const shiftRecurrenceTypeEnum = pgEnum("shift_recurrence_type", [
	"daily",
	"weekly",
	"biweekly",
	"monthly",
	"custom",
]);

// Project enums
export const projectStatusEnum = pgEnum("project_status", [
	"planned",
	"active",
	"paused",
	"completed",
	"archived",
]);
export const projectAssignmentTypeEnum = pgEnum("project_assignment_type", [
	"team",
	"employee",
]);
// An open task takes bookings; a done task keeps its bookings and takes no new ones (#872).
export const projectTaskStateEnum = pgEnum("project_task_state", [
	"open",
	"done",
]);

// Time regulation enums
export const timeRegulationViolationTypeEnum = pgEnum(
	"time_regulation_violation_type",
	[
		"max_daily",
		"max_weekly",
		"max_uninterrupted",
		"break_required",
		"rest_period", // ArbZG: 11-hour rest period violation
		"overtime_daily", // ArbZG: Daily overtime threshold exceeded
		"overtime_weekly", // ArbZG: Weekly overtime threshold exceeded
		"overtime_monthly", // ArbZG: Monthly overtime threshold exceeded
		// JArbSchG youth protection (#1993, migration 0335); kinds match `jarbschgRules`.
		"jarbschg_daily_max",
		"jarbschg_weekly_max",
		"jarbschg_days_per_week",
		"jarbschg_rest_period",
		"jarbschg_uninterrupted",
		"jarbschg_break",
		"jarbschg_night_work",
		"jarbschg_saturday_work",
		"jarbschg_sunday_work",
		"jarbschg_holiday_work",
		"jarbschg_holiday_prohibited",
		"jarbschg_shift_span",
	],
);

// Rest period enforcement mode
export const restPeriodEnforcementEnum = pgEnum("rest_period_enforcement", [
	"block", // Hard block clock-in until rest period satisfied (requires approval)
	"warn", // Show warning but allow clock-in; log violation
	"none", // No enforcement, no warnings
]);

// Presence policy enums
export const workLocationTypeEnum = pgEnum("work_location_type", [
	"office",
	"home",
	"remote",
	"other",
]);

export const presenceModeEnum = pgEnum("presence_mode", [
	"minimum_count",
	"fixed_days",
]);

export const presenceEnforcementEnum = pgEnum("presence_enforcement", [
	"block",
	"warn",
	"none",
]);

export const presenceEvaluationPeriodEnum = pgEnum(
	"presence_evaluation_period",
	["weekly", "biweekly", "monthly"],
);

// Compliance exception type
export const complianceExceptionTypeEnum = pgEnum("compliance_exception_type", [
	"rest_period", // Exception for 11-hour rest period
	"overtime_daily", // Exception for daily overtime
	"overtime_weekly", // Exception for weekly overtime
	"overtime_monthly", // Exception for monthly overtime
]);

// Compliance exception status
export const complianceExceptionStatusEnum = pgEnum(
	"compliance_exception_status",
	[
		"pending", // Awaiting manager approval
		"approved", // Approved by manager
		"rejected", // Rejected by manager
		"expired", // Pre-approval expired (24h passed)
		"used", // Exception was used (employee clocked in using it)
	],
);

// Surcharge enums
export const surchargeRuleTypeEnum = pgEnum("surcharge_rule_type", [
	"day_of_week",
	"time_window",
	"date_based",
]);

// Water intake / hydration tracking enums
export const waterIntakeSourceEnum = pgEnum("water_intake_source", [
	"reminder_action",
	"manual",
	"widget",
]);

// Export status enum
export const exportStatusEnum = pgEnum("export_status", [
	"pending",
	"processing",
	"completed",
	"failed",
]);

// Invite code status enum
export const inviteCodeStatusEnum = pgEnum("invite_code_status", [
	"active",
	"paused",
	"expired",
	"archived",
]);

// Member status enum (for pending member approval flow)
export const memberStatusEnum = pgEnum("member_status", [
	"pending", // awaiting admin approval
	"approved", // active member
	"rejected", // invitation rejected
	"suspended", // temporarily disabled
]);

// Payroll export status enum
export const payrollExportStatusEnum = pgEnum("payroll_export_status", [
	"pending",
	"processing",
	"completed",
	"failed",
]);

// Travel expense enums
export const travelExpenseTypeEnum = pgEnum("travel_expense_type", [
	"receipt",
	"mileage",
	"per_diem",
]);

export const travelExpenseClaimStatusEnum = pgEnum(
	"travel_expense_claim_status",
	["draft", "submitted", "approved", "rejected"],
);

export const travelExpenseDecisionActionEnum = pgEnum(
	"travel_expense_decision_action",
	["approved", "rejected"],
);

// ============================================
// SCHEDULED EXPORT ENUMS
// ============================================

// Schedule frequency type (preset intervals or custom cron)
export const scheduledExportScheduleTypeEnum = pgEnum(
	"scheduled_export_schedule_type",
	["daily", "weekly", "monthly", "quarterly", "cron"],
);

// Report type for scheduled exports
export const scheduledExportReportTypeEnum = pgEnum(
	"scheduled_export_report_type",
	["payroll_export", "data_export", "audit_report"],
);

// Delivery method
export const scheduledExportDeliveryMethodEnum = pgEnum(
	"scheduled_export_delivery_method",
	["s3_only", "email_only", "s3_and_email"],
);

// Date range calculation strategy
export const scheduledExportDateRangeStrategyEnum = pgEnum(
	"scheduled_export_date_range_strategy",
	[
		"previous_day",
		"previous_week",
		"previous_month",
		"previous_quarter",
		"custom_offset",
	],
);

// Execution status
export const scheduledExportExecutionStatusEnum = pgEnum(
	"scheduled_export_execution_status",
	["pending", "processing", "completed", "failed"],
);

// ============================================
// SKILL & QUALIFICATION ENUMS
// ============================================

// Skill categories for organization skill catalog
export const skillCategoryEnum = pgEnum("skill_category", [
	"safety", // Safety certifications (e.g., First Aid, Fire Safety)
	"equipment", // Equipment operation (e.g., Forklift, Crane)
	"certification", // Professional certifications (e.g., Food Safety)
	"training", // Training completions
	"language", // Language proficiency
	"custom", // Custom category (uses customCategoryName field)
]);
