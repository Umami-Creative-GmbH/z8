/**
 * Audit Logger
 *
 * Centralized audit logging for tracking important actions in the system.
 * Logs are structured, persisted to database, and can be sent to external logging services.
 */

import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { env } from "@/env";
import { createLogger } from "@/lib/logger";

const logger = createLogger("AuditLog");

export enum AuditAction {
	// Manager Operations
	MANAGER_ASSIGNED = "manager.assigned",
	MANAGER_REMOVED = "manager.removed",
	MANAGER_PRIMARY_CHANGED = "manager.primary_changed",

	// Permission Operations
	PERMISSION_GRANTED = "permission.granted",
	PERMISSION_REVOKED = "permission.revoked",

	// Work Schedule Operations
	SCHEDULE_CREATED = "schedule.created",
	SCHEDULE_UPDATED = "schedule.updated",

	// Team Operations
	TEAM_CREATED = "team.created",
	TEAM_UPDATED = "team.updated",
	TEAM_DELETED = "team.deleted",
	TEAM_MEMBER_ADDED = "team.member_added",
	TEAM_MEMBER_REMOVED = "team.member_removed",

	// Employee Operations
	EMPLOYEE_CREATED = "employee.created",
	EMPLOYEE_UPDATED = "employee.updated",
	EMPLOYEE_DEACTIVATED = "employee.deactivated",
	EMPLOYEE_REACTIVATED = "employee.reactivated",
	/** Accepting an invitation did not copy the draft's personnel number another employee held (#1197). */
	EMPLOYEE_PERSONNEL_NUMBER_DROPPED = "employee.personnel_number_dropped",
	/** A former employee regained a membership but stays off the roster, so joining discarded the invitation draft (#1665). */
	EMPLOYEE_INVITATION_DRAFT_NOT_APPLIED = "employee.invitation_draft_not_applied",
	/** A contractor invitation's planned engagement end was not scheduled as planned when they joined (#1995). */
	EMPLOYEE_PLANNED_ENGAGEMENT_END_NOT_APPLIED = "employee.planned_engagement_end_not_applied",
	/** A contractor invitation's first compensation terms were not written when they joined (#1935). */
	EMPLOYEE_INVITATION_CONTRACTOR_TERMS_NOT_APPLIED = "employee.invitation_contractor_terms_not_applied",
	/** An External Contractor's compensation terms were set or ended from a date (#1998). */
	CONTRACTOR_TERMS_SET = "employee.contractor_terms_set",
	CONTRACTOR_TERMS_ENDED = "employee.contractor_terms_ended",
	/** An External Contractor's company, VAT ID or PO reference changed (#1998). */
	CONTRACTOR_DETAILS_UPDATED = "employee.contractor_details_updated",

	// Organization Operations
	ORGANIZATION_CREATED = "organization.created",
	EMPLOYEE_EMPLOYMENT_START_CORRECTED = "employee.employment_start_corrected",
	EMPLOYEE_TRACKING_DATE_CHANGED = "employee.tracking_date_changed",
	ORGANIZATION_TRACKING_DATES_CHANGED = "organization.tracking_dates_changed",
	INVITATION_SENT = "invitation.sent",
	INVITATION_ACCEPTED = "invitation.accepted",

	// Time Entry Operations
	TIME_ENTRY_CREATED = "time_entry.created",
	TIME_ENTRY_CORRECTED = "time_entry.corrected",
	TIME_ENTRY_CHAIN_VERIFIED = "time_entry.chain_verified",

	// Absence Operations
	ABSENCE_REQUESTED = "absence.requested",
	ABSENCE_APPROVED = "absence.approved",
	ABSENCE_REJECTED = "absence.rejected",
	ABSENCE_CANCELLED = "absence.cancelled",
	/** An attached sick note turned "without certificate" into "with certificate" (#982). */
	ABSENCE_SICK_DETAIL_CHANGED = "absence.sick_detail_changed",
	/** An absence's deputy was named, changed or removed (#1011). */
	ABSENCE_DEPUTY_CHANGED = "absence.deputy_changed",

	// Requests to change or cancel an approved absence (#1190)
	ABSENCE_CHANGE_SUBMITTED = "absence_change.submitted",
	ABSENCE_CHANGE_APPROVED = "absence_change.approved",
	ABSENCE_CHANGE_REJECTED = "absence_change.rejected",
	ABSENCE_CHANGE_WITHDRAWN = "absence_change.withdrawn",
	ABSENCE_CHANGE_OBSOLETE = "absence_change.obsolete",
	ABSENCE_CHANGE_EXPIRED = "absence_change.expired",

	// Balance adjustments (#993): opening balances and overtime payouts
	BALANCE_ADJUSTMENT_RECORDED = "balance_adjustment.recorded",
	BALANCE_ADJUSTMENT_CANCELLED = "balance_adjustment.cancelled",

	// Approval Operations
	APPROVAL_SUBMITTED = "approval.submitted",
	APPROVAL_APPROVED = "approval.approved",
	APPROVAL_REJECTED = "approval.rejected",

