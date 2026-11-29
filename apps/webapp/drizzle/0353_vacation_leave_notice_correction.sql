-- #2086: HR corrects a delivered leave notice (external or Z8) that stated the wrong deadline. The
-- original notice stays as it was; the correction records the error, its basis and the deadline HR
-- confirmed instead. A corrected notice suspends every expiry under it. A corrected notice given
-- afterwards names the correction it gives, and needs its own opportunity assessment before its
-- days can lapse. If the incorrect notice already expired days, the correction restores exactly
-- those days, once per notice-based expiry. All records are final.
CREATE TABLE IF NOT EXISTS "vacation_leave_notice_correction" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "external_notice_id" uuid,
 "z8_notice_id" uuid,
 "leave_year" integer NOT NULL,
 "original_deadline" timestamp with time zone NOT NULL,
 "corrected_deadline" timestamp with time zone NOT NULL,
 "timezone" text NOT NULL,
 "basis" text NOT NULL,
 "confirmed_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "confirmed_at" timestamp with time zone NOT NULL,
 CONSTRAINT "vacation_leave_notice_correction_one_notice_check" CHECK (num_nonnulls(external_notice_id, z8_notice_id) = 1),
 CONSTRAINT "vacation_leave_notice_correction_basis_check" CHECK (length(btrim(basis)) > 0),
 CONSTRAINT "vacation_leave_notice_correction_deadline_check" CHECK (corrected_deadline <> original_deadline),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE,
 CONSTRAINT "vacation_leave_notice_correction_external_fk" FOREIGN KEY (external_notice_id,organization_id) REFERENCES vacation_external_leave_notice(id,organization_id) ON DELETE CASCADE,
 CONSTRAINT "vacation_leave_notice_correction_z8_fk" FOREIGN KEY (z8_notice_id,organization_id) REFERENCES vacation_z8_leave_notice(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_notice_correction_org_id_idx" ON "vacation_leave_notice_correction" (id,organization_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_notice_correction_external_idx" ON "vacation_leave_notice_correction" (external_notice_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_notice_correction_z8_idx" ON "vacation_leave_notice_correction" (z8_notice_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_notice_correction_employee_idx" ON "vacation_leave_notice_correction" (organization_id,employee_id);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "vacation_leave_notice_correction_guard" ON "vacation_leave_notice_correction";
--> statement-breakpoint
CREATE TRIGGER "vacation_leave_notice_correction_guard"
BEFORE UPDATE ON "vacation_leave_notice_correction"
FOR EACH ROW EXECUTE FUNCTION "vacation_leave_notice_record_guard"('confirmed_by');
--> statement-breakpoint
-- The corrected notice names the correction it gives. Set only when the notice is recorded or
-- prepared; the notices' own guards keep it final.
ALTER TABLE "vacation_external_leave_notice" ADD COLUMN IF NOT EXISTS "correction_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vacation_external_leave_notice"
		ADD CONSTRAINT "vacation_external_leave_notice_correction_fk"
		FOREIGN KEY (correction_id,organization_id) REFERENCES vacation_leave_notice_correction(id,organization_id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "vacation_z8_leave_notice" ADD COLUMN IF NOT EXISTS "correction_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vacation_z8_leave_notice"
		ADD CONSTRAINT "vacation_z8_leave_notice_correction_fk"
		FOREIGN KEY (correction_id,organization_id) REFERENCES vacation_leave_notice_correction(id,organization_id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_external_leave_notice_correction_idx" ON "vacation_external_leave_notice" (correction_id) WHERE correction_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_z8_leave_notice_correction_idx" ON "vacation_z8_leave_notice" (correction_id) WHERE correction_id IS NOT NULL;
--> statement-breakpoint
-- The reversal of one notice-based expiry (0352) under a confirmed correction: the expired days
-- return to their original earning year, on the earning-year row itself while its receiving year
-- is still current (`restored_in_place`), otherwise as restored leave of that earning year in the
-- year of the correction. One per expiry, so the same days are never restored twice.
CREATE TABLE IF NOT EXISTS "vacation_leave_notice_expiry_reversal" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "correction_id" uuid NOT NULL,
 "expiry_id" uuid NOT NULL REFERENCES "vacation_leave_notice_expiry"("id") ON DELETE CASCADE,
 "leave_id" uuid NOT NULL REFERENCES "vacation_earning_year_leave"("id") ON DELETE CASCADE,
 "earning_year" integer NOT NULL,
 "earning_policy_id" uuid REFERENCES "vacation_allowance"("id") ON DELETE SET NULL,
 "portion" text NOT NULL,
 "restored_days" numeric NOT NULL,
 "restored_into_year" integer NOT NULL,
 "restored_in_place" boolean NOT NULL,
 "reversed_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "reversed_at" timestamp with time zone NOT NULL,
 CONSTRAINT "vacation_leave_notice_expiry_reversal_days_check" CHECK (restored_days > 0),
 CONSTRAINT "vacation_leave_notice_expiry_reversal_portion_check" CHECK (portion IN ('all','statutory','extra')),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE,
 FOREIGN KEY (correction_id,organization_id) REFERENCES vacation_leave_notice_correction(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_notice_expiry_reversal_expiry_idx" ON "vacation_leave_notice_expiry_reversal" (expiry_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_leave_notice_expiry_reversal_employee_idx" ON "vacation_leave_notice_expiry_reversal" (organization_id,employee_id,restored_into_year);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "vacation_leave_notice_expiry_reversal_guard" ON "vacation_leave_notice_expiry_reversal";
--> statement-breakpoint
CREATE TRIGGER "vacation_leave_notice_expiry_reversal_guard"
BEFORE UPDATE ON "vacation_leave_notice_expiry_reversal"
FOR EACH ROW EXECUTE FUNCTION "vacation_leave_notice_record_guard"('reversed_by');
