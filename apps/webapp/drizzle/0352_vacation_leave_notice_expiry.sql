-- #2084: notice-based expiry of German-protected leave. After the deadline of a leave notice whose
-- opportunity to take leave HR documented, the expiry job debits the covered days still unused from
-- one earning-year row, once per (row, notice). The row's `expired_days` and the receiving
-- allowance's live carryover total drop by `expired_days`; this record keeps which notice debited
-- how many days, for the balance reader and for reversal (#2086). `notice_id` has no foreign key:
-- it names an external (0347) or a Z8 leave notice, both final.
CREATE TABLE IF NOT EXISTS "vacation_leave_notice_expiry" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "leave_id" uuid NOT NULL REFERENCES "vacation_earning_year_leave"("id") ON DELETE CASCADE,
 "notice_source" text NOT NULL,
 "notice_id" uuid NOT NULL,
 "earning_year" integer NOT NULL,
 "portion" text NOT NULL,
 "deadline" timestamp with time zone NOT NULL,
 "timezone" text NOT NULL,
 "covered_days" numeric NOT NULL,
 "expired_days" numeric NOT NULL,
 "expired_at" timestamp with time zone NOT NULL,
 "expired_by" text NOT NULL,
 CONSTRAINT "vacation_leave_notice_expiry_source_check" CHECK (notice_source IN ('external','z8')),
 CONSTRAINT "vacation_leave_notice_expiry_portion_check" CHECK (portion IN ('all','statutory','extra')),
 CONSTRAINT "vacation_leave_notice_expiry_days_check" CHECK (expired_days >= 0 AND expired_days <= covered_days),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_notice_expiry_notice_idx" ON "vacation_leave_notice_expiry" (leave_id,notice_source,notice_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_notice_expiry_employee_idx" ON "vacation_leave_notice_expiry" (organization_id,employee_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_notice_expiry_by_notice_idx" ON "vacation_leave_notice_expiry" (notice_source,notice_id);
--> statement-breakpoint
-- A notice-based expiry is final; corrections add their own records. Only cascades may delete it.
CREATE OR REPLACE FUNCTION "vacation_leave_notice_expiry_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	RAISE EXCEPTION USING
		ERRCODE = '55000',
		MESSAGE = 'A notice-based leave expiry is final';
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "vacation_leave_notice_expiry_guard" ON "vacation_leave_notice_expiry";
--> statement-breakpoint
CREATE TRIGGER "vacation_leave_notice_expiry_guard"
BEFORE UPDATE ON "vacation_leave_notice_expiry"
FOR EACH ROW EXECUTE FUNCTION "vacation_leave_notice_expiry_guard"();
