-- § 3 ArbZG working-time average (#2128, spec #2060): statutory baselines of the averaging monitor.
-- Platform rows (organization_id IS NULL) need the transaction-local maintenance setting.
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO statutory_threshold (country_code, threshold_key, effective_from_date, integer_value, unit, legal_reference, notes)
VALUES
 ('DE', 'de_arbzg_average_daily_minutes', '1994-07-01', 480, 'minutes', '§ 3 Satz 2 ArbZG', 'Average of eight hours per Werktag'),
 ('DE', 'de_arbzg_average_window_weeks', '1994-07-01', 24, 'weeks', '§ 3 Satz 2 ArbZG', 'Rolling averaging window of 24 weeks')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SELECT set_config('z8.statutory_baseline_maintenance', 'off', true);
