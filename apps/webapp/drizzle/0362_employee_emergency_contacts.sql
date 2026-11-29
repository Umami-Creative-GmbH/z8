-- #2110 (spec #2107): an employee's emergency contacts (at most two) and private phone
-- number per organization, outside personal details: current values only, changed
-- directly by the employee or an org admin. Someone else's change tells the employee.
ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'emergency_contacts_changed';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_emergency_contact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"relationship" text NOT NULL,
	"phone_number" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeeEmergencyContact_org_employee_position_unique" UNIQUE("organization_id","employee_id","position"),
	CONSTRAINT "employeeEmergencyContact_position_check" CHECK ("position" IN (1, 2)),
	CONSTRAINT "employeeEmergencyContact_name_check" CHECK (char_length("name") BETWEEN 1 AND 100),
	CONSTRAINT "employeeEmergencyContact_relationship_check" CHECK (char_length("relationship") BETWEEN 1 AND 50),
	CONSTRAINT "employeeEmergencyContact_phone_number_check" CHECK (char_length("phone_number") <= 30 AND "phone_number" ~ '^[0-9 +/()-]*[0-9][0-9 +/()-]*$')
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_emergency_contact" ADD CONSTRAINT "employee_emergency_contact_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_emergency_contact" ADD CONSTRAINT "employee_emergency_contact_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_emergency_contact" ADD CONSTRAINT "employee_emergency_contact_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_emergency_contact" ADD CONSTRAINT "employeeEmergencyContact_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_private_phone_number" (
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"phone_number" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeePrivatePhoneNumber_pk" PRIMARY KEY("organization_id","employee_id"),
	CONSTRAINT "employeePrivatePhoneNumber_phone_number_check" CHECK (char_length("phone_number") <= 30 AND "phone_number" ~ '^[0-9 +/()-]*[0-9][0-9 +/()-]*$')
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_private_phone_number" ADD CONSTRAINT "employee_private_phone_number_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_private_phone_number" ADD CONSTRAINT "employee_private_phone_number_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_private_phone_number" ADD CONSTRAINT "employee_private_phone_number_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_private_phone_number" ADD CONSTRAINT "employeePrivatePhoneNumber_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
