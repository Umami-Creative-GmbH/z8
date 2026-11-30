/**
 * The `audit_log.entity_type` of the severe disability record's entries (#2138): its periods'
 * and the days HR states were already granted (#2140). Every reader of
 * the audit log that shows entries to someone leaves these out unless that person holds the
 * severe disability permission (`hiddenAuditEntityTypesFor`).
 */
export const SEVERE_DISABILITY_AUDIT_ENTITY_TYPE = "severe_disability_period";
