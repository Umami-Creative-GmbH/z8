-- #2140 (spec #2062): the days of additional leave for severe disability (§ 208 SGB IX) that HR
-- states an employee's custom allowance or manual adjustments of one leave year already include.
-- No row means 0. Read and written only under the severe disability permission.
CREATE TABLE IF NOT EXISTS "employee_severe_disability_already_granted" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_year" integer NOT NULL,
	"days" numeric(5, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeeSevereDisabilityAlreadyGranted_days_check" CHECK ("days" > 0),
	CONSTRAINT "employeeSevereDisabilityAlreadyGranted_year_check" CHECK ("leave_year" BETWEEN 1900 AND 9999)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_already_granted" ADD CONSTRAINT "employee_severe_disability_already_granted_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_already_granted" ADD CONSTRAINT "employee_severe_disability_already_granted_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_already_granted" ADD CONSTRAINT "employee_severe_disability_already_granted_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_severe_disability_already_granted" ADD CONSTRAINT "employeeSevereDisabilityAlreadyGranted_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "employeeSevereDisabilityAlreadyGranted_org_employee_year_idx" ON "employee_severe_disability_already_granted" USING btree ("organization_id","employee_id","leave_year");