	// Approval chain events. Their rows store the actor in employee_id: a closed set, never add one.
	APPROVAL_POLICY_MATCHED = "approval_policy.matched",
	APPROVAL_POLICY_NO_MATCH_FALLBACK = "approval_policy.no_match_fallback",
	APPROVAL_CHAIN_CREATED = "approval_chain.created",
	APPROVAL_CHAIN_APPROVED = "approval_chain.approved",
	APPROVAL_CHAIN_REJECTED = "approval_chain.rejected",
	APPROVAL_CHAIN_STAGE_REQUEST_CREATED = "approval_chain.stage_request_created",
	APPROVAL_CHAIN_STAGE_APPROVED = "approval_chain.stage_approved",
	APPROVAL_CHAIN_STAGE_AUTO_APPROVED = "approval_chain.stage_auto_approved",
	APPROVAL_CHAIN_STAGE_REJECTED = "approval_chain.stage_rejected",
	/** Written by `scripts/approval-workflow-rollout.ts`. */
	APPROVAL_WORKFLOW_ROLLOUT_MODE_CHANGED = "approval_workflow.rollout_mode_changed",
	TRAVEL_EXPENSE_DRAFT_CREATED = "travel_expense.draft_created",
	TRAVEL_EXPENSE_DRAFT_DELETED = "travel_expense.draft_deleted",
	TRAVEL_EXPENSE_SUBMITTED = "travel_expense.submitted",
	TRAVEL_EXPENSE_CONVERSION_RECORDED = "travel_expense.conversion_recorded",
	TRAVEL_EXPENSE_CONVERSION_REMOVED = "travel_expense.conversion_removed",
	TRAVEL_EXPENSE_REIMBURSEMENT_CURRENCY_UPDATED = "travel_expense.reimbursement_currency_updated",
	TRAVEL_EXPENSE_REIMBURSEMENT_CHANNEL_CHANGED = "travel_expense.reimbursement_channel_changed",
	TRAVEL_EXPENSE_POLICY_VERSION_ACTIVATED = "travel_expense.policy_version_activated",
	TRAVEL_EXPENSE_POLICY_VERSION_WITHDRAWN = "travel_expense.policy_version_withdrawn",
	TRAVEL_EXPENSE_REFERENCE_RATE_APPROVED = "travel_expense.reference_rate_approved",
	TRAVEL_EXPENSE_REFERENCE_RATE_REVOKED = "travel_expense.reference_rate_revoked",
	TRAVEL_EXPENSE_RECEIPT_EXCEPTIONS_CHANGED = "travel_expense.receipt_exceptions_changed",
	TRAVEL_EXPENSE_RETURNED = "travel_expense.returned",
	TRAVEL_EXPENSE_WITHDRAWN = "travel_expense.withdrawn",
	TRAVEL_EXPENSE_REOPENED = "travel_expense.reopened",
	TRAVEL_EXPENSE_REIMBURSEMENT_RECORDED = "travel_expense.reimbursement_recorded",
	TRAVEL_EXPENSE_PROJECT_EXCEPTION_AUTHORIZED = "travel_expense.project_exception_authorized",
	TRAVEL_EXPENSE_EXPORT_CREATED = "travel_expense.export_created",
	TRAVEL_EXPENSE_EXPORT_RETRIED = "travel_expense.export_retried",
	TRAVEL_EXPENSE_EXPORT_CANCELLED = "travel_expense.export_cancelled",
	TRAVEL_EXPENSE_EXPORT_DOWNLOADED = "travel_expense.export_downloaded",
	TRAVEL_EXPENSE_ADJUSTMENT_CREATED = "travel_expense.adjustment_created",
	TRAVEL_EXPENSE_LEGACY_DRAFT_CONVERTED = "travel_expense.legacy_draft_converted",
	TRAVEL_EXPENSE_RECOVERY_RECORDED = "travel_expense.recovery_recorded",
	TRAVEL_EXPENSE_ALLOWANCE_OVERRIDE_AUTHORIZED = "travel_expense.allowance_override_authorized",
	TRAVEL_EXPENSE_ALLOWANCE_OVERRIDE_REVOKED = "travel_expense.allowance_override_revoked",
	TRAVEL_EXPENSE_PAYROLL_RUN_REPORT_REMOVED = "travel_expense.payroll_run_report_removed",
	// #853: a payroll run confirmed as paid recorded the report's reimbursement.
	TRAVEL_EXPENSE_PAYROLL_RUN_REPORT_CONFIRMED = "travel_expense.payroll_run_report_confirmed",

	// German statutory compliance (#2017): an org admin changed the organization's statutory
	// preferences (warning tiers, JArbSchG publish block, working-student daytime band).
	STATUTORY_PREFERENCES_UPDATED = "statutory.preferences_updated",
	// Maternity protection records (#2115): logged with event type, actor, time and record id only.
	STATUTORY_PROTECTION_RECORD_CREATED = "statutory.protection_record_created",
	STATUTORY_PROTECTION_RECORD_VOIDED = "statutory.protection_record_voided",
	// A declaration or revocation for a protection record (#2116): logged as sparsely.
	STATUTORY_PROTECTION_DECLARATION_RECORDED = "statutory.protection_declaration_recorded",
	STATUTORY_PROTECTION_REVOCATION_RECORDED = "statutory.protection_revocation_recorded",
	// An exception for a protection record recorded, ended or an ending withdrawn (#2119), or voided (#2121).
	STATUTORY_PROTECTION_EXCEPTION_RECORDED = "statutory.protection_exception_recorded",
	STATUTORY_PROTECTION_EXCEPTION_ENDED = "statutory.protection_exception_ended",
	STATUTORY_PROTECTION_EXCEPTION_ENDING_WITHDRAWN = "statutory.protection_exception_ending_withdrawn",
	STATUTORY_PROTECTION_EXCEPTION_VOIDED = "statutory.protection_exception_voided",

	// Approval Escalation Management
	APPROVAL_ESCALATION_POLICY_UPDATED = "approval_escalation.policy_updated",
	APPROVAL_ESCALATION_CONFLICTS_REVIEWED = "approval_escalation.conflicts_reviewed",
	APPROVAL_ESCALATION_ATTENTION_DISPOSED = "approval_escalation.attention_disposed",
	APPROVAL_ESCALATION_TRANSFERRED = "approval_escalation.transferred",
	// "Deputies can decide approvals" turned on or off (#1015)
	APPROVAL_SETTING_DEPUTY_DECISIONS_CHANGED = "approval_setting.deputy_decisions_changed",
	APPROVAL_SETTING_TRIAGE_CHANGED = "approval_setting.triage_changed",

