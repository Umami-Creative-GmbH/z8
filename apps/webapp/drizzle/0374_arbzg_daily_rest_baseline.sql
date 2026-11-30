-- #2126 (spec #2059): the § 5 Abs. 1 ArbZG daily rest an adult's replacement rest day must be connected
-- to (§ 11 Abs. 4 ArbZG) where no work policy sets a minimum rest period. Platform-managed,
-- effective-dated statutory value.
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO statutory_threshold (country_code, threshold_key, effective_from_date, integer_value, unit, legal_reference)
VALUES
 ('DE', 'de_arbzg_min_daily_rest_minutes', '1994-07-01', 660, 'minutes', '§ 5 Abs. 1 ArbZG')
ON CONFLICT DO NOTHING;
