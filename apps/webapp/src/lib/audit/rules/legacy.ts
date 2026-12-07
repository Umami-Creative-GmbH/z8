import { AuditAction, type AuditActionPair } from "@/lib/audit-logger";
import type { AuditForwarding, AuditRule, EntriesCheck } from "./types";

/**
 * The rules of every action that existed when declarations replaced the export collector's lists
 * (#2207), and of those written without being in `AuditAction` until #2208. A context moves its
 * rules beside its own code the next time it is touched.
 *
 * `forward` is `"allow"` for the actions `logAudit` or `AuditTrail.record` hands to the external
 * audit service today. Actions written only by a raw insert, or no longer written, are `"never"`,
 * and so are those on severe disability (#2138) and statutory context (#2115).
 */

const shown = (forward: AuditForwarding): AuditRule => ({
	entries: "shown",
	actionsOnOthers: "include",
	forward,
});

const withheld = (forward: AuditForwarding): AuditRule => ({
	entries: "withheld",
	actionsOnOthers: "include",
	forward,
});

const checked = (check: EntriesCheck, forward: AuditForwarding): AuditRule => ({
	entries: { check },
	actionsOnOthers: "include",
	forward,
});

/** A closed set that may shrink but never grow (ADR 0018): new actions never store the actor there. */
const actorInEmployeeId = (rule: AuditRule): AuditRule => ({ ...rule, employeeIdIsActor: true });

