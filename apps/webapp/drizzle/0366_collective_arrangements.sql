-- #2125 (spec #2059): the § 12 ArbZG collective arrangement of a work policy version's regulation.
-- All five columns are NULL without one. With one, the reference, sector, agreed minimum of free
-- Sundays and holiday rule are required: the minimum between the sector's floor (§ 12 Satz 1 Nr. 1;
-- any other sector keeps 15) and 15, and a number of days only for a holiday window of its own.
-- The reference is one line: no control character and no white space but single spaces between words.
ALTER TABLE "work_policy_regulation" ADD COLUMN IF NOT EXISTS "collective_arrangement_reference" text;
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" ADD COLUMN IF NOT EXISTS "collective_arrangement_sector" text;
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" ADD COLUMN IF NOT EXISTS "collective_arrangement_min_free_sundays" integer;
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" ADD COLUMN IF NOT EXISTS "collective_arrangement_holiday_rule" text;
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" ADD COLUMN IF NOT EXISTS "collective_arrangement_holiday_window_days" integer;
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" DROP CONSTRAINT IF EXISTS "work_policy_regulation_collective_arrangement_check";
--> statement-breakpoint
ALTER TABLE "work_policy_regulation" ADD CONSTRAINT "work_policy_regulation_collective_arrangement_check" CHECK (
	num_nonnulls(
		"collective_arrangement_reference", "collective_arrangement_sector",
		"collective_arrangement_min_free_sundays", "collective_arrangement_holiday_rule",
		"collective_arrangement_holiday_window_days"
	) = 0
	OR (
		num_nulls(
			"collective_arrangement_reference", "collective_arrangement_sector",
			"collective_arrangement_min_free_sundays", "collective_arrangement_holiday_rule"
		) = 0
		AND char_length("collective_arrangement_reference") BETWEEN 1 AND 500
		AND "collective_arrangement_reference" !~ '[\u0000-\u001F\u007F-\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'
		AND "collective_arrangement_reference" !~ '^ | $|  '
		AND "collective_arrangement_min_free_sundays" <= 15
		AND "collective_arrangement_min_free_sundays" >= CASE "collective_arrangement_sector"
			WHEN 'public_order' THEN 10
			WHEN 'hospital_care' THEN 10
			WHEN 'hospitality_household' THEN 10
			WHEN 'transport' THEN 10
			WHEN 'broadcasting' THEN 8
			WHEN 'theatre' THEN 8
			WHEN 'orchestra' THEN 8
			WHEN 'shows' THEN 8
			WHEN 'cinema' THEN 6
			WHEN 'animal_husbandry' THEN 6
			WHEN 'other' THEN 15
			ELSE 16
		END
		AND CASE "collective_arrangement_holiday_rule"
			WHEN 'own_window' THEN
				"collective_arrangement_holiday_window_days" IS NOT NULL
				AND "collective_arrangement_holiday_window_days" BETWEEN 2 AND 366
			WHEN 'statutory' THEN "collective_arrangement_holiday_window_days" IS NULL
			WHEN 'none' THEN "collective_arrangement_holiday_window_days" IS NULL
			ELSE false
		END
	)
);
