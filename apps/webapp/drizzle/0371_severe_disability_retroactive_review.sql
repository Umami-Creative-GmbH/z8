-- #2141 (spec #2062): retroactive severe disability status in committed leave years. A committed
-- year keeps the additional leave (§ 208 SGB IX) it was committed with (ADR 0005); a difference
-- the records derive later waits for HR review and is restored, once, into an open year.
CREATE TABLE IF NOT EXISTS "severe_disability_committed_leave" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"transfer_id" uuid NOT NULL,
	"days" numeric NOT NULL,
	"rule" text NOT NULL,
	"earning_policy_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "severe_disability_committed_leave_days_check" CHECK ("days" > 0),
	CONSTRAINT "severe_disability_committed_leave_rule_check" CHECK ("rule" IN ('status_all_year','status_part_year'))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_committed_leave" ADD CONSTRAINT "severe_disability_committed_leave_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_committed_leave" ADD CONSTRAINT "severe_disability_committed_leave_transfer_id_vacation_carryover_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."vacation_carryover_transfer"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_committed_leave" ADD CONSTRAINT "severe_disability_committed_leave_earning_policy_id_vacation_allowance_id_fk" FOREIGN KEY ("earning_policy_id") REFERENCES "public"."vacation_allowance"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_committed_leave" ADD CONSTRAINT "severe_disability_committed_leave_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "severe_disability_committed_leave_year_idx" ON "severe_disability_committed_leave" USING btree ("organization_id","employee_id","year");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "severe_disability_leave_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"earning_year" integer NOT NULL,
	"earning_policy_id" uuid,
	"committed_days" numeric NOT NULL,
	"derived_days" numeric NOT NULL,
	"difference_days" numeric NOT NULL,
	"reviewed_through_days" numeric NOT NULL,
	"decision" text NOT NULL,
	"restored_days" numeric DEFAULT '0' NOT NULL,
	"restored_into_year" integer,
	"reason_code" text,
	"decided_by" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "severe_disability_leave_review_difference_check" CHECK ("difference_days" > 0),
	CONSTRAINT "severe_disability_leave_review_decision_check" CHECK ("decision" IN ('restored','not_restored')),
	-- No free text: a refusal names one of a fixed list of non-medical reasons; a restoration none.
	CONSTRAINT "severe_disability_leave_review_reason_code_check" CHECK ("reason_code" IS NULL OR "reason_code" IN ('granted_outside_z8','status_not_confirmed','earlier_entry_corrected')),
	CONSTRAINT "severe_disability_leave_review_outcome_check" CHECK (
		("decision" = 'restored' AND "restored_days" = "difference_days" AND "restored_into_year" > "earning_year" AND "reason_code" IS NULL)
		OR ("decision" = 'not_restored' AND "restored_days" = 0 AND "restored_into_year" IS NULL AND "reason_code" IS NOT NULL)
	)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_leave_review" ADD CONSTRAINT "severe_disability_leave_review_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_leave_review" ADD CONSTRAINT "severe_disability_leave_review_earning_policy_id_vacation_allowance_id_fk" FOREIGN KEY ("earning_policy_id") REFERENCES "public"."vacation_allowance"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_leave_review" ADD CONSTRAINT "severe_disability_leave_review_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "severe_disability_leave_review" ADD CONSTRAINT "severe_disability_leave_review_employee_fk" FOREIGN KEY ("employee_id","organization_id") REFERENCES "public"."employee"("id","organization_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "severe_disability_leave_review_difference_idx" ON "severe_disability_leave_review" USING btree ("organization_id","employee_id","earning_year","reviewed_through_days");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "severe_disability_leave_review_restored_idx" ON "severe_disability_leave_review" USING btree ("organization_id","employee_id","restored_into_year");
--> statement-breakpoint
-- A decision is final: a restoration already counts in balances. Only a foreign key clearing a
-- deleted user or policy may touch a row.
CREATE OR REPLACE FUNCTION "severe_disability_leave_review_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF NEW.id IS DISTINCT FROM OLD.id
		OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
		OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
		OR NEW.earning_year IS DISTINCT FROM OLD.earning_year
		OR (NEW.earning_policy_id IS DISTINCT FROM OLD.earning_policy_id AND NEW.earning_policy_id IS NOT NULL)
		OR NEW.committed_days IS DISTINCT FROM OLD.committed_days
		OR NEW.derived_days IS DISTINCT FROM OLD.derived_days
		OR NEW.difference_days IS DISTINCT FROM OLD.difference_days
		OR NEW.reviewed_through_days IS DISTINCT FROM OLD.reviewed_through_days
		OR NEW.decision IS DISTINCT FROM OLD.decision
		OR NEW.restored_days IS DISTINCT FROM OLD.restored_days
		OR NEW.restored_into_year IS DISTINCT FROM OLD.restored_into_year
		OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
		OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
		OR (NEW.decided_by IS DISTINCT FROM OLD.decided_by AND NEW.decided_by IS NOT NULL)
	THEN
		RAISE EXCEPTION USING
			ERRCODE = '55000',
			MESSAGE = 'A severe disability leave review is final';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "severe_disability_leave_review_guard" ON "severe_disability_leave_review";
--> statement-breakpoint
CREATE TRIGGER "severe_disability_leave_review_guard"
BEFORE UPDATE ON "severe_disability_leave_review"
FOR EACH ROW EXECUTE FUNCTION "severe_disability_leave_review_guard"();
--> statement-breakpoint
-- Restored § 208 days a later year-end carried into a stored row (#2141): part of its undated days
-- that never expire automatically, neither by a leave notice nor by the 15-month rule.
ALTER TABLE "vacation_earning_year_leave" ADD COLUMN IF NOT EXISTS "never_expiring_days" numeric DEFAULT '0' NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'vacation_earning_year_leave_never_expiring_check'
			AND conrelid = 'public.vacation_earning_year_leave'::regclass
	) THEN
		ALTER TABLE "vacation_earning_year_leave"
			ADD CONSTRAINT "vacation_earning_year_leave_never_expiring_check"
			CHECK ("never_expiring_days" >= 0 AND "never_expiring_days" <= "undated_days");
	END IF;
END $$;
