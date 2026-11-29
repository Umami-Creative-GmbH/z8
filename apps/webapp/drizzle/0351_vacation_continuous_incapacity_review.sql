-- #2085: HR reviews whether an employee was continuously unable to work throughout a leave year and
-- through the deadline 15 months after it ended (German 15-month rule). Only a `continuous` finding,
-- recorded after that deadline with both confirmations, lets the year's German-protected unused
-- days lapse at the deadline; a partly worked year or a gap in the evidence keeps them outstanding
-- for individual review. Findings are final; a confirmation is unique per employee and leave year.
CREATE TABLE IF NOT EXISTS "vacation_continuous_incapacity_review" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "leave_year" integer NOT NULL,
 "finding" text NOT NULL,
 "incapable_throughout_leave_year" boolean NOT NULL,
 "incapable_through_deadline" boolean NOT NULL,
 "basis" text NOT NULL,
 "deadline" timestamp with time zone NOT NULL,
 "timezone" text NOT NULL,
 "reviewed_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
 CONSTRAINT "vacation_continuous_incapacity_review_finding_check" CHECK (finding IN ('continuous','partly_worked','evidence_gap')),
 CONSTRAINT "vacation_continuous_incapacity_review_confirmed_check" CHECK (finding <> 'continuous' OR (incapable_throughout_leave_year AND incapable_through_deadline AND reviewed_at > deadline)),
 CONSTRAINT "vacation_continuous_incapacity_review_basis_check" CHECK (length(btrim(basis)) > 0),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_continuous_incapacity_review_employee_idx" ON "vacation_continuous_incapacity_review" (organization_id,employee_id,leave_year);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_continuous_incapacity_review_confirmed_idx" ON "vacation_continuous_incapacity_review" (employee_id,leave_year) WHERE finding = 'continuous';
--> statement-breakpoint
-- Final like the leave notice records (0347): only the foreign key clearing a deleted user may touch a row.
DROP TRIGGER IF EXISTS "vacation_continuous_incapacity_review_guard" ON "vacation_continuous_incapacity_review";
--> statement-breakpoint
CREATE TRIGGER "vacation_continuous_incapacity_review_guard"
BEFORE UPDATE ON "vacation_continuous_incapacity_review"
FOR EACH ROW EXECUTE FUNCTION "vacation_leave_notice_record_guard"('reviewed_by');
