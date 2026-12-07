# Audit log disclosure inventory

Generated from the declarations in this directory; do not edit. To update it, run in `apps/webapp`:
`pnpm exec vitest run --project unit src/lib/audit/rules -u`

- **Entries**: whether the export an employee requests shows the full entry about them. The admin
  export holds every entry about the employee.
- **Actions on others**: where the action's name appears when the exported employee performed it on
  someone else, whose identity stays protected.
- **Forward**: whether the entry may go to the external audit service. Entries written by a raw insert
  never do, whatever is listed here.
- **`employee_id`**: `actor` where the row stores who acted, not whom it is about.
- An action not listed here is withheld from the employee export's entries and included in actions
  on others. Entity type rules apply before any action rule, to unlisted actions too.

## Entity types

| Entity type | `entity_id` names | Rule |
| --- | --- | --- |
| `absence` | owned-record |  |
| `absence_change_request` | other |  |
| `absence_entry` | owned-record |  |
| `accounting_connection` | other |  |
| `accounting_contact_link` | other |  |
| `api_key` | other |  |
| `approval` | owned-record |  |
| `approval_escalation_attention` | other |  |
| `approval_escalation_policy_revision` | other |  |
| `approval_escalation_transfer` | other |  |
| `approval_request` | owned-record |  |
| `approval_setting` | other |  |
| `approval_workflow_rollout` | other |  |
| `audit_pack_request` | other |  |
| `balance_adjustment` | other |  |
| `billable_rate` | other |  |
| `chat_installation` | other |  |
| `closed_month` | other |  |
| `compliance_exception` | other |  |
| `contractor_compensation_terms` | other |  |
| `cost_rate` | other |  |
| `custom_field` | other |  |
| `custom_field_option` | other |  |
| `customer` | other |  |
| `customer_tax_treatment` | other |  |
| `deactivation_follow_up` | other |  |
| `driving_authorization` | other |  |
| `driving_licence_intended_driver_assignment` | other |  |
| `driving_licence_verifier` | other |  |
| `employee` | employee |  |
| `employee_assigned_location` | other |  |
| `employee_contractor_profile` | other |  |
| `employee_document` | other | entries only if the employee sees the `employee_document` it names, if any |
| `employee_document_request` | other |  |
| `employee_invitation_draft` | other |  |
| `employee_manager` | other |  |
| `employee_on_call_frame` | other |  |
| `employee_personnel_file` | other |  |
| `equipment_item` | other |  |
| `equipment_type` | other |  |
| `expense_officer_grant` | other |  |
| `go_live_exclusion` | other |  |
| `ics_feed` | other |  |
| `implementation_checklist_item` | other |  |
| `import_batch` | other |  |
| `invoice_draft` | other |  |
| `invoiced_work` | other |  |
| `kiosk` | other |  |
| `kiosk_badge` | other |  |
| `kiosk_fob` | other |  |
| `kiosk_pin` | other |  |
| `location` | other |  |
| `location_employee` | other |  |
| `membership` | other |  |
| `organization` | other |  |
| `organization_mfa` | other |  |
| `payroll_access_grant` | other |  |
| `payroll_baseline` | other |  |
| `payroll_comparison` | other |  |
| `payroll_expense_wage_type_mapping` | other |  |
| `payroll_export_job` | other |  |
| `payslip_batch` | other |  |
| `period_submission` | owned-record |  |
| `permission` | employee |  |
| `personal_data_export` | other |  |
| `personal_details_change_request` | other |  |
| `personnel_file_officer_grant` | other |  |
| `personnel_file_retention_period` | other |  |
| `position_capture_assignment` | other |  |
| `position_capture_setting` | other |  |
| `project` | other |  |
| `project_assignment` | other |  |
| `project_task` | other |  |
| `project_template` | other |  |
| `report_share_link` | other |  |
| `schedule` | employee |  |
| `scheduled_export` | other |  |
| `severe_disability_period` | other | never among actions on others, in either export; never forwarded |
| `shift` | other |  |
| `shift_request` | other |  |
| `statutory_context` | owned-record | never carries an `employee_id`; never forwarded |
| `subarea` | other |  |
| `subarea_employee` | other |  |
| `surcharge_assignment` | other |  |
| `surcharge_calculation` | other |  |
| `surcharge_model` | other |  |
| `surcharge_rule` | other |  |
| `team` | other |  |
| `time_entry` | owned-record |  |
| `travel_expense_claim` | owned-record |  |
| `travel_expense_export` | other |  |
| `travel_expense_policy_version` | other |  |
| `travel_expense_report` | owned-record |  |
| `travel_expense_settings` | other |  |
| `user` | other |  |
| `vacation` | employee |  |
| `vacation_adjustment` | other |  |
| `vacation_reconciliation` | other |  |
| `vehicle` | other |  |
| `vehicle_use_assignment` | other |  |
| `vehicle_use_setting` | other |  |
| `work_period` | owned-record |  |
| `work_policy` | other |  |
| `works_council_export` | other |  |
| `works_council_settings` | other |  |