export const legacyActionRules = {
	[AuditAction.MANAGER_ASSIGNED]: shown("allow"),
	[AuditAction.MANAGER_REMOVED]: shown("allow"),
	[AuditAction.MANAGER_PRIMARY_CHANGED]: shown("allow"),

	[AuditAction.PERMISSION_GRANTED]: shown("never"),
	[AuditAction.PERMISSION_REVOKED]: shown("never"),

	[AuditAction.SCHEDULE_CREATED]: shown("never"),
	[AuditAction.SCHEDULE_UPDATED]: shown("never"),

	[AuditAction.TEAM_CREATED]: withheld("never"),
	[AuditAction.TEAM_UPDATED]: withheld("never"),
	[AuditAction.TEAM_DELETED]: withheld("never"),
	[AuditAction.TEAM_MEMBER_ADDED]: shown("never"),
	[AuditAction.TEAM_MEMBER_REMOVED]: shown("allow"),

	[AuditAction.EMPLOYEE_CREATED]: shown("never"),
	[AuditAction.EMPLOYEE_UPDATED]: shown("allow"),
	[AuditAction.EMPLOYEE_DEACTIVATED]: shown("allow"),
	[AuditAction.EMPLOYEE_REACTIVATED]: shown("allow"),
	[AuditAction.EMPLOYEE_PERSONNEL_NUMBER_DROPPED]: withheld("allow"),
	[AuditAction.EMPLOYEE_INVITATION_DRAFT_NOT_APPLIED]: withheld("allow"),
	[AuditAction.EMPLOYEE_PLANNED_ENGAGEMENT_END_NOT_APPLIED]: withheld("allow"),
	[AuditAction.EMPLOYEE_INVITATION_CONTRACTOR_TERMS_NOT_APPLIED]: withheld("allow"),
	[AuditAction.CONTRACTOR_TERMS_SET]: withheld("never"),
	[AuditAction.CONTRACTOR_TERMS_ENDED]: withheld("never"),
	[AuditAction.CONTRACTOR_DETAILS_UPDATED]: withheld("never"),

	[AuditAction.ORGANIZATION_CREATED]: withheld("never"),
	[AuditAction.EMPLOYEE_EMPLOYMENT_START_CORRECTED]: withheld("allow"),
	[AuditAction.EMPLOYEE_TRACKING_DATE_CHANGED]: withheld("allow"),
	[AuditAction.ORGANIZATION_TRACKING_DATES_CHANGED]: withheld("allow"),
	[AuditAction.INVITATION_SENT]: shown("never"),
	[AuditAction.INVITATION_ACCEPTED]: shown("never"),

	[AuditAction.TIME_ENTRY_CREATED]: shown("never"),
	[AuditAction.TIME_ENTRY_CORRECTED]: shown("never"),
	[AuditAction.TIME_ENTRY_CHAIN_VERIFIED]: shown("allow"),

	[AuditAction.ABSENCE_REQUESTED]: shown("never"),
	[AuditAction.ABSENCE_APPROVED]: shown("never"),
	[AuditAction.ABSENCE_REJECTED]: shown("never"),
	[AuditAction.ABSENCE_CANCELLED]: shown("allow"),
	[AuditAction.ABSENCE_SICK_DETAIL_CHANGED]: shown("never"),
	[AuditAction.ABSENCE_DEPUTY_CHANGED]: shown("allow"),
	// The employee's own request (#1190): the absence, the proposal and the request's reason.
	[AuditAction.ABSENCE_CHANGE_SUBMITTED]: shown("never"),
	[AuditAction.ABSENCE_CHANGE_APPROVED]: shown("never"),
	[AuditAction.ABSENCE_CHANGE_REJECTED]: shown("never"),
	[AuditAction.ABSENCE_CHANGE_WITHDRAWN]: shown("never"),
	[AuditAction.ABSENCE_CHANGE_OBSOLETE]: shown("never"),
	[AuditAction.ABSENCE_CHANGE_EXPIRED]: shown("never"),

	[AuditAction.BALANCE_ADJUSTMENT_RECORDED]: shown("allow"),
	[AuditAction.BALANCE_ADJUSTMENT_CANCELLED]: shown("allow"),

	[AuditAction.APPROVAL_SUBMITTED]: shown("never"),
	[AuditAction.APPROVAL_APPROVED]: shown("never"),
	[AuditAction.APPROVAL_REJECTED]: shown("never"),
	[AuditAction.APPROVAL_WORKFLOW_ROLLOUT_MODE_CHANGED]: withheld("never"),
	[AuditAction.TRAVEL_EXPENSE_DRAFT_CREATED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_DRAFT_DELETED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_SUBMITTED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_CONVERSION_RECORDED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_CONVERSION_REMOVED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_REIMBURSEMENT_CURRENCY_UPDATED]: actorInEmployeeId(shown("allow")),
	[AuditAction.TRAVEL_EXPENSE_REIMBURSEMENT_CHANNEL_CHANGED]: withheld("never"),
	[AuditAction.TRAVEL_EXPENSE_POLICY_VERSION_ACTIVATED]: actorInEmployeeId(withheld("allow")),
	[AuditAction.TRAVEL_EXPENSE_POLICY_VERSION_WITHDRAWN]: actorInEmployeeId(withheld("allow")),
	[AuditAction.TRAVEL_EXPENSE_REFERENCE_RATE_APPROVED]: actorInEmployeeId(withheld("allow")),
	[AuditAction.TRAVEL_EXPENSE_REFERENCE_RATE_REVOKED]: actorInEmployeeId(withheld("allow")),
	[AuditAction.TRAVEL_EXPENSE_RECEIPT_EXCEPTIONS_CHANGED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_RETURNED]: actorInEmployeeId(shown("allow")),
	[AuditAction.TRAVEL_EXPENSE_WITHDRAWN]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_REOPENED]: actorInEmployeeId(shown("allow")),
	[AuditAction.TRAVEL_EXPENSE_REIMBURSEMENT_RECORDED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_PROJECT_EXCEPTION_AUTHORIZED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_EXPORT_CREATED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_EXPORT_RETRIED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_EXPORT_CANCELLED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_EXPORT_DOWNLOADED]: withheld("allow"),
	[AuditAction.TRAVEL_EXPENSE_ADJUSTMENT_CREATED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_LEGACY_DRAFT_CONVERTED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_RECOVERY_RECORDED]: shown("allow"),
	[AuditAction.TRAVEL_EXPENSE_ALLOWANCE_OVERRIDE_AUTHORIZED]: actorInEmployeeId(shown("allow")),
	[AuditAction.TRAVEL_EXPENSE_ALLOWANCE_OVERRIDE_REVOKED]: actorInEmployeeId(shown("allow")),
	[AuditAction.TRAVEL_EXPENSE_PAYROLL_RUN_REPORT_REMOVED]: shown("never"),
	[AuditAction.TRAVEL_EXPENSE_PAYROLL_RUN_REPORT_CONFIRMED]: shown("never"),

	[AuditAction.STATUTORY_PREFERENCES_UPDATED]: withheld("allow"),
	// Maternity protection (#2115, #2116): a record or event id only, and the employee reads both anyway.
	[AuditAction.STATUTORY_PROTECTION_RECORD_CREATED]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_RECORD_VOIDED]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_DECLARATION_RECORDED]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_REVOCATION_RECORDED]: shown("never"),
	// Evening, Sunday and holiday exceptions (#2119, #2120) and authorizations (#2121): an id only,
	// and her export holds what it names.
	[AuditAction.STATUTORY_PROTECTION_EXCEPTION_RECORDED]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDED]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDING_WITHDRAWN]: shown("never"),
	[AuditAction.STATUTORY_PROTECTION_EXCEPTION_VOIDED]: shown("never"),

	[AuditAction.APPROVAL_ESCALATION_POLICY_UPDATED]: withheld("never"),
	[AuditAction.APPROVAL_ESCALATION_CONFLICTS_REVIEWED]: withheld("never"),
	[AuditAction.APPROVAL_ESCALATION_ATTENTION_DISPOSED]: withheld("never"),
	[AuditAction.APPROVAL_ESCALATION_TRANSFERRED]: actorInEmployeeId(withheld("never")),
	[AuditAction.APPROVAL_SETTING_DEPUTY_DECISIONS_CHANGED]: withheld("allow"),
	[AuditAction.APPROVAL_SETTING_TRIAGE_CHANGED]: withheld("allow"),

	[AuditAction.VACATION_CARRYOVER_APPLIED]: shown("allow"),
	[AuditAction.VACATION_CARRYOVER_EXPIRED]: shown("never"),
	[AuditAction.VACATION_ALLOWANCE_UPDATED]: shown("allow"),
	// The employee's direct vacation policy (#2198): policy ids and the start date only.
	[AuditAction.VACATION_POLICY_ASSIGNMENT_UPDATED]: shown("allow"),
	[AuditAction.VACATION_LEAVE_LOSS_REVIEWED]: shown("never"),
	[AuditAction.VACATION_CARRYOVER_EXPIRY_REVERSED]: shown("never"),
	// The employee's previously taken vacation; their export holds the adjustment and its reason.
	[AuditAction.VACATION_HISTORICAL_USAGE_REVIEWED]: shown("never"),
	[AuditAction.VACATION_HISTORICAL_USAGE_RECONCILED]: withheld("never"),

	[AuditAction.LOGIN_SUCCESS]: shown("never"),
	[AuditAction.LOGIN_FAILED]: shown("never"),
	[AuditAction.LOGOUT]: shown("never"),
	[AuditAction.PASSWORD_CHANGED]: shown("never"),
	[AuditAction.TWO_FACTOR_ENABLED]: shown("never"),
	[AuditAction.TWO_FACTOR_DISABLED]: shown("never"),

	[AuditAction.MFA_POLICY_CHANGED]: withheld("never"),
	[AuditAction.MFA_ACTIVATION_ACKNOWLEDGED]: withheld("never"),
	[AuditAction.MFA_DEADLINE_ASSIGNED]: withheld("never"),
	[AuditAction.MFA_ACCESS_ALLOWED]: withheld("never"),
	[AuditAction.MFA_ACCESS_DENIED]: withheld("never"),
	[AuditAction.MFA_QUALIFYING_AUTHENTICATION]: withheld("never"),
	[AuditAction.MFA_BACKUP_CODE_RECOVERY]: withheld("never"),
	[AuditAction.MFA_AUTHENTICATION_INVALIDATED]: withheld("never"),

	[AuditAction.PAYROLL_ACCESS_GRANT_CREATED]: withheld("never"),
	[AuditAction.PAYROLL_ACCESS_GRANT_CHANGED]: withheld("never"),
	[AuditAction.PAYROLL_ACCESS_GRANT_REVOKED]: withheld("never"),

	[AuditAction.PAYROLL_EXPENSE_WAGE_TYPE_CHANGED]: withheld("never"),
	[AuditAction.PAYROLL_RUN_DISCARDED]: withheld("never"),
	[AuditAction.PAYROLL_DAYS_SETTLED]: withheld("never"),
	[AuditAction.PAYROLL_DAYS_UNSETTLED]: withheld("never"),

	[AuditAction.PAYROLL_BASELINE_LIST]: withheld("never"),
	[AuditAction.PAYROLL_BASELINE_INSPECT]: withheld("never"),
	[AuditAction.PAYROLL_COMPARISON_PREPARE]: withheld("never"),
	[AuditAction.PAYROLL_COMPARISON_VIEW]: withheld("never"),
	[AuditAction.PAYROLL_COMPARISON_DOWNLOAD]: withheld("never"),

	[AuditAction.WORK_POLICY_RETIRED]: withheld("never"),
	// Left out like other changes of the employment terms (#2061).
	[AuditAction.EMPLOYEE_ON_CALL_FRAME_CHANGED]: withheld("never"),
	[AuditAction.IMPORT_CSV_MAPPING_CHANGED]: withheld("never"),

	[AuditAction.POSITION_CAPTURE_SETTINGS_CHANGED]: withheld("never"),
	[AuditAction.POSITION_CAPTURE_ASSIGNMENT_SET]: shown("never"),
	[AuditAction.POSITION_CAPTURE_ASSIGNMENT_REMOVED]: shown("never"),

	[AuditAction.VEHICLE_USE_SETTINGS_CHANGED]: withheld("never"),
	[AuditAction.VEHICLE_USE_ASSIGNMENT_SET]: withheld("never"),
	[AuditAction.VEHICLE_USE_ASSIGNMENT_REMOVED]: withheld("never"),

	[AuditAction.DRIVING_LICENCE_INTENDED_DRIVER_SET]: withheld("never"),
	[AuditAction.DRIVING_LICENCE_INTENDED_DRIVER_REMOVED]: withheld("never"),

	[AuditAction.SHIFT_UNASSIGNED]: withheld("allow"),
	[AuditAction.DRIVING_AUTHORIZATION_ENDED]: withheld("allow"),
	[AuditAction.DRIVING_LICENCE_VERIFIER_REVOKED]: withheld("allow"),
	[AuditAction.APPROVAL_DUTY_HANDED_OVER]: withheld("allow"),
	[AuditAction.APPROVAL_DUTY_REVIEW_RAISED]: withheld("allow"),
	[AuditAction.DEACTIVATION_FOLLOW_UP_CLOSED]: withheld("allow"),

	[AuditAction.EXPENSE_OFFICER_GRANT_CREATED]: withheld("never"),
	[AuditAction.EXPENSE_OFFICER_GRANT_CHANGED]: withheld("never"),
	[AuditAction.EXPENSE_OFFICER_GRANT_REVOKED]: withheld("never"),

	// Personnel file documents: only those the employee sees.
	[AuditAction.PERSONNEL_FILE_DOCUMENT_UPLOADED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_UPDATED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_VISIBILITY_CHANGED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_DELETED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_VIEWED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_DOWNLOADED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_GRANT_CREATED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_GRANT_CHANGED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_GRANT_REVOKED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_PAYSLIP_BATCH_CONFIRMED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_PURGED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_RETENTION_CHANGED]: withheld("never"),
	[AuditAction.CLOSED_MONTH_CLOSED]: shown("never"),
	[AuditAction.CLOSED_MONTH_REOPENED]: shown("never"),
	[AuditAction.CLOSED_MONTH_SETTINGS_CHANGED]: withheld("never"),
	[AuditAction.PERIOD_SUBMISSION_SUBMITTED]: shown("never"),
	[AuditAction.PERIOD_SUBMISSION_APPROVED]: shown("never"),
	[AuditAction.PERIOD_SUBMISSION_STAGE_APPROVED]: shown("never"),
	[AuditAction.PERIOD_SUBMISSION_REJECTED]: shown("never"),
	[AuditAction.PERIOD_SUBMISSION_WITHDRAWN]: shown("never"),
	[AuditAction.PERIOD_SUBMISSION_OUTDATED]: shown("never"),
	[AuditAction.PERSONNEL_FILE_ZIP_DOWNLOADED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_ZIP_DOWNLOAD_ABORTED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_SICK_NOTE_LINKED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_SICK_NOTE_UNLINKED]: checked("personnel-file-document", "never"),
	[AuditAction.PERSONNEL_FILE_SKILL_CERTIFICATE_LINKED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_SKILL_CERTIFICATE_UNLINKED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_CREATED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_EDITED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_SUBMITTED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_RETURNED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_ACCEPTED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_CANCELLED]: withheld("never"),
	[AuditAction.PERSONNEL_FILE_DOCUMENT_REQUEST_DELETED]: withheld("never"),

	[AuditAction.ICS_FEED_CREATED]: shown("allow"),
	[AuditAction.ICS_FEED_REGENERATED]: shown("allow"),
	[AuditAction.ICS_FEED_REVOKED]: shown("allow"),

	[AuditAction.API_KEY_CREATED]: withheld("never"),
	[AuditAction.API_KEY_UPDATED]: withheld("never"),
	[AuditAction.API_KEY_REVOKED]: withheld("never"),

	[AuditAction.REPORT_SHARE_LINK_CREATED]: actorInEmployeeId(withheld("allow")),
	[AuditAction.REPORT_SHARE_LINK_REVOKED]: withheld("allow"),
	[AuditAction.REPORT_SHARE_LINK_AUTO_REVOKED]: withheld("allow"),

	[AuditAction.PERSONAL_DATA_EXPORT_REQUESTED]: shown("allow"),
	[AuditAction.PERSONAL_DATA_EXPORT_DOWNLOADED]: shown("allow"),

	// Personal details (#2074): value-free (part, valid-from, request id), and the
	// employee sees the details and their requests in full anyway.
	[AuditAction.PERSONAL_DETAILS_CHANGED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_ENDED]: shown("allow"),
	// Children (#2109): the child's id, changed field names or a removal reason code, never a value.
	[AuditAction.PERSONAL_DETAILS_CHILD_ADDED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_CHILD_CORRECTED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_CHILD_REMOVED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_REQUEST_SUBMITTED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_REQUEST_WITHDRAWN]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_REQUEST_APPROVED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_REQUEST_REJECTED]: shown("allow"),
	[AuditAction.PERSONAL_DETAILS_REQUEST_CANCELLED]: shown("allow"),

	// Emergency contacts (#2110, #2111): counts or an outcome only, never a name or number.
	[AuditAction.EMERGENCY_CONTACTS_CHANGED]: shown("allow"),
	[AuditAction.PRIVATE_PHONE_NUMBER_CHANGED]: shown("allow"),

	// Severe disability periods (#2138): dates only, of the employee's own record.
	[AuditAction.SEVERE_DISABILITY_PERIOD_RECORDED]: shown("never"),
	[AuditAction.SEVERE_DISABILITY_PERIOD_CHANGED]: shown("never"),
	[AuditAction.SEVERE_DISABILITY_PERIOD_REMOVED]: shown("never"),
	// HR's decision on a historical § 208 difference (#2141): years and day counts only.
	[AuditAction.SEVERE_DISABILITY_LEAVE_REVIEWED]: shown("never"),
	// Already granted § 208 days (#2140): the leave year and days only.
	[AuditAction.SEVERE_DISABILITY_ALREADY_GRANTED_SET]: shown("never"),

	[AuditAction.GO_LIVE_GROUP_TEAMS_CHANGED]: withheld("allow"),
	[AuditAction.GO_LIVE_EXCLUSION_CREATED]: withheld("allow"),
	[AuditAction.GO_LIVE_EXCLUSION_LIFTED]: withheld("allow"),

	[AuditAction.APP_ACCESS_GRANTED]: shown("never"),
	[AuditAction.APP_ACCESS_REVOKED]: shown("never"),
	[AuditAction.APP_ACCESS_DENIED]: shown("never"),

	[AuditAction.SURCHARGE_MODEL_CREATED]: withheld("never"),
	[AuditAction.SURCHARGE_MODEL_UPDATED]: withheld("never"),
	[AuditAction.SURCHARGE_MODEL_DELETED]: withheld("never"),
	[AuditAction.SURCHARGE_RULE_CREATED]: withheld("never"),
	[AuditAction.SURCHARGE_RULE_UPDATED]: withheld("never"),
	[AuditAction.SURCHARGE_RULE_DELETED]: withheld("never"),
	[AuditAction.SURCHARGE_ASSIGNMENT_CREATED]: withheld("never"),
	[AuditAction.SURCHARGE_ASSIGNMENT_DELETED]: withheld("never"),
	[AuditAction.SURCHARGE_CALCULATION_CREATED]: shown("never"),
	[AuditAction.SURCHARGE_CALCULATION_RECALCULATED]: shown("never"),

	[AuditAction.CUSTOMER_CREATED]: withheld("allow"),
	[AuditAction.CUSTOMER_UPDATED]: withheld("allow"),
	[AuditAction.CUSTOMER_DELETED]: withheld("allow"),

	[AuditAction.PROJECT_CREATED]: withheld("allow"),
	[AuditAction.PROJECT_UPDATED]: withheld("allow"),
	[AuditAction.PROJECT_STATUS_CHANGED]: withheld("never"),
	[AuditAction.PROJECT_ARCHIVED]: withheld("never"),
	[AuditAction.PROJECT_MANAGER_ASSIGNED]: withheld("allow"),
	[AuditAction.PROJECT_MANAGER_REMOVED]: withheld("allow"),
	[AuditAction.PROJECT_ASSIGNMENT_ADDED]: withheld("allow"),
	[AuditAction.PROJECT_ASSIGNMENT_REMOVED]: withheld("allow"),
	[AuditAction.PROJECT_TASK_CREATED]: withheld("allow"),
	[AuditAction.PROJECT_TASK_UPDATED]: withheld("allow"),
	[AuditAction.PROJECT_TASK_DONE]: withheld("allow"),
	[AuditAction.PROJECT_TASK_REOPENED]: withheld("allow"),
	[AuditAction.PROJECT_TASK_DELETED]: withheld("allow"),
	[AuditAction.PROJECT_TEMPLATE_CREATED]: withheld("allow"),
	[AuditAction.PROJECT_TEMPLATE_UPDATED]: withheld("allow"),
	[AuditAction.PROJECT_TEMPLATE_DELETED]: withheld("allow"),
	[AuditAction.WORK_PERIOD_PROJECT_ASSIGNED]: shown("never"),
	[AuditAction.WORK_PERIOD_PROJECT_UNASSIGNED]: shown("never"),

	[AuditAction.BILLABLE_RATE_SET]: withheld("never"),
	[AuditAction.BILLABLE_RATE_ENDED]: withheld("never"),
	[AuditAction.COST_RATE_SET]: withheld("never"),
	[AuditAction.COST_RATE_ENDED]: withheld("never"),
	[AuditAction.ACCOUNTING_CONNECTION_CREATED]: withheld("never"),
	[AuditAction.ACCOUNTING_CONNECTION_REPLACED]: withheld("never"),
	[AuditAction.ACCOUNTING_CONNECTION_UPDATED]: withheld("never"),
	[AuditAction.ACCOUNTING_CONNECTION_REMOVED]: withheld("never"),
	[AuditAction.CONTACT_LINK_SET]: withheld("never"),
	[AuditAction.CONTACT_LINK_REMOVED]: withheld("never"),
	[AuditAction.CUSTOMER_TAX_TREATMENT_SET]: withheld("never"),
	[AuditAction.CUSTOMER_TAX_TREATMENT_CLEARED]: withheld("never"),
	[AuditAction.INVOICE_DRAFT_STARTED]: withheld("never"),
	[AuditAction.INVOICE_DRAFT_CREATED]: withheld("never"),
	[AuditAction.INVOICE_DRAFT_FAILED]: withheld("never"),
	[AuditAction.INVOICE_DRAFT_RELEASED]: withheld("never"),
	[AuditAction.INVOICED_WORK_MARK_CLEARED]: withheld("never"),
	[AuditAction.INVOICED_WORK_MARK_RESOLVED]: withheld("never"),

	[AuditAction.CUSTOM_FIELD_CREATED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_RENAMED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_UPDATED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_REORDERED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_ARCHIVED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_RESTORED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_OPTION_ADDED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_OPTION_RENAMED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_OPTION_REORDERED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_OPTION_ARCHIVED]: withheld("never"),
	[AuditAction.CUSTOM_FIELD_OPTION_RESTORED]: withheld("never"),
	// Custom field values: only fields the employee sees.
	[AuditAction.CUSTOM_FIELD_VALUE_SET]: checked("custom-field", "never"),
	[AuditAction.CUSTOM_FIELD_VALUE_CHANGED]: checked("custom-field", "never"),
	[AuditAction.CUSTOM_FIELD_VALUE_CLEARED]: checked("custom-field", "never"),
	[AuditAction.CUSTOM_FIELD_VALUE_HISTORY_ADDED]: checked("custom-field", "never"),
	[AuditAction.CUSTOM_FIELD_VALUE_HISTORY_CORRECTED]: checked("custom-field", "never"),
	[AuditAction.CUSTOM_FIELD_VALUE_HISTORY_DELETED]: checked("custom-field", "never"),

	[AuditAction.LOCATION_CREATED]: withheld("allow"),
	[AuditAction.LOCATION_UPDATED]: withheld("allow"),
	[AuditAction.LOCATION_DELETED]: withheld("allow"),
	[AuditAction.LOCATION_EMPLOYEE_ASSIGNED]: shown("never"),
	[AuditAction.LOCATION_EMPLOYEE_REMOVED]: shown("never"),
	[AuditAction.SUBAREA_CREATED]: withheld("never"),
	[AuditAction.SUBAREA_UPDATED]: withheld("never"),
	[AuditAction.SUBAREA_DELETED]: withheld("never"),
	[AuditAction.SUBAREA_EMPLOYEE_ASSIGNED]: shown("never"),
	[AuditAction.SUBAREA_EMPLOYEE_REMOVED]: shown("never"),
	[AuditAction.ASSIGNED_LOCATION_ADDED]: shown("allow"),
	[AuditAction.ASSIGNED_LOCATION_REMOVED]: shown("allow"),

	[AuditAction.KIOSK_PIN_ISSUED]: shown("allow"),
	[AuditAction.KIOSK_PIN_RESET]: shown("allow"),
	[AuditAction.KIOSK_PIN_UNLOCKED]: shown("allow"),
	[AuditAction.KIOSK_PIN_CHANGED]: shown("allow"),
	[AuditAction.KIOSK_ONLY_EMPLOYEE_CREATED]: shown("allow"),
	[AuditAction.KIOSK_ONLY_EMPLOYEE_EMAIL_ADDED]: shown("allow"),

	[AuditAction.KIOSK_BADGE_ISSUED]: shown("allow"),
	[AuditAction.KIOSK_BADGE_REPLACED]: shown("allow"),
	[AuditAction.KIOSK_BADGE_REVOKED]: shown("allow"),

	[AuditAction.KIOSK_FOB_REGISTERED]: shown("allow"),
	// The colleague who registered a card is never named to its former holder, nor the holder to them.
	[AuditAction.KIOSK_FOB_ENDED]: {
		entries: { check: "kiosk-fob-end" },
		actionsOnOthers: { check: "kiosk-fob-end", exports: "employee" },
		forward: "allow",
	},

	[AuditAction.KIOSK_CREATED]: withheld("allow"),
	[AuditAction.KIOSK_UPDATED]: withheld("allow"),
	[AuditAction.KIOSK_PAIRING_CODE_ISSUED]: withheld("allow"),
	[AuditAction.KIOSK_PAIRED]: withheld("allow"),
	[AuditAction.KIOSK_TOKEN_ROTATED]: withheld("allow"),
	[AuditAction.KIOSK_REVOKED]: withheld("allow"),

	[AuditAction.VEHICLE_CREATED]: withheld("never"),
	[AuditAction.VEHICLE_UPDATED]: withheld("never"),
	[AuditAction.VEHICLE_ARCHIVED]: withheld("never"),
	[AuditAction.VEHICLE_RESTORED]: withheld("never"),
	[AuditAction.VEHICLE_DELETED]: withheld("never"),
	[AuditAction.VEHICLE_PHOTO_ADDED]: withheld("never"),
	[AuditAction.VEHICLE_PHOTO_REMOVED]: withheld("never"),

	[AuditAction.EQUIPMENT_PHOTO_ADDED]: withheld("never"),
	[AuditAction.EQUIPMENT_PHOTO_REMOVED]: withheld("never"),
	[AuditAction.EQUIPMENT_PHOTO_COVER_CHOSEN]: withheld("never"),
	[AuditAction.EQUIPMENT_ITEM_UPDATED]: withheld("never"),

	[AuditAction.SCHEDULED_EXPORT_CREATED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_UPDATED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_DELETED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_PAUSED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_RESUMED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_RUN_REQUESTED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_OWNER_CHANGED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_DELIVERED]: withheld("allow"),
	[AuditAction.SCHEDULED_EXPORT_RUN_FAILED]: withheld("allow"),

	[AuditAction.AUDIT_PACK_CREATED]: withheld("allow"),
	[AuditAction.AUDIT_PACK_DOWNLOADED]: withheld("allow"),
	[AuditAction.AUDIT_PACK_RETRY_REQUESTED]: withheld("never"),

	[AuditAction.WORKS_COUNCIL_PORTAL_VIEWED]: withheld("never"),
	[AuditAction.WORKS_COUNCIL_SETTINGS_UPDATED]: withheld("never"),
	[AuditAction.WORKS_COUNCIL_EXPORT_REQUESTED]: withheld("never"),
	[AuditAction.WORKS_COUNCIL_EXPORT_FAILED]: withheld("never"),

	[AuditAction.IMPLEMENTATION_CHECKLIST_ITEM_CONFIRMED]: withheld("allow"),
	[AuditAction.IMPLEMENTATION_CHECKLIST_ITEM_UNCONFIRMED]: withheld("allow"),

	[AuditAction.CHAT_INSTALLATION_CANDIDATE_PREPARED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_CREDENTIALS_STORED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_CREDENTIALS_ROTATED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_INBOUND_VERIFIED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_TEST_MESSAGE_SENT]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_VERIFICATION_FAILED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_SWITCH_CONFIRMED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_RETIRED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_REVOKED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_RESTORE_STARTED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_RESTORED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_CLEANUP_EXHAUSTED]: withheld("allow"),
	[AuditAction.CHAT_INSTALLATION_LEGACY_DISCONNECTED]: withheld("allow"),
} satisfies Partial<Record<AuditAction, AuditRule>>;

/** Generic verbs of older writers, declared only per entity type (`entity_type:action`). */
export const legacyPairRules: Readonly<Record<AuditActionPair, AuditRule>> = {
	"work_period:update": shown("never"),
	"shift_request:cancel": shown("never"),
	// A deputy's decision names the absence it covered for, which is a colleague's.
	"approval_request:approve": withheld("never"),
	"approval_request:cancel": withheld("never"),
	"approval_request:escalate": withheld("never"),
	"approval_request:reject": withheld("never"),
	"approval_request:return": withheld("never"),
	"membership:reject": withheld("never"),
};

/**
 * The approval chain's events, whose stored rows include names no longer written. Its actions in
 * `AuditAction` take their rule from here, so no row changes its meaning; `rules.test.ts` pins them,
 * so none joins.
 */
export const legacyPrefixRules = {
	"approval_chain.": actorInEmployeeId(withheld("never")),
	"approval_policy.": actorInEmployeeId(withheld("never")),
} satisfies Record<`${string}.`, AuditRule>;
