-- A pending duty of an owner-routed approval kind (personal details change
-- requests, #2072) is never handed over to a departure's replacement: one
-- `approval_release` task per duty asks the kind's module to re-route it.
ALTER TABLE "employee_departure_task" DROP CONSTRAINT IF EXISTS "employeeDepartureTask_kind_check";--> statement-breakpoint
ALTER TABLE "employee_departure_task" ADD CONSTRAINT "employeeDepartureTask_kind_check" CHECK (kind IN ('dispatch_departure', 'session_revocation', 'billing_sync', 'clock_postprocess', 'notify_review', 'clock_repair', 'approval_handover', 'notify_deputy_release', 'notify_data_export_reminder', 'approval_release'));
