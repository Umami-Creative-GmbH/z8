-- #2117 (spec #2058): the maternity working-time baselines (§ 4 MuSchG, in force since 2018-01-01),
-- and the minimum breaks of § 4 ArbZG assumed to be taken in a protected adult's planned shifts.
-- Idempotent: `db:push` re-applies it for what schema push cannot create.
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO "statutory_threshold" (
	"organization_id", "country_code", "threshold_key", "effective_from_date", "effective_until_date",
	"integer_value", "currency", "unit", "legal_reference", "notes"
)
VALUES
	(NULL, 'DE', 'de_muschg_max_daily_minutes', '2018-01-01', NULL, 510, NULL, 'minutes', '§ 4 Abs. 1 MuSchG', '8.5 hours a day'),
	(NULL, 'DE', 'de_muschg_max_daily_minor_minutes', '2018-01-01', NULL, 480, NULL, 'minutes', '§ 4 Abs. 1 MuSchG', 'Under 18: 8 hours a day'),
	(NULL, 'DE', 'de_muschg_max_14_day_minutes', '2018-01-01', NULL, 5400, NULL, 'minutes', '§ 4 Abs. 1 MuSchG', '90 hours in a double week, Sundays included'),
	(NULL, 'DE', 'de_muschg_max_14_day_minor_minutes', '2018-01-01', NULL, 4800, NULL, 'minutes', '§ 4 Abs. 1 MuSchG', 'Under 18: 80 hours in a double week, Sundays included'),
	(NULL, 'DE', 'de_muschg_min_rest_minutes', '2018-01-01', NULL, 660, NULL, 'minutes', '§ 4 Abs. 2 MuSchG', '11 hours of uninterrupted rest'),
	(NULL, 'DE', 'de_arbzg_break_after_360_minutes', '2018-01-01', NULL, 30, NULL, 'minutes', '§ 4 ArbZG', 'Break for more than 6 up to 9 hours of work'),
	(NULL, 'DE', 'de_arbzg_break_after_540_minutes', '2018-01-01', NULL, 45, NULL, 'minutes', '§ 4 ArbZG', 'Break for more than 9 hours of work')
ON CONFLICT ("country_code", "threshold_key", "effective_from_date") WHERE "organization_id" IS NULL
DO NOTHING;
--> statement-breakpoint
SELECT set_config('z8.statutory_baseline_maintenance', 'off', true);