	// Vacation Operations
	VACATION_CARRYOVER_APPLIED = "vacation.carryover_applied",
	VACATION_CARRYOVER_EXPIRED = "vacation.carryover_expired",
	VACATION_ALLOWANCE_UPDATED = "vacation.allowance_updated",
	// An employee's direct vacation policy changed in the allowance editor (#2200)
	VACATION_POLICY_ASSIGNMENT_UPDATED = "vacation.policy_assignment_updated",
	// HR restored historical leave or documented why its expiry stands (#2087)
	VACATION_LEAVE_LOSS_REVIEWED = "vacation.leave_loss_reviewed",
	/** A leave notice's deadline was corrected and the days it expired restored (#2086). */
	VACATION_CARRYOVER_EXPIRY_REVERSED = "vacation.carryover_expiry_reversed",
	VACATION_HISTORICAL_USAGE_REVIEWED = "vacation.historical_usage_reviewed",
	VACATION_HISTORICAL_USAGE_RECONCILED = "vacation.historical_usage_reconciled",

	// Authentication Operations
	LOGIN_SUCCESS = "auth.login_success",
	LOGIN_FAILED = "auth.login_failed",
	LOGOUT = "auth.logout",
	PASSWORD_CHANGED = "auth.password_changed",
	TWO_FACTOR_ENABLED = "auth.two_factor_enabled",
	TWO_FACTOR_DISABLED = "auth.two_factor_disabled",

	// Organization MFA policy
	MFA_POLICY_CHANGED = "mfa.policy_changed",
	MFA_ACTIVATION_ACKNOWLEDGED = "mfa.activation_acknowledged",
	MFA_DEADLINE_ASSIGNED = "mfa.deadline_assigned",
	MFA_ACCESS_ALLOWED = "mfa.access_allowed",
	MFA_ACCESS_DENIED = "mfa.access_denied",
	MFA_QUALIFYING_AUTHENTICATION = "mfa.qualifying_authentication",
	MFA_BACKUP_CODE_RECOVERY = "mfa.backup_code_recovery",
	// Written by the database triggers of migration 0258.
	MFA_AUTHENTICATION_INVALIDATED = "mfa.authentication_invalidated",

	// Payroll Access Grant Operations
	PAYROLL_ACCESS_GRANT_CREATED = "payroll_access.grant_created",
	PAYROLL_ACCESS_GRANT_CHANGED = "payroll_access.grant_changed",
	PAYROLL_ACCESS_GRANT_REVOKED = "payroll_access.grant_revoked",

	// Payroll Export Operations (#851)
	PAYROLL_EXPENSE_WAGE_TYPE_CHANGED = "payroll_export.expense_wage_type_changed",
	// #852
	PAYROLL_RUN_DISCARDED = "payroll_export.payroll_run_discarded",
	// #1896: an employee's days were settled or unsettled (payroll-export ADR 0004)
	PAYROLL_DAYS_SETTLED = "payroll_export.days_settled",
	PAYROLL_DAYS_UNSETTLED = "payroll_export.days_unsettled",

	// Payroll baselines and comparisons
	PAYROLL_BASELINE_LIST = "payroll_baseline.list",
	PAYROLL_BASELINE_INSPECT = "payroll_baseline.inspect",
	PAYROLL_COMPARISON_PREPARE = "payroll_comparison.prepare",
	PAYROLL_COMPARISON_VIEW = "payroll_comparison.view",
	PAYROLL_COMPARISON_DOWNLOAD = "payroll_comparison.download",

	WORK_POLICY_RETIRED = "work_policy.retired",
	EMPLOYEE_ON_CALL_FRAME_CHANGED = "employee_on_call_frame.changed",
	IMPORT_CSV_MAPPING_CHANGED = "import_csv_mapping_changed",

	// Position Capture Operations (#825)
	POSITION_CAPTURE_SETTINGS_CHANGED = "position_capture.settings_changed",
	POSITION_CAPTURE_ASSIGNMENT_SET = "position_capture.assignment_set",
	POSITION_CAPTURE_ASSIGNMENT_REMOVED = "position_capture.assignment_removed",

	// Vehicle Use Enablement Operations (#1119)
	VEHICLE_USE_SETTINGS_CHANGED = "vehicle_use.settings_changed",
	VEHICLE_USE_ASSIGNMENT_SET = "vehicle_use.assignment_set",
	VEHICLE_USE_ASSIGNMENT_REMOVED = "vehicle_use.assignment_removed",

	// Driving licence intended-driver assignments (#1423)
	DRIVING_LICENCE_INTENDED_DRIVER_SET = "driving_licence.intended_driver_set",
	DRIVING_LICENCE_INTENDED_DRIVER_REMOVED = "driving_licence.intended_driver_removed",

	// Deactivation consequences (#1440); metadata carries `{ reason, deactivationId }`
	SHIFT_UNASSIGNED = "shift.unassigned",
	DRIVING_AUTHORIZATION_ENDED = "driving_authorization.ended",
	DRIVING_LICENCE_VERIFIER_REVOKED = "driving_licence.verifier_revoked",
	// Approval duties of a deactivation (#1437 review): a handover task, a review raised
	APPROVAL_DUTY_HANDED_OVER = "approval_duty.handed_over",
	APPROVAL_DUTY_REVIEW_RAISED = "approval_duty.review_raised",
	// A reactivation closes the deactivation's open reviews and obsoletes its undelivered tasks
	DEACTIVATION_FOLLOW_UP_CLOSED = "deactivation.follow_up_closed",

