-- § 6 Abs. 2 ArbZG night workers (#2129, spec #2060): the employer-confirmed, effective-dated
-- night-worker flag on employment terms, its contract template default, and the 4-week averaging
-- window statutory baseline. Idempotent: install-statutory-foundation re-applies it after schema push.
ALTER TABLE "employee_employment_history" ADD COLUMN IF NOT EXISTS "arbzg_night_worker" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "contract_template_version" ADD COLUMN IF NOT EXISTS "default_arbzg_night_worker" boolean;
--> statement-breakpoint
-- Platform rows (organization_id IS NULL) need the transaction-local maintenance setting.
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO statutory_threshold (country_code, threshold_key, effective_from_date, integer_value, unit, legal_reference, notes)
VALUES
 ('DE', 'de_arbzg_night_worker_window_weeks', '1994-07-01', 4, 'weeks', '§ 6 Abs. 2 ArbZG', 'Rolling averaging window of 4 weeks for night workers')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SELECT set_config('z8.statutory_baseline_maintenance', 'off', true);
