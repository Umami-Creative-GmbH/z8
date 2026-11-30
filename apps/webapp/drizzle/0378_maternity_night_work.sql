-- #2119 (spec #2058): the hours of § 5 MuSchG as baselines, and the authority's decisions that end the
-- evening exception (§ 28 MuSchG). An ending applies from its recording until it is withdrawn (the
-- void columns) and is never edited; it holds no reason, document or note. Idempotent: `db:push`
-- re-applies it for the baselines schema push cannot create.
CREATE TABLE IF NOT EXISTS "employee_maternity_evening_ending" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"ending_kind" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	CONSTRAINT "employee_maternity_evening_ending_organization_fk"
		FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_evening_ending_employee_fk"
		FOREIGN KEY ("employee_id", "organization_id")
		REFERENCES "employee"("id", "organization_id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_evening_ending_created_by_fk"
		FOREIGN KEY ("created_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_evening_ending_voided_by_fk"
		FOREIGN KEY ("voided_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_evening_ending_kind_check"
		CHECK ("ending_kind" IN ('refusal', 'provisional_prohibition')),
	CONSTRAINT "employee_maternity_evening_ending_void_check"
		CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_maternity_evening_ending_lookup_idx"
	ON "employee_maternity_evening_ending" ("organization_id", "employee_id", "created_at");
--> statement-breakpoint
SELECT set_config('z8.statutory_baseline_maintenance', 'on', true);
--> statement-breakpoint
INSERT INTO "statutory_threshold" (
	"organization_id", "country_code", "threshold_key", "effective_from_date", "effective_until_date",
	"integer_value", "currency", "unit", "legal_reference", "notes"
)
VALUES
	(NULL, 'DE', 'de_muschg_night_start', '2018-01-01', NULL, 1200, NULL, 'minute_of_day', '§ 5 Abs. 1 MuSchG', '20:00 local time'),
	(NULL, 'DE', 'de_muschg_evening_exception_end', '2018-01-01', NULL, 1320, NULL, 'minute_of_day', '§ 5 Abs. 1, § 28 MuSchG', '22:00 local time'),
	(NULL, 'DE', 'de_muschg_night_end', '2018-01-01', NULL, 360, NULL, 'minute_of_day', '§ 5 Abs. 1 MuSchG', '06:00 local time')
ON CONFLICT ("country_code", "threshold_key", "effective_from_date") WHERE "organization_id" IS NULL
DO NOTHING;
--> statement-breakpoint
SELECT set_config('z8.statutory_baseline_maintenance', 'off', true);