	// Expense Officer Grant Operations
	EXPENSE_OFFICER_GRANT_CREATED = "expense_officer.grant_created",
	EXPENSE_OFFICER_GRANT_CHANGED = "expense_officer.grant_changed",
	EXPENSE_OFFICER_GRANT_REVOKED = "expense_officer.grant_revoked",

	// Personnel File Operations (#865)
	PERSONNEL_FILE_DOCUMENT_UPLOADED = "personnel_file.document_uploaded",
	PERSONNEL_FILE_DOCUMENT_UPDATED = "personnel_file.document_updated",
	PERSONNEL_FILE_VISIBILITY_CHANGED = "personnel_file.visibility_changed",
	PERSONNEL_FILE_DOCUMENT_DELETED = "personnel_file.document_deleted",
	PERSONNEL_FILE_DOCUMENT_VIEWED = "personnel_file.document_viewed",
	PERSONNEL_FILE_DOCUMENT_DOWNLOADED = "personnel_file.document_downloaded",
	// Personnel file officer grants (#866)
	PERSONNEL_FILE_GRANT_CREATED = "personnel_file.grant_created",
	PERSONNEL_FILE_GRANT_CHANGED = "personnel_file.grant_changed",
	PERSONNEL_FILE_GRANT_REVOKED = "personnel_file.grant_revoked",
	// Payslip batches (#868)
	PERSONNEL_FILE_PAYSLIP_BATCH_CONFIRMED = "personnel_file.payslip_batch_confirmed",
	PERSONNEL_FILE_DOCUMENT_PURGED = "personnel_file.document_purged",
	PERSONNEL_FILE_RETENTION_CHANGED = "personnel_file.retention_changed",
	// Closed months (#762), written in the close's or reopening's transaction
	CLOSED_MONTH_CLOSED = "closed_month.closed",
	CLOSED_MONTH_REOPENED = "closed_month.reopened",
	CLOSED_MONTH_SETTINGS_CHANGED = "closed_month.settings_changed",
	// Period submissions (#805), written in the transaction of the change
	PERIOD_SUBMISSION_SUBMITTED = "period_submission.submitted",
	PERIOD_SUBMISSION_APPROVED = "period_submission.approved",
	/** One stage of a multi-stage chain approved; the submission stays pending. */
	PERIOD_SUBMISSION_STAGE_APPROVED = "period_submission.stage_approved",
	PERIOD_SUBMISSION_REJECTED = "period_submission.rejected",
	/** By the employee (#1060) or automatically after a change (#1062): see `closedCause`. */
	PERIOD_SUBMISSION_WITHDRAWN = "period_submission.withdrawn",
	/** An approval that went out of date after a change (#1062). */
	PERIOD_SUBMISSION_OUTDATED = "period_submission.outdated",
	// Personnel file ZIP download (#871)
	PERSONNEL_FILE_ZIP_DOWNLOADED = "personnel_file.zip_downloaded",
	PERSONNEL_FILE_ZIP_DOWNLOAD_ABORTED = "personnel_file.zip_download_aborted",
	// Sick notes linked to or unlinked from an absence by an officer (#984)
	PERSONNEL_FILE_SICK_NOTE_LINKED = "personnel_file.sick_note_linked",
	PERSONNEL_FILE_SICK_NOTE_UNLINKED = "personnel_file.sick_note_unlinked",
	// A certificate naming (or changing) the employee skill it proves, or no longer naming one (#1144)
	PERSONNEL_FILE_SKILL_CERTIFICATE_LINKED = "personnel_file.skill_certificate_linked",
	PERSONNEL_FILE_SKILL_CERTIFICATE_UNLINKED = "personnel_file.skill_certificate_unlinked",
	// Document requests: one record per history event (#1307)
	PERSONNEL_FILE_DOCUMENT_REQUEST_CREATED = "personnel_file.document_request_created",
	PERSONNEL_FILE_DOCUMENT_REQUEST_EDITED = "personnel_file.document_request_edited",
	PERSONNEL_FILE_DOCUMENT_REQUEST_SUBMITTED = "personnel_file.document_request_submitted",
	PERSONNEL_FILE_DOCUMENT_REQUEST_RETURNED = "personnel_file.document_request_returned",
	PERSONNEL_FILE_DOCUMENT_REQUEST_ACCEPTED = "personnel_file.document_request_accepted",
	PERSONNEL_FILE_DOCUMENT_REQUEST_CANCELLED = "personnel_file.document_request_cancelled",
	// A purge removed the request's last document (#1408)
	PERSONNEL_FILE_DOCUMENT_REQUEST_DELETED = "personnel_file.document_request_deleted",

	// ICS Feed Operations (#991)
	ICS_FEED_CREATED = "ics_feed.created",
	ICS_FEED_REGENERATED = "ics_feed.regenerated",
	ICS_FEED_REVOKED = "ics_feed.revoked",

	// Public API key lifecycle (#763); key usage goes to the key request log instead
	API_KEY_CREATED = "api_key.created",
	API_KEY_UPDATED = "api_key.updated",
	API_KEY_REVOKED = "api_key.revoked",

	// Report share links (#806); recipient views go to the share link view log instead
	REPORT_SHARE_LINK_CREATED = "report_share_link.created",
	REPORT_SHARE_LINK_REVOKED = "report_share_link.revoked",
	REPORT_SHARE_LINK_AUTO_REVOKED = "report_share_link.auto_revoked",

	// Personal data exports (#811): who started or downloaded whose export, and which kind
	PERSONAL_DATA_EXPORT_REQUESTED = "personal_data_export.requested",
	PERSONAL_DATA_EXPORT_DOWNLOADED = "personal_data_export.downloaded",

