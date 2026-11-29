-- § 7 ArbZG averaging deviation (#2130, spec #2060): an organization statutory preference naming
-- the collective or works agreement and its enabling clause, and the averaging windows it sets in
-- whole weeks (1..52) for the standard rule and for night workers. All three null: no deviation.
-- The reference needs a character JavaScript's trim() keeps, as the server validation requires.
-- Re-runnable: `drizzle-kit push` may already have created the columns and the check.
ALTER TABLE "organization_statutory_preference" ADD COLUMN IF NOT EXISTS "arbzg_deviation_agreement_reference" text;--> statement-breakpoint
ALTER TABLE "organization_statutory_preference" ADD COLUMN IF NOT EXISTS "arbzg_deviation_standard_window_weeks" integer;--> statement-breakpoint
ALTER TABLE "organization_statutory_preference" ADD COLUMN IF NOT EXISTS "arbzg_deviation_night_worker_window_weeks" integer;--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organization_statutory_preference_arbzg_deviation_check') THEN
		ALTER TABLE "organization_statutory_preference" ADD CONSTRAINT "organization_statutory_preference_arbzg_deviation_check" CHECK (("arbzg_deviation_agreement_reference" IS NULL AND "arbzg_deviation_standard_window_weeks" IS NULL AND "arbzg_deviation_night_worker_window_weeks" IS NULL) OR ("arbzg_deviation_agreement_reference" IS NOT NULL AND "arbzg_deviation_standard_window_weeks" IS NOT NULL AND "arbzg_deviation_night_worker_window_weeks" IS NOT NULL AND "arbzg_deviation_agreement_reference" ~ '[^\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]' AND length(btrim("arbzg_deviation_agreement_reference")) <= 500 AND "arbzg_deviation_standard_window_weeks" BETWEEN 1 AND 52 AND "arbzg_deviation_night_worker_window_weeks" BETWEEN 1 AND 52));
	END IF;
END $$;
