-- #2108 (spec #2107): an employee's home address as a date-effective history per
-- organization, the third part of personal details. A row without a value ends it.
CREATE TABLE IF NOT EXISTS "employee_home_address" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"street" text,
	"additional_line" text,
	"postal_code" text,
	"city" text,
	"country" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeeHomeAddress_org_employee_valid_from_unique" UNIQUE("organization_id","employee_id","valid_from"),
	CONSTRAINT "employeeHomeAddress_value_check" CHECK (("street" IS NULL AND "additional_line" IS NULL AND "postal_code" IS NULL AND "city" IS NULL AND "country" IS NULL)
				OR ("postal_code" IS NOT NULL AND "city" IS NOT NULL AND "country" IS NOT NULL)),
	CONSTRAINT "employeeHomeAddress_street_check" CHECK ("street" IS NULL OR char_length("street") BETWEEN 1 AND 120),
	CONSTRAINT "employeeHomeAddress_additional_line_check" CHECK ("additional_line" IS NULL OR char_length("additional_line") BETWEEN 1 AND 120),
	CONSTRAINT "employeeHomeAddress_postal_code_check" CHECK ("postal_code" IS NULL OR char_length("postal_code") BETWEEN 1 AND 16),
	CONSTRAINT "employeeHomeAddress_city_check" CHECK ("city" IS NULL OR char_length("city") BETWEEN 1 AND 100),
	CONSTRAINT "employeeHomeAddress_country_check" CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_home_address" ADD CONSTRAINT "employee_home_address_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_home_address" ADD CONSTRAINT "employee_home_address_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_home_address" ADD CONSTRAINT "employee_home_address_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_home_address" ADD CONSTRAINT "employeeHomeAddress_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- A personal details change request may now ask for a home address.
ALTER TABLE "personal_details_change_request" DROP CONSTRAINT IF EXISTS "personalDetailsChangeRequest_part_check";
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_part_check" CHECK ("part" IN ('bank_account', 'health_insurance', 'home_address'));