	// Personal details (#2069, spec #2068): who changed or ended which part of whose details
	// from which day, never the values (no IBAN, BIC, account holder or insurer)
	PERSONAL_DETAILS_CHANGED = "personal_details.changed",
	PERSONAL_DETAILS_ENDED = "personal_details.ended",
	// A decider's direct change of one child (#2109); never a name or date of birth
	PERSONAL_DETAILS_CHILD_ADDED = "personal_details.child_added",
	PERSONAL_DETAILS_CHILD_CORRECTED = "personal_details.child_corrected",
	PERSONAL_DETAILS_CHILD_REMOVED = "personal_details.child_removed",
	// Personal details change requests (#2072): part, valid-from and outcome, never the values
	PERSONAL_DETAILS_REQUEST_SUBMITTED = "personal_details.request_submitted",
	PERSONAL_DETAILS_REQUEST_WITHDRAWN = "personal_details.request_withdrawn",
	PERSONAL_DETAILS_REQUEST_APPROVED = "personal_details.request_approved",
	PERSONAL_DETAILS_REQUEST_REJECTED = "personal_details.request_rejected",
	PERSONAL_DETAILS_REQUEST_CANCELLED = "personal_details.request_cancelled",

	// Emergency contacts and private phone number (#2110, spec #2107): who changed which kind
	// of entry for whom (counts and an outcome), never names, relationships or phone numbers
	EMERGENCY_CONTACTS_CHANGED = "emergency_contacts.changed",
	PRIVATE_PHONE_NUMBER_CHANGED = "private_phone_number.changed",

	// Severe disability periods (#2138, spec #2062): who recorded, changed or removed which period of
	// whose status, with its dates only. Seen only by holders of the severe disability permission.
	SEVERE_DISABILITY_PERIOD_RECORDED = "severe_disability_period.recorded",
	SEVERE_DISABILITY_PERIOD_CHANGED = "severe_disability_period.changed",
	SEVERE_DISABILITY_PERIOD_REMOVED = "severe_disability_period.removed",
	// HR's decision on a historical § 208 difference of a committed leave year (#2141): years and day
	// counts only, under the same entity type and restrictions as the periods.
	SEVERE_DISABILITY_LEAVE_REVIEWED = "severe_disability_period.leave_reviewed",
	// Already granted § 208 days (#2140): the leave year and the days stated, under the same entity
	// type, so every reader hides and never exports them like the periods' entries.
	SEVERE_DISABILITY_ALREADY_GRANTED_SET = "severe_disability_already_granted.set",

	// Go-live group (#1513): chosen teams, and go-live exclusions with their reason
	GO_LIVE_GROUP_TEAMS_CHANGED = "go_live.group_teams_changed",
	GO_LIVE_EXCLUSION_CREATED = "go_live.exclusion_created",
	GO_LIVE_EXCLUSION_LIFTED = "go_live.exclusion_lifted",

	// App Access Operations
	APP_ACCESS_GRANTED = "app_access.granted",
	APP_ACCESS_REVOKED = "app_access.revoked",
	APP_ACCESS_DENIED = "app_access.denied",

	// Surcharge Operations
	SURCHARGE_MODEL_CREATED = "surcharge.model_created",
	SURCHARGE_MODEL_UPDATED = "surcharge.model_updated",
	SURCHARGE_MODEL_DELETED = "surcharge.model_deleted",
	SURCHARGE_RULE_CREATED = "surcharge.rule_created",
	SURCHARGE_RULE_UPDATED = "surcharge.rule_updated",
	SURCHARGE_RULE_DELETED = "surcharge.rule_deleted",
	SURCHARGE_ASSIGNMENT_CREATED = "surcharge.assignment_created",
	SURCHARGE_ASSIGNMENT_DELETED = "surcharge.assignment_deleted",
	SURCHARGE_CALCULATION_CREATED = "surcharge.calculation_created",
	SURCHARGE_CALCULATION_RECALCULATED = "surcharge.calculation_recalculated",

	// Customer Operations
	CUSTOMER_CREATED = "customer.created",
	CUSTOMER_UPDATED = "customer.updated",
	CUSTOMER_DELETED = "customer.deleted",

	// Project Operations
	PROJECT_CREATED = "project.created",
	PROJECT_UPDATED = "project.updated",
	PROJECT_STATUS_CHANGED = "project.status_changed",
	PROJECT_ARCHIVED = "project.archived",
	PROJECT_MANAGER_ASSIGNED = "project.manager_assigned",
	PROJECT_MANAGER_REMOVED = "project.manager_removed",
	PROJECT_ASSIGNMENT_ADDED = "project.assignment_added",
	PROJECT_ASSIGNMENT_REMOVED = "project.assignment_removed",
	PROJECT_TASK_CREATED = "project.task_created",
	PROJECT_TASK_UPDATED = "project.task_updated",
	PROJECT_TASK_DONE = "project.task_done",
	PROJECT_TASK_REOPENED = "project.task_reopened",
	PROJECT_TASK_DELETED = "project.task_deleted",
	PROJECT_TEMPLATE_CREATED = "project_template.created",
	PROJECT_TEMPLATE_UPDATED = "project_template.updated",
	PROJECT_TEMPLATE_DELETED = "project_template.deleted",
	WORK_PERIOD_PROJECT_ASSIGNED = "work_period.project_assigned",
	WORK_PERIOD_PROJECT_UNASSIGNED = "work_period.project_unassigned",

