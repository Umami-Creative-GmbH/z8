-- #2087: HR reviews identifiable leave lost before its earning policy was classified (#2080).
--
-- One final decision per identified loss (`loss_key`, unique per organization): HR restores the
-- lost days to their original earning year, or documents why the expiry stands. A restoration
-- credits the days as leave of that earning year and earning policy in `restored_into_year`, the
-- organization-local year of the decision, so they are requestable at once. The unique key keeps a
-- repeated or concurrent restoration from crediting the same loss twice.
CREATE TABLE IF NOT EXISTS "vacation_leave_loss_review" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "loss_key" text NOT NULL,
 "loss_reason" text NOT NULL CHECK (loss_reason IN ('expired','carryover_not_allowed','carryover_capped')),
 "earning_year" integer NOT NULL,
 "earning_policy_id" uuid REFERENCES "vacation_allowance"("id") ON DELETE SET NULL,
 "portion" text NOT NULL CHECK (portion IN ('all','statutory','extra')),
 "lost_days" numeric NOT NULL CHECK (lost_days > 0),
 "decision" text NOT NULL CHECK (decision IN ('restored','expiry_stands')),
 "restored_days" numeric DEFAULT 0 NOT NULL,
 "restored_into_year" integer,
 "decision_reason" text,
 "decided_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "decided_at" timestamp with time zone DEFAULT now() NOT NULL,
 CONSTRAINT "vacation_leave_loss_review_outcome_check" CHECK (
	(decision = 'restored' AND restored_days = lost_days AND restored_into_year > earning_year)
	OR (decision = 'expiry_stands' AND restored_days = 0 AND restored_into_year IS NULL
		AND length(btrim(coalesce(decision_reason, ''))) > 0)
 ),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_loss_review_loss_idx" ON "vacation_leave_loss_review" (organization_id,loss_key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_loss_review_restored_idx" ON "vacation_leave_loss_review" (organization_id,employee_id,restored_into_year);
--> statement-breakpoint
-- A decision is final: a restoration already counts in balances. Only a foreign key clearing a
-- deleted user or policy may touch a row.
CREATE OR REPLACE FUNCTION "vacation_leave_loss_review_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF NEW.id IS DISTINCT FROM OLD.id
		OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
		OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
		OR NEW.loss_key IS DISTINCT FROM OLD.loss_key
		OR NEW.loss_reason IS DISTINCT FROM OLD.loss_reason
		OR NEW.earning_year IS DISTINCT FROM OLD.earning_year
		OR (NEW.earning_policy_id IS DISTINCT FROM OLD.earning_policy_id AND NEW.earning_policy_id IS NOT NULL)
		OR NEW.portion IS DISTINCT FROM OLD.portion
		OR NEW.lost_days IS DISTINCT FROM OLD.lost_days
		OR NEW.decision IS DISTINCT FROM OLD.decision
		OR NEW.restored_days IS DISTINCT FROM OLD.restored_days
		OR NEW.restored_into_year IS DISTINCT FROM OLD.restored_into_year
		OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason
		OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
		OR (NEW.decided_by IS DISTINCT FROM OLD.decided_by AND NEW.decided_by IS NOT NULL)
	THEN
		RAISE EXCEPTION USING
			ERRCODE = '55000',
			MESSAGE = 'A historical leave loss review is final';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "vacation_leave_loss_review_guard" ON "vacation_leave_loss_review";
--> statement-breakpoint
CREATE TRIGGER "vacation_leave_loss_review_guard"
BEFORE UPDATE ON "vacation_leave_loss_review"
FOR EACH ROW EXECUTE FUNCTION "vacation_leave_loss_review_guard"();