## Shown

| Entity type | Action | Entries | Condition | Actions on others | Forward | `employee_id` |
| --- | --- | --- | --- | --- | --- | --- |
| any | `absence.approved` | shown |  | both exports | never |  |
| any | `absence.cancelled` | shown |  | both exports | allow |  |
| any | `absence.deputy_changed` | shown |  | both exports | allow |  |
| any | `absence.rejected` | shown |  | both exports | never |  |
| any | `absence.requested` | shown |  | both exports | never |  |
| any | `absence.sick_detail_changed` | shown |  | both exports | never |  |
| any | `absence_change.approved` | shown |  | both exports | never |  |
| any | `absence_change.expired` | shown |  | both exports | never |  |
| any | `absence_change.obsolete` | shown |  | both exports | never |  |
| any | `absence_change.rejected` | shown |  | both exports | never |  |
| any | `absence_change.submitted` | shown |  | both exports | never |  |
| any | `absence_change.withdrawn` | shown |  | both exports | never |  |
| any | `app_access.denied` | shown |  | both exports | never |  |
| any | `app_access.granted` | shown |  | both exports | never |  |
| any | `app_access.revoked` | shown |  | both exports | never |  |
| any | `approval.approved` | shown |  | both exports | never |  |
| any | `approval.rejected` | shown |  | both exports | never |  |
| any | `approval.submitted` | shown |  | both exports | never |  |
| any | `auth.login_failed` | shown |  | both exports | never |  |
| any | `auth.login_success` | shown |  | both exports | never |  |
| any | `auth.logout` | shown |  | both exports | never |  |
| any | `auth.password_changed` | shown |  | both exports | never |  |
| any | `auth.two_factor_disabled` | shown |  | both exports | never |  |
| any | `auth.two_factor_enabled` | shown |  | both exports | never |  |
| any | `balance_adjustment.cancelled` | shown |  | both exports | allow |  |
| any | `balance_adjustment.recorded` | shown |  | both exports | allow |  |
| `shift_request` | `cancel` | shown |  | both exports | never |  |
| any | `closed_month.closed` | shown |  | both exports | never |  |
| any | `closed_month.reopened` | shown |  | both exports | never |  |
| any | `emergency_contacts.changed` | shown |  | both exports | allow |  |
| any | `employee.created` | shown |  | both exports | never |  |
| any | `employee.deactivated` | shown |  | both exports | allow |  |
| any | `employee.reactivated` | shown |  | both exports | allow |  |
| any | `employee.updated` | shown |  | both exports | allow |  |
| any | `ics_feed.created` | shown |  | both exports | allow |  |
| any | `ics_feed.regenerated` | shown |  | both exports | allow |  |
| any | `ics_feed.revoked` | shown |  | both exports | allow |  |
| any | `invitation.accepted` | shown |  | both exports | never |  |
| any | `invitation.sent` | shown |  | both exports | never |  |
| any | `kiosk_badge.issued` | shown |  | both exports | allow |  |
| any | `kiosk_badge.replaced` | shown |  | both exports | allow |  |
| any | `kiosk_badge.revoked` | shown |  | both exports | allow |  |
| any | `kiosk_fob.registered` | shown |  | both exports | allow |  |
| any | `kiosk_only_employee.created` | shown |  | both exports | allow |  |
| any | `kiosk_only_employee.email_added` | shown |  | both exports | allow |  |
| any | `kiosk_pin.changed` | shown |  | both exports | allow |  |
| any | `kiosk_pin.issued` | shown |  | both exports | allow |  |
| any | `kiosk_pin.reset` | shown |  | both exports | allow |  |
| any | `kiosk_pin.unlocked` | shown |  | both exports | allow |  |
| any | `location.assigned_employee_added` | shown |  | both exports | allow |  |
| any | `location.assigned_employee_removed` | shown |  | both exports | allow |  |
| any | `location.employee_assigned` | shown |  | both exports | never |  |
| any | `location.employee_removed` | shown |  | both exports | never |  |
| any | `manager.assigned` | shown |  | both exports | allow |  |
| any | `manager.primary_changed` | shown |  | both exports | allow |  |
| any | `manager.removed` | shown |  | both exports | allow |  |
| any | `period_submission.approved` | shown |  | both exports | never |  |
| any | `period_submission.outdated` | shown |  | both exports | never |  |
| any | `period_submission.rejected` | shown |  | both exports | never |  |
| any | `period_submission.stage_approved` | shown |  | both exports | never |  |
| any | `period_submission.submitted` | shown |  | both exports | never |  |
| any | `period_submission.withdrawn` | shown |  | both exports | never |  |
| any | `permission.granted` | shown |  | both exports | never |  |
| any | `permission.revoked` | shown |  | both exports | never |  |
| any | `personal_data_export.downloaded` | shown |  | both exports | allow |  |
| any | `personal_data_export.requested` | shown |  | both exports | allow |  |
| any | `personal_details.changed` | shown |  | both exports | allow |  |
| any | `personal_details.child_added` | shown |  | both exports | allow |  |
| any | `personal_details.child_corrected` | shown |  | both exports | allow |  |
| any | `personal_details.child_removed` | shown |  | both exports | allow |  |
| any | `personal_details.ended` | shown |  | both exports | allow |  |
| any | `personal_details.request_approved` | shown |  | both exports | allow |  |
| any | `personal_details.request_cancelled` | shown |  | both exports | allow |  |
| any | `personal_details.request_rejected` | shown |  | both exports | allow |  |
| any | `personal_details.request_submitted` | shown |  | both exports | allow |  |
| any | `personal_details.request_withdrawn` | shown |  | both exports | allow |  |
| any | `position_capture.assignment_removed` | shown |  | both exports | never |  |
| any | `position_capture.assignment_set` | shown |  | both exports | never |  |
| any | `private_phone_number.changed` | shown |  | both exports | allow |  |
| any | `schedule.created` | shown |  | both exports | never |  |
| any | `schedule.updated` | shown |  | both exports | never |  |
| any | `severe_disability_already_granted.set` | shown |  | both exports | never |  |
| any | `severe_disability_period.changed` | shown |  | both exports | never |  |
| any | `severe_disability_period.leave_reviewed` | shown |  | both exports | never |  |
| any | `severe_disability_period.recorded` | shown |  | both exports | never |  |
| any | `severe_disability_period.removed` | shown |  | both exports | never |  |
| any | `statutory.protection_declaration_recorded` | shown |  | both exports | never |  |
| any | `statutory.protection_exception_ended` | shown |  | both exports | never |  |
| any | `statutory.protection_exception_ending_withdrawn` | shown |  | both exports | never |  |
| any | `statutory.protection_exception_recorded` | shown |  | both exports | never |  |
| any | `statutory.protection_exception_voided` | shown |  | both exports | never |  |
| any | `statutory.protection_record_created` | shown |  | both exports | never |  |
| any | `statutory.protection_record_voided` | shown |  | both exports | never |  |
| any | `statutory.protection_revocation_recorded` | shown |  | both exports | never |  |
| any | `subarea.employee_assigned` | shown |  | both exports | never |  |
| any | `subarea.employee_removed` | shown |  | both exports | never |  |
| any | `surcharge.calculation_created` | shown |  | both exports | never |  |
| any | `surcharge.calculation_recalculated` | shown |  | both exports | never |  |
| any | `team.member_added` | shown |  | both exports | never |  |
| any | `team.member_removed` | shown |  | both exports | allow |  |
| any | `time_entry.chain_verified` | shown |  | both exports | allow |  |
| any | `time_entry.corrected` | shown |  | both exports | never |  |
| any | `time_entry.created` | shown |  | both exports | never |  |
| any | `travel_expense.adjustment_created` | shown |  | both exports | allow |  |
| any | `travel_expense.allowance_override_authorized` | shown |  | both exports | allow | actor |
| any | `travel_expense.allowance_override_revoked` | shown |  | both exports | allow | actor |
| any | `travel_expense.conversion_recorded` | shown |  | both exports | allow |  |
| any | `travel_expense.conversion_removed` | shown |  | both exports | allow |  |
| any | `travel_expense.draft_created` | shown |  | both exports | allow |  |
| any | `travel_expense.draft_deleted` | shown |  | both exports | allow |  |
| any | `travel_expense.legacy_draft_converted` | shown |  | both exports | allow |  |
| any | `travel_expense.payroll_run_report_confirmed` | shown |  | both exports | never |  |
| any | `travel_expense.payroll_run_report_removed` | shown |  | both exports | never |  |
| any | `travel_expense.recovery_recorded` | shown |  | both exports | allow |  |
| any | `travel_expense.reimbursement_currency_updated` | shown |  | both exports | allow | actor |
| any | `travel_expense.reimbursement_recorded` | shown |  | both exports | allow |  |
| any | `travel_expense.reopened` | shown |  | both exports | allow | actor |
| any | `travel_expense.returned` | shown |  | both exports | allow | actor |
| any | `travel_expense.submitted` | shown |  | both exports | allow |  |
| any | `travel_expense.withdrawn` | shown |  | both exports | allow |  |
| `work_period` | `update` | shown |  | both exports | never |  |
| any | `vacation.allowance_updated` | shown |  | both exports | allow |  |
| any | `vacation.carryover_applied` | shown |  | both exports | allow |  |
| any | `vacation.carryover_expired` | shown |  | both exports | never |  |
| any | `vacation.carryover_expiry_reversed` | shown |  | both exports | never |  |
| any | `vacation.historical_usage_reviewed` | shown |  | both exports | never |  |
| any | `vacation.leave_loss_reviewed` | shown |  | both exports | never |  |
| any | `vacation.policy_assignment_updated` | shown |  | both exports | allow |  |
| any | `work_period.project_assigned` | shown |  | both exports | never |  |
| any | `work_period.project_unassigned` | shown |  | both exports | never |  |