	// Billable Time Operations (#768; not the Z8 subscription)
	BILLABLE_RATE_SET = "billable_time.rate_set",
	BILLABLE_RATE_ENDED = "billable_time.rate_ended",
	COST_RATE_SET = "billable_time.cost_rate_set",
	COST_RATE_ENDED = "billable_time.cost_rate_ended",
	ACCOUNTING_CONNECTION_CREATED = "billable_time.accounting_connection_created",
	ACCOUNTING_CONNECTION_REPLACED = "billable_time.accounting_connection_replaced",
	ACCOUNTING_CONNECTION_UPDATED = "billable_time.accounting_connection_updated",
	ACCOUNTING_CONNECTION_REMOVED = "billable_time.accounting_connection_removed",
	CONTACT_LINK_SET = "billable_time.contact_link_set",
	CONTACT_LINK_REMOVED = "billable_time.contact_link_removed",
	CUSTOMER_TAX_TREATMENT_SET = "billable_time.customer_tax_treatment_set",
	CUSTOMER_TAX_TREATMENT_CLEARED = "billable_time.customer_tax_treatment_cleared",
	INVOICE_DRAFT_STARTED = "billable_time.invoice_draft_started",
	INVOICE_DRAFT_CREATED = "billable_time.invoice_draft_created",
	INVOICE_DRAFT_FAILED = "billable_time.invoice_draft_failed",
	INVOICE_DRAFT_RELEASED = "billable_time.invoice_draft_released",
	/** Written before resolutions existed (#1499); kept for the history. */
	INVOICED_WORK_MARK_CLEARED = "billable_time.invoiced_work_mark_cleared",
	INVOICED_WORK_MARK_RESOLVED = "billable_time.invoiced_work_mark_resolved",

	// Custom field definitions (#817)
	CUSTOM_FIELD_CREATED = "custom_field.created",
	CUSTOM_FIELD_RENAMED = "custom_field.renamed",
	CUSTOM_FIELD_UPDATED = "custom_field.updated",
	CUSTOM_FIELD_REORDERED = "custom_field.reordered",
	CUSTOM_FIELD_ARCHIVED = "custom_field.archived",
	CUSTOM_FIELD_RESTORED = "custom_field.restored",
	CUSTOM_FIELD_OPTION_ADDED = "custom_field.option_added",
	CUSTOM_FIELD_OPTION_RENAMED = "custom_field.option_renamed",
	CUSTOM_FIELD_OPTION_REORDERED = "custom_field.option_reordered",
	CUSTOM_FIELD_OPTION_ARCHIVED = "custom_field.option_archived",
	CUSTOM_FIELD_OPTION_RESTORED = "custom_field.option_restored",
	// Custom field values (#818): on the employee, project or customer record.
	CUSTOM_FIELD_VALUE_SET = "custom_field_value.set",
	CUSTOM_FIELD_VALUE_CHANGED = "custom_field_value.changed",
	CUSTOM_FIELD_VALUE_CLEARED = "custom_field_value.cleared",
	// Tracked custom field history (#819): dated entries added, corrected or deleted.
	CUSTOM_FIELD_VALUE_HISTORY_ADDED = "custom_field_value.history_added",
	CUSTOM_FIELD_VALUE_HISTORY_CORRECTED = "custom_field_value.history_corrected",
	CUSTOM_FIELD_VALUE_HISTORY_DELETED = "custom_field_value.history_deleted",

	// Location Operations
	LOCATION_CREATED = "location.created",
	LOCATION_UPDATED = "location.updated",
	LOCATION_DELETED = "location.deleted",
	LOCATION_EMPLOYEE_ASSIGNED = "location.employee_assigned",
	LOCATION_EMPLOYEE_REMOVED = "location.employee_removed",
	SUBAREA_CREATED = "subarea.created",
	SUBAREA_UPDATED = "subarea.updated",
	SUBAREA_DELETED = "subarea.deleted",
	SUBAREA_EMPLOYEE_ASSIGNED = "subarea.employee_assigned",
	SUBAREA_EMPLOYEE_REMOVED = "subarea.employee_removed",
	// Assigned locations (#858): where an employee works, distinct from supervisors
	ASSIGNED_LOCATION_ADDED = "location.assigned_employee_added",
	ASSIGNED_LOCATION_REMOVED = "location.assigned_employee_removed",

	// Kiosk PINs and kiosk-only employees (#857)
	KIOSK_PIN_ISSUED = "kiosk_pin.issued",
	KIOSK_PIN_RESET = "kiosk_pin.reset",
	KIOSK_PIN_UNLOCKED = "kiosk_pin.unlocked",
	KIOSK_PIN_CHANGED = "kiosk_pin.changed",
	KIOSK_ONLY_EMPLOYEE_CREATED = "kiosk_only_employee.created",
	KIOSK_ONLY_EMPLOYEE_EMAIL_ADDED = "kiosk_only_employee.email_added",

	// Kiosk badges (#1364); never the credential or the PDF
	KIOSK_BADGE_ISSUED = "kiosk_badge.issued",
	KIOSK_BADGE_REPLACED = "kiosk_badge.replaced",
	KIOSK_BADGE_REVOKED = "kiosk_badge.revoked",

	// Kiosk fobs (#1505); never the full serial number
	KIOSK_FOB_REGISTERED = "kiosk_fob.registered",
	KIOSK_FOB_ENDED = "kiosk_fob.ended",

	// Kiosk enrolment (#859)
	KIOSK_CREATED = "kiosk.created",
	KIOSK_UPDATED = "kiosk.updated",
	KIOSK_PAIRING_CODE_ISSUED = "kiosk.pairing_code_issued",
	KIOSK_PAIRED = "kiosk.paired",
	KIOSK_TOKEN_ROTATED = "kiosk.token_rotated",
	KIOSK_REVOKED = "kiosk.revoked",

