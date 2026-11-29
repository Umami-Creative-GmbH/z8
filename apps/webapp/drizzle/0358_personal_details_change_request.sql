-- #2072 (spec #2068): an employee's personal details change request, decided through
-- the canonical-only approval kind `personal_details_change`. One open request per
-- employee, organization and part.
ALTER TYPE "approval_workflow_type" ADD VALUE IF NOT EXISTS 'personal_details_change';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personal_details_change_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"part" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"original" jsonb,
	"proposed" jsonb NOT NULL,
	"valid_from" date NOT NULL,
	"reason" text,
	"approval_workflow_id" uuid,
	"submitted_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"decision_reason" text,
	"self_approved" boolean DEFAULT false NOT NULL,
	CONSTRAINT "personalDetailsChangeRequest_part_check" CHECK ("part" IN ('bank_account', 'health_insurance')),
	CONSTRAINT "personalDetailsChangeRequest_status_check" CHECK ("status" IN ('open', 'approved', 'rejected', 'withdrawn', 'cancelled')),
	CONSTRAINT "personalDetailsChangeRequest_reason_check" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 2000),
	CONSTRAINT "personalDetailsChangeRequest_decision_reason_check" CHECK ("decision_reason" IS NULL OR char_length("decision_reason") <= 2000)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personal_details_change_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personal_details_change_request_submitted_by_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personal_details_change_request_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_workflow_fk" FOREIGN KEY ("approval_workflow_id","organization_id") REFERENCES "public"."approval_workflow"("id","organization_id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalDetailsChangeRequest_open_idx" ON "personal_details_change_request" USING btree ("organization_id","employee_id","part") WHERE "personal_details_change_request"."status" = 'open';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalDetailsChangeRequest_employee_history_idx" ON "personal_details_change_request" USING btree ("organization_id","employee_id","created_at");
