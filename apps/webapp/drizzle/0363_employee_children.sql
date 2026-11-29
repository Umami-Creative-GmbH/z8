-- #2109 (spec #2107, ADR 0015): an employee's children as separate records per
-- organization, holding only their current values. Removing a child deletes its row.
CREATE TABLE IF NOT EXISTS "employee_child" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text,
	"date_of_birth" date NOT NULL,
	"gender" "gender",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "employeeChild_first_name_check" CHECK (char_length("first_name") BETWEEN 1 AND 100),
	CONSTRAINT "employeeChild_last_name_check" CHECK ("last_name" IS NULL OR char_length("last_name") BETWEEN 1 AND 100)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_child" ADD CONSTRAINT "employee_child_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_child" ADD CONSTRAINT "employee_child_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_child" ADD CONSTRAINT "employee_child_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "employee_child" ADD CONSTRAINT "employeeChild_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employeeChild_org_employee_idx" ON "employee_child" USING btree ("organization_id","employee_id");
--> statement-breakpoint
-- A personal details change request may now add, correct or remove one child: it has
-- an action and no valid-from, and a removal asks for no value. An addition names its
-- child only once approved: the child the approval created.
ALTER TABLE "personal_details_change_request" ADD COLUMN IF NOT EXISTS "child_action" text;
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ADD COLUMN IF NOT EXISTS "child_id" uuid;
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ALTER COLUMN "valid_from" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ALTER COLUMN "proposed" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" DROP CONSTRAINT IF EXISTS "personalDetailsChangeRequest_part_check";
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_part_check" CHECK ("part" IN ('bank_account', 'health_insurance', 'home_address', 'child'));
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" DROP CONSTRAINT IF EXISTS "personalDetailsChangeRequest_shape_check";
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_shape_check" CHECK (("part" <> 'child' AND "child_action" IS NULL AND "child_id" IS NULL
					AND "valid_from" IS NOT NULL AND "proposed" IS NOT NULL)
				OR ("part" = 'child' AND "valid_from" IS NULL AND (
					("child_action" IS NOT DISTINCT FROM 'add' AND ("child_id" IS NULL OR "status" = 'approved') AND "proposed" IS NOT NULL)
					OR ("child_action" IS NOT DISTINCT FROM 'correct' AND "child_id" IS NOT NULL AND "proposed" IS NOT NULL)
					OR ("child_action" IS NOT DISTINCT FROM 'remove' AND "child_id" IS NOT NULL AND "proposed" IS NULL AND "reason" IS NOT NULL))));
--> statement-breakpoint
-- Open-request uniqueness becomes part-aware: one per employee and dated part, one
-- per recorded child, and any number of open requests to add a child.
DROP INDEX IF EXISTS "personalDetailsChangeRequest_open_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalDetailsChangeRequest_open_idx" ON "personal_details_change_request" USING btree ("organization_id","employee_id","part") WHERE "personal_details_change_request"."status" = 'open' AND "personal_details_change_request"."part" <> 'child';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalDetailsChangeRequest_open_child_idx" ON "personal_details_change_request" USING btree ("organization_id","child_id") WHERE "personal_details_change_request"."status" = 'open' AND "personal_details_change_request"."child_id" IS NOT NULL;
