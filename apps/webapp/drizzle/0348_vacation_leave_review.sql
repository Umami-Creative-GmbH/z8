-- #2081: days a timely vacation request protected beyond its leave's established deadline return to
-- HR review when the request is denied, or its approved vacation cancelled, after the deadline.
-- Each row carves `days` out of one earning-year row: they lose that row's deadline and stay
-- requestable in their original earning year until HR decides. HR keeps them, or documents why
-- expiry stands and expires the days still unused (`expired_days`), once.
-- `absence_id` has no foreign key: cancelling deletes the absence, the review must stay.
CREATE TABLE IF NOT EXISTS "vacation_leave_review" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "leave_id" uuid NOT NULL REFERENCES "vacation_earning_year_leave"("id") ON DELETE CASCADE,
 "absence_id" uuid,
 "reason" text NOT NULL,
 "days" numeric NOT NULL,
 "returned_at" timestamp with time zone NOT NULL,
 "returned_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "decision" text,
 "decision_basis" text,
 "expired_days" numeric DEFAULT 0 NOT NULL,
 "decided_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "decided_at" timestamp with time zone,
 "created_at" timestamp with time zone DEFAULT now() NOT NULL,
 CONSTRAINT "vacation_leave_review_reason_check" CHECK (reason IN ('denied_after_deadline','cancelled_after_deadline')),
 CONSTRAINT "vacation_leave_review_days_check" CHECK (days > 0),
 CONSTRAINT "vacation_leave_review_decision_check" CHECK (decision IS NULL OR decision IN ('kept','expired')),
 CONSTRAINT "vacation_leave_review_decided_check" CHECK ((decision IS NULL) = (decided_at IS NULL)),
 CONSTRAINT "vacation_leave_review_expired_check" CHECK (expired_days >= 0 AND expired_days <= days AND (decision = 'expired' OR expired_days = 0)),
 CONSTRAINT "vacation_leave_review_basis_check" CHECK (decision IS DISTINCT FROM 'expired' OR length(btrim(coalesce(decision_basis, ''))) > 0),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_review_employee_idx" ON "vacation_leave_review" (organization_id,employee_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_review_leave_idx" ON "vacation_leave_review" (leave_id);
