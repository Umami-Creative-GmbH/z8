-- #2123 (spec #2059): adult ArbZG § 11 Sunday and holiday rest baselines. Platform-managed,
-- effective-dated statutory values; § 12 ArbZG collective arrangements never change these rows.
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO statutory_threshold (country_code, threshold_key, effective_from_date, integer_value, unit, legal_reference)
VALUES
 ('DE', 'de_arbzg_min_free_sundays_per_year', '1994-07-01', 15, 'days', '§ 11 Abs. 1 ArbZG'),
 ('DE', 'de_arbzg_sunday_replacement_window_days', '1994-07-01', 14, 'days', '§ 11 Abs. 3 Satz 1 ArbZG'),
 ('DE', 'de_arbzg_holiday_replacement_window_days', '1994-07-01', 56, 'days', '§ 11 Abs. 3 Satz 2 ArbZG')
ON CONFLICT DO NOTHING;
