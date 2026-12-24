-- #2412: records the annual carryover of an organization and source year, so the daily job catches up
-- in January when January 1 was missed and never runs it a second time. A run claims the row first;
-- "completed_at" stays null until it finished.
CREATE TABLE IF NOT EXISTS "vacation_carryover_run" (
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"from_year" integer NOT NULL,
	"claim_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "vacation_carryover_run_organization_id_from_year_pk" PRIMARY KEY("organization_id","from_year")
);
--> statement-breakpoint
-- Organizations whose carryover into the current organization-local year already ran. Without a
-- record, a deployment in January would run it again and overwrite carryover HR has changed since.
-- Carryover stored for a later year is no evidence: HR may enter next year's before January 1.
INSERT INTO "vacation_carryover_run" ("organization_id", "from_year", "completed_at")
SELECT "current_year"."organization_id", "current_year"."year" - 1, now()
FROM (
	SELECT "id" AS "organization_id", extract(year FROM vacation_organization_date("id"))::integer AS "year"
	FROM "organization"
) AS "current_year"
WHERE EXISTS (
	SELECT 1 FROM "vacation_carryover_transfer" AS "transfer"
	WHERE "transfer"."organization_id" = "current_year"."organization_id"
		AND "transfer"."source_year" = "current_year"."year" - 1
) OR EXISTS (
	SELECT 1 FROM "employee_vacation_allowance" AS "allowance"
	JOIN "employee" ON "employee"."id" = "allowance"."employee_id"
	WHERE "employee"."organization_id" = "current_year"."organization_id"
		AND "allowance"."year" = "current_year"."year"
		AND "allowance"."custom_carryover_days" IS NOT NULL
)
ON CONFLICT DO NOTHING;
