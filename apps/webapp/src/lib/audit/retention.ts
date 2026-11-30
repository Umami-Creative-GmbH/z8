/**
 * How long audit records are kept before the `old_audit_logs` cleanup deletes
 * them. Records that follow the audit-log lifetime (the position stamp access
 * log, consents and declines; spec #766) use the same value, and migration 0148
 * hard-codes it in the access log's delete guard.
 *
 * Exceptions (`cleanup.ts`): `work_policy.retired` is kept for good. An on-call frame change is kept
 * while its employee exists, but loses the frames it changed at this limit: agreements to calls
 * need its id and days (#2061). The export's README states the latter.
 */
export const AUDIT_LOG_RETENTION_DAYS = 365;