## Shown after a check

| Entity type | Action | Entries | Condition | Actions on others | Forward | `employee_id` |
| --- | --- | --- | --- | --- | --- | --- |
| any | `custom_field_value.changed` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `custom_field_value.cleared` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `custom_field_value.history_added` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `custom_field_value.history_corrected` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `custom_field_value.history_deleted` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `custom_field_value.set` | checked | only if the employee sees the custom field | both exports | never |  |
| any | `kiosk_fob.ended` | checked | only if the fob did not end because a colleague registered the card | admin export; employee export only if the fob did not end because a colleague registered the card | allow |  |
| any | `personnel_file.document_deleted` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.document_downloaded` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.document_purged` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.document_updated` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.document_uploaded` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.document_viewed` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.sick_note_linked` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |
| any | `personnel_file.sick_note_unlinked` | checked | only if the employee sees the `employee_document` it names, if any | both exports | never |  |

## Withheld

| Entity type | Action | Entries | Condition | Actions on others | Forward | `employee_id` |
| --- | --- | --- | --- | --- | --- | --- |
| any | `api_key.created` | withheld |  | both exports | never |  |
| any | `api_key.revoked` | withheld |  | both exports | never |  |
| any | `api_key.updated` | withheld |  | both exports | never |  |
| any | `approval_chain.*` | withheld |  | both exports | never | actor |
| any | `approval_duty.handed_over` | withheld |  | both exports | allow |  |
| any | `approval_duty.review_raised` | withheld |  | both exports | allow |  |
| any | `approval_escalation.attention_disposed` | withheld |  | both exports | never |  |
| any | `approval_escalation.conflicts_reviewed` | withheld |  | both exports | never |  |
| any | `approval_escalation.policy_updated` | withheld |  | both exports | never |  |
| any | `approval_escalation.transferred` | withheld |  | both exports | never | actor |
| any | `approval_policy.*` | withheld |  | both exports | never | actor |
| any | `approval_setting.deputy_decisions_changed` | withheld |  | both exports | allow |  |
| any | `approval_setting.triage_changed` | withheld |  | both exports | allow |  |
| any | `approval_workflow.rollout_mode_changed` | withheld |  | both exports | never |  |
| `approval_request` | `approve` | withheld |  | both exports | never |  |
| any | `audit_pack.created` | withheld |  | both exports | allow |  |
| any | `audit_pack.downloaded` | withheld |  | both exports | allow |  |
| any | `audit_pack.retry_requested` | withheld |  | both exports | never |  |
| any | `billable_time.accounting_connection_created` | withheld |  | both exports | never |  |
| any | `billable_time.accounting_connection_removed` | withheld |  | both exports | never |  |
| any | `billable_time.accounting_connection_replaced` | withheld |  | both exports | never |  |
| any | `billable_time.accounting_connection_updated` | withheld |  | both exports | never |  |
| any | `billable_time.contact_link_removed` | withheld |  | both exports | never |  |
| any | `billable_time.contact_link_set` | withheld |  | both exports | never |  |
| any | `billable_time.cost_rate_ended` | withheld |  | both exports | never |  |
| any | `billable_time.cost_rate_set` | withheld |  | both exports | never |  |
| any | `billable_time.customer_tax_treatment_cleared` | withheld |  | both exports | never |  |
| any | `billable_time.customer_tax_treatment_set` | withheld |  | both exports | never |  |
| any | `billable_time.invoice_draft_created` | withheld |  | both exports | never |  |
| any | `billable_time.invoice_draft_failed` | withheld |  | both exports | never |  |
| any | `billable_time.invoice_draft_released` | withheld |  | both exports | never |  |
| any | `billable_time.invoice_draft_started` | withheld |  | both exports | never |  |
| any | `billable_time.invoiced_work_mark_cleared` | withheld |  | both exports | never |  |
| any | `billable_time.invoiced_work_mark_resolved` | withheld |  | both exports | never |  |
| any | `billable_time.rate_ended` | withheld |  | both exports | never |  |
| any | `billable_time.rate_set` | withheld |  | both exports | never |  |
| `approval_request` | `cancel` | withheld |  | both exports | never |  |
| any | `chat_installation.candidate_prepared` | withheld |  | both exports | allow |  |
| any | `chat_installation.cleanup_exhausted` | withheld |  | both exports | allow |  |
| any | `chat_installation.credentials_rotated` | withheld |  | both exports | allow |  |
| any | `chat_installation.credentials_stored` | withheld |  | both exports | allow |  |
| any | `chat_installation.inbound_verified` | withheld |  | both exports | allow |  |
| any | `chat_installation.legacy_disconnected` | withheld |  | both exports | allow |  |
| any | `chat_installation.restore_started` | withheld |  | both exports | allow |  |
| any | `chat_installation.restored` | withheld |  | both exports | allow |  |
| any | `chat_installation.retired` | withheld |  | both exports | allow |  |
| any | `chat_installation.revoked` | withheld |  | both exports | allow |  |
| any | `chat_installation.switch_confirmed` | withheld |  | both exports | allow |  |
| any | `chat_installation.test_message_sent` | withheld |  | both exports | allow |  |
| any | `chat_installation.verification_failed` | withheld |  | both exports | allow |  |
| any | `closed_month.settings_changed` | withheld |  | both exports | never |  |
| any | `custom_field.archived` | withheld |  | both exports | never |  |
| any | `custom_field.created` | withheld |  | both exports | never |  |
| any | `custom_field.option_added` | withheld |  | both exports | never |  |
| any | `custom_field.option_archived` | withheld |  | both exports | never |  |
| any | `custom_field.option_renamed` | withheld |  | both exports | never |  |
| any | `custom_field.option_reordered` | withheld |  | both exports | never |  |
| any | `custom_field.option_restored` | withheld |  | both exports | never |  |
| any | `custom_field.renamed` | withheld |  | both exports | never |  |
| any | `custom_field.reordered` | withheld |  | both exports | never |  |
| any | `custom_field.restored` | withheld |  | both exports | never |  |
| any | `custom_field.updated` | withheld |  | both exports | never |  |
| any | `customer.created` | withheld |  | both exports | allow |  |
| any | `customer.deleted` | withheld |  | both exports | allow |  |
| any | `customer.updated` | withheld |  | both exports | allow |  |
| any | `deactivation.follow_up_closed` | withheld |  | both exports | allow |  |
| any | `driving_authorization.ended` | withheld |  | both exports | allow |  |
| any | `driving_licence.intended_driver_removed` | withheld |  | both exports | never |  |
| any | `driving_licence.intended_driver_set` | withheld |  | both exports | never |  |
| any | `driving_licence.verifier_revoked` | withheld |  | both exports | allow |  |
| any | `employee.contractor_details_updated` | withheld |  | both exports | never |  |
| any | `employee.contractor_terms_ended` | withheld |  | both exports | never |  |
| any | `employee.contractor_terms_set` | withheld |  | both exports | never |  |
| any | `employee.employment_start_corrected` | withheld |  | both exports | allow |  |
| any | `employee.invitation_contractor_terms_not_applied` | withheld |  | both exports | allow |  |
| any | `employee.invitation_draft_not_applied` | withheld |  | both exports | allow |  |
| any | `employee.personnel_number_dropped` | withheld |  | both exports | allow |  |
| any | `employee.planned_engagement_end_not_applied` | withheld |  | both exports | allow |  |
| any | `employee.tracking_date_changed` | withheld |  | both exports | allow |  |
| any | `employee_on_call_frame.changed` | withheld |  | both exports | never |  |
| any | `equipment.item_updated` | withheld |  | both exports | never |  |
| any | `equipment.photo_added` | withheld |  | both exports | never |  |
| any | `equipment.photo_cover_chosen` | withheld |  | both exports | never |  |
| any | `equipment.photo_removed` | withheld |  | both exports | never |  |
| `approval_request` | `escalate` | withheld |  | both exports | never |  |
| any | `expense_officer.grant_changed` | withheld |  | both exports | never |  |
| any | `expense_officer.grant_created` | withheld |  | both exports | never |  |
| any | `expense_officer.grant_revoked` | withheld |  | both exports | never |  |
| any | `go_live.exclusion_created` | withheld |  | both exports | allow |  |
| any | `go_live.exclusion_lifted` | withheld |  | both exports | allow |  |
| any | `go_live.group_teams_changed` | withheld |  | both exports | allow |  |
| any | `implementation_checklist.item_confirmed` | withheld |  | both exports | allow |  |
| any | `implementation_checklist.item_unconfirmed` | withheld |  | both exports | allow |  |
| any | `import_csv_mapping_changed` | withheld |  | both exports | never |  |
| any | `kiosk.created` | withheld |  | both exports | allow |  |
| any | `kiosk.paired` | withheld |  | both exports | allow |  |
| any | `kiosk.pairing_code_issued` | withheld |  | both exports | allow |  |
| any | `kiosk.revoked` | withheld |  | both exports | allow |  |
| any | `kiosk.token_rotated` | withheld |  | both exports | allow |  |
| any | `kiosk.updated` | withheld |  | both exports | allow |  |
| any | `location.created` | withheld |  | both exports | allow |  |
| any | `location.deleted` | withheld |  | both exports | allow |  |
| any | `location.updated` | withheld |  | both exports | allow |  |
| any | `mfa.access_allowed` | withheld |  | both exports | never |  |
| any | `mfa.access_denied` | withheld |  | both exports | never |  |
| any | `mfa.activation_acknowledged` | withheld |  | both exports | never |  |
| any | `mfa.authentication_invalidated` | withheld |  | both exports | never |  |
| any | `mfa.backup_code_recovery` | withheld |  | both exports | never |  |
| any | `mfa.deadline_assigned` | withheld |  | both exports | never |  |
| any | `mfa.policy_changed` | withheld |  | both exports | never |  |
| any | `mfa.qualifying_authentication` | withheld |  | both exports | never |  |
| any | `organization.created` | withheld |  | both exports | never |  |
| any | `organization.tracking_dates_changed` | withheld |  | both exports | allow |  |
| any | `payroll_access.grant_changed` | withheld |  | both exports | never |  |
| any | `payroll_access.grant_created` | withheld |  | both exports | never |  |
| any | `payroll_access.grant_revoked` | withheld |  | both exports | never |  |
| any | `payroll_baseline.inspect` | withheld |  | both exports | never |  |
| any | `payroll_baseline.list` | withheld |  | both exports | never |  |
| any | `payroll_comparison.download` | withheld |  | both exports | never |  |
| any | `payroll_comparison.prepare` | withheld |  | both exports | never |  |
| any | `payroll_comparison.view` | withheld |  | both exports | never |  |
| any | `payroll_export.days_settled` | withheld |  | both exports | never |  |
| any | `payroll_export.days_unsettled` | withheld |  | both exports | never |  |
| any | `payroll_export.expense_wage_type_changed` | withheld |  | both exports | never |  |
| any | `payroll_export.payroll_run_discarded` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_accepted` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_cancelled` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_created` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_deleted` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_edited` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_returned` | withheld |  | both exports | never |  |
| any | `personnel_file.document_request_submitted` | withheld |  | both exports | never |  |
| any | `personnel_file.grant_changed` | withheld |  | both exports | never |  |
| any | `personnel_file.grant_created` | withheld |  | both exports | never |  |
| any | `personnel_file.grant_revoked` | withheld |  | both exports | never |  |
| any | `personnel_file.payslip_batch_confirmed` | withheld |  | both exports | never |  |
| any | `personnel_file.retention_changed` | withheld |  | both exports | never |  |
| any | `personnel_file.skill_certificate_linked` | withheld |  | both exports | never |  |
| any | `personnel_file.skill_certificate_unlinked` | withheld |  | both exports | never |  |
| any | `personnel_file.visibility_changed` | withheld |  | both exports | never |  |
| any | `personnel_file.zip_download_aborted` | withheld |  | both exports | never |  |
| any | `personnel_file.zip_downloaded` | withheld |  | both exports | never |  |
| any | `position_capture.settings_changed` | withheld |  | both exports | never |  |
| any | `project.archived` | withheld |  | both exports | never |  |
| any | `project.assignment_added` | withheld |  | both exports | allow |  |
| any | `project.assignment_removed` | withheld |  | both exports | allow |  |
| any | `project.created` | withheld |  | both exports | allow |  |
| any | `project.manager_assigned` | withheld |  | both exports | allow |  |
| any | `project.manager_removed` | withheld |  | both exports | allow |  |
| any | `project.status_changed` | withheld |  | both exports | never |  |
| any | `project.task_created` | withheld |  | both exports | allow |  |
| any | `project.task_deleted` | withheld |  | both exports | allow |  |
| any | `project.task_done` | withheld |  | both exports | allow |  |
| any | `project.task_reopened` | withheld |  | both exports | allow |  |
| any | `project.task_updated` | withheld |  | both exports | allow |  |
| any | `project.updated` | withheld |  | both exports | allow |  |
| any | `project_template.created` | withheld |  | both exports | allow |  |
| any | `project_template.deleted` | withheld |  | both exports | allow |  |
| any | `project_template.updated` | withheld |  | both exports | allow |  |
| `approval_request` | `reject` | withheld |  | both exports | never |  |
| `membership` | `reject` | withheld |  | both exports | never |  |
| any | `report_share_link.auto_revoked` | withheld |  | both exports | allow |  |
| any | `report_share_link.created` | withheld |  | both exports | allow | actor |
| any | `report_share_link.revoked` | withheld |  | both exports | allow |  |
| `approval_request` | `return` | withheld |  | both exports | never |  |
| any | `scheduled_export.created` | withheld |  | both exports | allow |  |
| any | `scheduled_export.deleted` | withheld |  | both exports | allow |  |
| any | `scheduled_export.delivered` | withheld |  | both exports | allow |  |
| any | `scheduled_export.owner_changed` | withheld |  | both exports | allow |  |
| any | `scheduled_export.paused` | withheld |  | both exports | allow |  |
| any | `scheduled_export.resumed` | withheld |  | both exports | allow |  |
| any | `scheduled_export.run_failed` | withheld |  | both exports | allow |  |
| any | `scheduled_export.run_requested` | withheld |  | both exports | allow |  |
| any | `scheduled_export.updated` | withheld |  | both exports | allow |  |
| any | `shift.unassigned` | withheld |  | both exports | allow |  |
| any | `statutory.preferences_updated` | withheld |  | both exports | allow |  |
| any | `subarea.created` | withheld |  | both exports | never |  |
| any | `subarea.deleted` | withheld |  | both exports | never |  |
| any | `subarea.updated` | withheld |  | both exports | never |  |
| any | `surcharge.assignment_created` | withheld |  | both exports | never |  |
| any | `surcharge.assignment_deleted` | withheld |  | both exports | never |  |
| any | `surcharge.model_created` | withheld |  | both exports | never |  |
| any | `surcharge.model_deleted` | withheld |  | both exports | never |  |
| any | `surcharge.model_updated` | withheld |  | both exports | never |  |
| any | `surcharge.rule_created` | withheld |  | both exports | never |  |
| any | `surcharge.rule_deleted` | withheld |  | both exports | never |  |
| any | `surcharge.rule_updated` | withheld |  | both exports | never |  |
| any | `team.created` | withheld |  | both exports | never |  |
| any | `team.deleted` | withheld |  | both exports | never |  |
| any | `team.updated` | withheld |  | both exports | never |  |
| any | `travel_expense.export_cancelled` | withheld |  | both exports | allow |  |
| any | `travel_expense.export_created` | withheld |  | both exports | allow |  |
| any | `travel_expense.export_downloaded` | withheld |  | both exports | allow |  |
| any | `travel_expense.export_retried` | withheld |  | both exports | allow |  |
| any | `travel_expense.policy_version_activated` | withheld |  | both exports | allow | actor |
| any | `travel_expense.policy_version_withdrawn` | withheld |  | both exports | allow | actor |
| any | `travel_expense.project_exception_authorized` | withheld |  | both exports | allow |  |
| any | `travel_expense.receipt_exceptions_changed` | withheld |  | both exports | allow |  |
| any | `travel_expense.reference_rate_approved` | withheld |  | both exports | allow | actor |
| any | `travel_expense.reference_rate_revoked` | withheld |  | both exports | allow | actor |
| any | `travel_expense.reimbursement_channel_changed` | withheld |  | both exports | never |  |
| any | `vacation.historical_usage_reconciled` | withheld |  | both exports | never |  |
| any | `vehicle.archived` | withheld |  | both exports | never |  |
| any | `vehicle.created` | withheld |  | both exports | never |  |
| any | `vehicle.deleted` | withheld |  | both exports | never |  |
| any | `vehicle.photo_added` | withheld |  | both exports | never |  |
| any | `vehicle.photo_removed` | withheld |  | both exports | never |  |
| any | `vehicle.restored` | withheld |  | both exports | never |  |
| any | `vehicle.updated` | withheld |  | both exports | never |  |
| any | `vehicle_use.assignment_removed` | withheld |  | both exports | never |  |
| any | `vehicle_use.assignment_set` | withheld |  | both exports | never |  |
| any | `vehicle_use.settings_changed` | withheld |  | both exports | never |  |
| any | `work_policy.retired` | withheld |  | both exports | never |  |
| any | `works_council.export_failed` | withheld |  | both exports | never |  |
| any | `works_council.export_requested` | withheld |  | both exports | never |  |
| any | `works_council.portal_viewed` | withheld |  | both exports | never |  |
| any | `works_council.settings_updated` | withheld |  | both exports | never |  |