	// Organization vehicles (#1118); assigned driver changes are part of an update
	VEHICLE_CREATED = "vehicle.created",
	VEHICLE_UPDATED = "vehicle.updated",
	VEHICLE_ARCHIVED = "vehicle.archived",
	VEHICLE_RESTORED = "vehicle.restored",
	VEHICLE_DELETED = "vehicle.deleted",
	VEHICLE_PHOTO_ADDED = "vehicle.photo_added",
	VEHICLE_PHOTO_REMOVED = "vehicle.photo_removed",

	// Equipment photos (#2104): who added or removed which photo, and cover choices.
	// Entity is the photographed equipment type or item.
	EQUIPMENT_PHOTO_ADDED = "equipment.photo_added",
	EQUIPMENT_PHOTO_REMOVED = "equipment.photo_removed",
	EQUIPMENT_PHOTO_COVER_CHOSEN = "equipment.photo_cover_chosen",
	// Item correction (#2167): old and new identifier, serial number and type of one item.
	EQUIPMENT_ITEM_UPDATED = "equipment.item_updated",

	// Scheduled exports (#988): the schedule lifecycle and one entry per run. Automatic
	// actions are attributed to the schedule owner.
	SCHEDULED_EXPORT_CREATED = "scheduled_export.created",
	SCHEDULED_EXPORT_UPDATED = "scheduled_export.updated",
	SCHEDULED_EXPORT_DELETED = "scheduled_export.deleted",
	SCHEDULED_EXPORT_PAUSED = "scheduled_export.paused",
	SCHEDULED_EXPORT_RESUMED = "scheduled_export.resumed",
	SCHEDULED_EXPORT_RUN_REQUESTED = "scheduled_export.run_requested",
	SCHEDULED_EXPORT_OWNER_CHANGED = "scheduled_export.owner_changed",
	SCHEDULED_EXPORT_DELIVERED = "scheduled_export.delivered",
	SCHEDULED_EXPORT_RUN_FAILED = "scheduled_export.run_failed",

	// Audit Pack Operations
	AUDIT_PACK_CREATED = "audit_pack.created",
	AUDIT_PACK_DOWNLOADED = "audit_pack.downloaded",
	AUDIT_PACK_RETRY_REQUESTED = "audit_pack.retry_requested",

	// Works Council Operations
	WORKS_COUNCIL_PORTAL_VIEWED = "works_council.portal_viewed",
	WORKS_COUNCIL_SETTINGS_UPDATED = "works_council.settings_updated",
	WORKS_COUNCIL_EXPORT_REQUESTED = "works_council.export_requested",
	WORKS_COUNCIL_EXPORT_FAILED = "works_council.export_failed",

	// Implementation checklist manual confirmations (#1516)
	IMPLEMENTATION_CHECKLIST_ITEM_CONFIRMED = "implementation_checklist.item_confirmed",
	IMPLEMENTATION_CHECKLIST_ITEM_UNCONFIRMED = "implementation_checklist.item_unconfirmed",

	// Organization-owned chat installations (#2037 / #2041 / #2045 / #2046)
	CHAT_INSTALLATION_CANDIDATE_PREPARED = "chat_installation.candidate_prepared",
	CHAT_INSTALLATION_CREDENTIALS_STORED = "chat_installation.credentials_stored",
	CHAT_INSTALLATION_CREDENTIALS_ROTATED = "chat_installation.credentials_rotated",
	CHAT_INSTALLATION_INBOUND_VERIFIED = "chat_installation.inbound_verified",
	CHAT_INSTALLATION_TEST_MESSAGE_SENT = "chat_installation.test_message_sent",
	CHAT_INSTALLATION_VERIFICATION_FAILED = "chat_installation.verification_failed",
	CHAT_INSTALLATION_SWITCH_CONFIRMED = "chat_installation.switch_confirmed",
	CHAT_INSTALLATION_RETIRED = "chat_installation.retired",
	CHAT_INSTALLATION_REVOKED = "chat_installation.revoked",
	CHAT_INSTALLATION_RESTORE_STARTED = "chat_installation.restore_started",
	CHAT_INSTALLATION_RESTORED = "chat_installation.restored",
	CHAT_INSTALLATION_CLEANUP_EXHAUSTED = "chat_installation.cleanup_exhausted",
	CHAT_INSTALLATION_LEGACY_DISCONNECTED = "chat_installation.legacy_disconnected",
}

/**
 * Generic verbs older writers store as the action, each with its entity type (`entity_type:action`).
 * Not in `AuditAction`, whose values are stored as they are.
 */
export type AuditActionPair =
	| "approval_request:approve"
	| "approval_request:cancel"
	| "approval_request:escalate"
	| "approval_request:reject"
	| "approval_request:return"
	| "membership:reject"
	| "shift_request:cancel"
	| "work_period:update";

