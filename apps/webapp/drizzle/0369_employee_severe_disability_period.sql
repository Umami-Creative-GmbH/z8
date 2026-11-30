-- #2138 (spec #2062): the periods in which an employee's recognised severe disability
-- (§ 208 SGB IX) applies, per organization. Dates only: no degree of disability, diagnosis,
-- document or note. One employee's periods never overlap; `valid_until` is the last eligible
-- day and null while open-ended. Idempotent, so `db:install-statutory-foundation` re-applies
-- the overlap exclusion to a table `drizzle-kit push` created.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_severe_disability_period" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"valid_until" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeeSevereDisabilityPeriod_dates_check" CHECK ("valid_until" IS NULL OR "valid_until" >= "valid_from")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_period" ADD CONSTRAINT "employee_severe_disability_period_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_period" ADD CONSTRAINT "employee_severe_disability_period_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_period" ADD CONSTRAINT "employee_severe_disability_period_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_period" ADD CONSTRAINT "employeeSevereDisabilityPeriod_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employeeSevereDisabilityPeriod_org_employee_idx" ON "employee_severe_disability_period" USING btree ("organization_id","employee_id");
--> statement-breakpoint
-- Added outside CREATE TABLE so the installer can add it to a pushed table (push does not know
-- exclusion constraints). Both bounds inclusive; a null upper bound is unbounded.
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'employee_severe_disability_period_no_overlap'
			AND conrelid = 'public.employee_severe_disability_period'::regclass
	) THEN
		ALTER TABLE "employee_severe_disability_period"
			ADD CONSTRAINT "employee_severe_disability_period_no_overlap"
			EXCLUDE USING gist (
				"organization_id" WITH =,
				"employee_id" WITH =,
				daterange("valid_from", "valid_until", '[]') WITH &&
			);
	END IF;
END $$;
