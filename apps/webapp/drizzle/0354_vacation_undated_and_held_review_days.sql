-- Spec #2057 review fixes.
--
-- 1. Days of an earning-year row that never take the row's configured deadline: restored leave
--    (#2086, #2087) and days under HR review (#2081) that a later year-end carried into the row
--    together with dated days of the same earning year and portion. The expiry job never debits
--    them, and a year-end cap or disallowed carryover never forfeits them.
ALTER TABLE "vacation_earning_year_leave" ADD COLUMN IF NOT EXISTS "undated_days" numeric DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "vacation_earning_year_leave" DROP CONSTRAINT IF EXISTS "vacation_earning_year_leave_undated_check";
--> statement-breakpoint
ALTER TABLE "vacation_earning_year_leave" ADD CONSTRAINT "vacation_earning_year_leave_undated_check" CHECK (undated_days >= 0 AND undated_days <= days);
--> statement-breakpoint
-- 2. Days a timely request held past their deadline and released only after the year-end had
--    closed the row's receiving year are held for review in the open year instead, where they are
--    requestable (`held_in_year`; null = the row's receiving year).
ALTER TABLE "vacation_leave_review" ADD COLUMN IF NOT EXISTS "held_in_year" integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_review_held_idx" ON "vacation_leave_review" (organization_id,employee_id,held_in_year) WHERE held_in_year IS NOT NULL;
--> statement-breakpoint
-- 3. Transfers committed by the earning-year planner (#2080) carry unclassified and German-protected
--    leave in full, so they never lost leave before its policy was classified. Earlier transfers
--    (false) are the only ones the historical leave loss review (#2087) examines.
ALTER TABLE "vacation_carryover_transfer" ADD COLUMN IF NOT EXISTS "earning_year_plan" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- 4. When the employee submitted the vacation request (#2081): only a request submitted by a leave
--    deadline protects its days on or before it. Absences recorded without a request (a manager's
--    record, an import) have none, so only their dates decide which leave they use.
ALTER TABLE "absence_entry" ADD COLUMN IF NOT EXISTS "request_submitted_at" timestamp with time zone;