export interface AuditLogEntry {
	action: AuditAction;
	actorId: string; // User ID of who performed the action
	actorEmail?: string;
	employeeId?: string; // Employee ID if action is on behalf of an employee
	targetId?: string; // Entity ID being affected
	targetType?:
		| "employee"
		/** An invited employee's details before they join (#1579). */
		| "employee_invitation_draft"
		| "team"
		| "organization"
		| "permission"
		| "schedule"
		| "time_entry"
		| "absence"
		| "balance_adjustment"
		| "approval"
		| "approval_setting"
		| "vacation"
		| "surcharge_model"
		| "surcharge_rule"
		| "surcharge_assignment"
		| "surcharge_calculation"
		| "customer"
		| "project"
		| "project_assignment"
		| "billable_rate"
		| "cost_rate"
		| "accounting_connection"
		| "accounting_contact_link"
		| "customer_tax_treatment"
		| "invoice_draft"
		| "invoiced_work"
		| "project_task"
		| "project_template"
		| "custom_field"
		| "custom_field_option"
		| "work_period"
		| "location"
		| "subarea"
		| "location_employee"
		| "subarea_employee"
		| "kiosk"
		| "vehicle"
		| "employee_assigned_location"
		| "user"
		| "kiosk_pin"
		| "kiosk_badge"
		| "kiosk_fob"
		| "audit_pack_request"
		| "works_council_settings"
		| "works_council_export"
		| "travel_expense_policy_version"
		| "travel_expense_export"
		| "ics_feed"
		| "api_key"
		| "report_share_link"
		| "scheduled_export"
		| "personal_data_export"
		| "employee_manager"
		| "shift"
		| "driving_authorization"
		| "driving_licence_verifier"
		| "go_live_exclusion"
		/** An `employee_departure_task` or `employee_departure_review` of a deactivation. */
		| "deactivation_follow_up"
		/** A manual confirmation of an implementation checklist item (#1516). */
		| "implementation_checklist_item"
		| "chat_installation"
		/** A per-employee statutory context record whose kind the log must not reveal (#2115). */
		| "statutory_context"
		/** A severe disability period (#2138); its entries are filtered like the record itself. */
		| "severe_disability_period";
	organizationId: string;
	metadata?: Record<string, unknown>;
	changes?: Record<string, unknown>; // Before/after changes for updates
	timestamp: Date;
	ipAddress?: string;
	userAgent?: string;
}

/** `statutory_context` is written only through `AuditTrail.record`, which refuses an employee id. */
export type LoggedAuditEntry = Omit<AuditLogEntry, "targetType"> & {
	targetType?: Exclude<AuditLogEntry["targetType"], "statutory_context">;
};

/**
 * Configuration for external audit services
 */
export interface ExternalAuditConfig {
	service: "datadog" | "splunk" | "webhook" | "none";
	endpoint?: string;
	apiKey?: string;
}

/**
 * Get external audit service configuration from environment
 */
function getExternalAuditConfig(): ExternalAuditConfig {
	const service = (env.AUDIT_SERVICE as ExternalAuditConfig["service"]) || "none";
	return {
		service,
		endpoint: env.AUDIT_ENDPOINT,
		apiKey: env.AUDIT_API_KEY,
	};
}

/**
 * Send audit log to external service (DataDog, Splunk, or custom webhook)
 */
async function sendToExternalService(entry: AuditLogEntry): Promise<void> {
	const config = getExternalAuditConfig();

	if (config.service === "none" || !config.endpoint) {
		return;
	}

	try {
		const payload = {
			timestamp: entry.timestamp.toISOString(),
			action: entry.action,
			actor: {
				userId: entry.actorId,
				email: entry.actorEmail,
			},
			target: {
				type: entry.targetType,
				id: entry.targetId,
			},
			organizationId: entry.organizationId,
			metadata: entry.metadata,
			changes: entry.changes,
			context: {
				ipAddress: entry.ipAddress,
				userAgent: entry.userAgent,
			},
		};

		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};

		// Add service-specific headers
		if (config.service === "datadog" && config.apiKey) {
			headers["DD-API-KEY"] = config.apiKey;
		} else if (config.service === "splunk" && config.apiKey) {
			headers.Authorization = `Splunk ${config.apiKey}`;
		}

		await fetch(config.endpoint, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
		});
	} catch (error) {
		// Log error but don't fail the operation
		logger.error({ error, action: entry.action }, "Failed to send audit log to external service");
	}
}

/**
 * Hands an audit entry whose row is already committed to the external audit
 * service, as `logAudit` does after persisting. Fire-and-forget; never throws.
 * Stores that write their audit row inside their own transaction call it only
 * after that transaction committed (`withAuditTrail`).
 */
export function forwardAuditToExternalService(entry: AuditLogEntry): void {
	try {
		sendToExternalService(entry).catch(() => {
			// Already logged in sendToExternalService
		});
	} catch (error) {
		logger.error({ error, action: entry.action }, "Failed to forward audit log");
	}
}

/**
 * Log an audit event
 *
 * Persists to database and optionally sends to external audit service.
 * Never throws - audit logging should not break the application.
 */
export async function logAudit(entry: LoggedAuditEntry): Promise<void> {
	const logEntry = {
		...entry,
		timestamp: entry.timestamp.toISOString(),
	};

	// Always log to console/structured logger
	logger.info(logEntry, `Audit: ${entry.action}`);

	// Persist to database
	try {
		await db.insert(auditLog).values({
			organizationId: entry.organizationId, // Now stored in dedicated column for efficient org-scoped queries
			entityType: entry.targetType || "unknown",
			entityId: entry.targetId || "00000000-0000-0000-0000-000000000000", // Fallback UUID for non-entity actions
			action: entry.action,
			performedBy: entry.actorId,
			employeeId: entry.employeeId,
			changes: entry.changes ? JSON.stringify(entry.changes) : null,
			metadata: JSON.stringify({
				actorEmail: entry.actorEmail,
				...entry.metadata,
			}),
			ipAddress: entry.ipAddress,
			userAgent: entry.userAgent,
			timestamp: entry.timestamp,
		});
	} catch (error) {
		// Log error but don't fail the operation - audit logging should not break the app
		logger.error({ error, action: entry.action }, "Failed to persist audit log to database");
	}

	// Send to external service (async, fire-and-forget)
	sendToExternalService(entry).catch(() => {
		// Already logged in sendToExternalService
	});
}

/**
 * Synchronous version of logAudit for backwards compatibility
 * Deprecated: Use logAudit (async) instead
 */
export function logAuditSync(entry: LoggedAuditEntry): void {
	// Fire and forget - don't await
	logAudit(entry).catch((error) => {
		logger.error({ error }, "Failed to log audit entry");
	});
}

/**
 * Common parameters for audit context (IP, User-Agent)
 */
export interface AuditContext {
	ipAddress?: string;
	userAgent?: string;
}
