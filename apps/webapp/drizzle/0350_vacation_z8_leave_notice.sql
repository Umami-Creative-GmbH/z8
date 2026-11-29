-- #2083: a Z8 leave notice. Z8 prepares an employee-specific notice for one leave year (outstanding
-- days, deadline, request to take the days, warning of lapse), HR confirms the deadline and records
-- its basis, reviews the exact text and chooses when to send it. Z8 keeps the exact notice and the
-- confirmed delivery time. Only `delivered` (the email transport accepted the message) establishes
-- notice; `queued`, `failed` and `unknown` never do. Employee acknowledgement is optional.
CREATE TABLE IF NOT EXISTS "vacation_z8_leave_notice" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
 "employee_id" uuid NOT NULL,
 "leave_year" integer NOT NULL,
 "days" numeric NOT NULL CHECK (days > 0),
 "deadline" timestamp with time zone NOT NULL,
 "timezone" text NOT NULL,
 "proposed_deadline" date NOT NULL,
 "deadline_basis" text NOT NULL CHECK (length(btrim(deadline_basis)) > 0),
 "recipient_email" text NOT NULL,
 "locale" text NOT NULL,
 "subject" text NOT NULL,
 "body_text" text NOT NULL,
 "body_html" text NOT NULL,
 "prepared_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "prepared_at" timestamp with time zone NOT NULL,
 "delivery_state" text DEFAULT 'prepared' NOT NULL CHECK (delivery_state IN ('prepared','discarded','queued','delivered','failed','unknown')),
 "delivery_failure" text,
 "sent_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "queued_at" timestamp with time zone,
 "delivered_at" timestamp with time zone,
 "message_id" text,
 "discarded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "discarded_at" timestamp with time zone,
 "acknowledged_at" timestamp with time zone,
 CONSTRAINT "vacation_z8_leave_notice_delivered_check" CHECK ((delivery_state = 'delivered') = (delivered_at IS NOT NULL)),
 CONSTRAINT "vacation_z8_leave_notice_queued_check" CHECK (delivery_state IN ('prepared','discarded') OR queued_at IS NOT NULL),
 CONSTRAINT "vacation_z8_leave_notice_discarded_check" CHECK ((delivery_state = 'discarded') = (discarded_at IS NOT NULL)),
 CONSTRAINT "vacation_z8_leave_notice_acknowledged_check" CHECK (acknowledged_at IS NULL OR delivery_state = 'delivered'),
 FOREIGN KEY (employee_id,organization_id) REFERENCES employee(id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_z8_leave_notice_org_id_idx" ON "vacation_z8_leave_notice" (id,organization_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacation_z8_leave_notice_employee_idx" ON "vacation_z8_leave_notice" (organization_id,employee_id,leave_year);
--> statement-breakpoint
-- The notice's content is final once prepared. Delivery moves forward only:
-- prepared -> discarded | queued; queued -> delivered | failed | unknown; a delivered notice may
-- record the employee's acknowledgement once. Deleting a user only clears its author columns.
CREATE OR REPLACE FUNCTION "vacation_z8_leave_notice_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	mutable text[] := ARRAY['prepared_by','sent_by','discarded_by','delivery_state','delivery_failure','queued_at','delivered_at','message_id','discarded_at','acknowledged_at'];
	author text;
BEGIN
	IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
		RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'A Z8 leave notice is final';
	END IF;
	FOREACH author IN ARRAY ARRAY['prepared_by','sent_by','discarded_by'] LOOP
		IF to_jsonb(NEW) ->> author IS NOT NULL AND to_jsonb(NEW) ->> author IS DISTINCT FROM to_jsonb(OLD) ->> author
			AND NOT (author = 'sent_by' AND OLD.delivery_state = 'prepared' AND NEW.delivery_state = 'queued' AND OLD.sent_by IS NULL)
			AND NOT (author = 'discarded_by' AND OLD.delivery_state = 'prepared' AND NEW.delivery_state = 'discarded' AND OLD.discarded_by IS NULL)
		THEN
			RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'A Z8 leave notice is final';
		END IF;
	END LOOP;
	IF NEW.delivery_state IS DISTINCT FROM OLD.delivery_state THEN
		IF NOT (
			(OLD.delivery_state = 'prepared' AND NEW.delivery_state IN ('discarded','queued'))
			OR (OLD.delivery_state = 'queued' AND NEW.delivery_state IN ('delivered','failed','unknown'))
		) THEN
			RAISE EXCEPTION USING ERRCODE = '55000',
				MESSAGE = format('A Z8 leave notice cannot move from %s to %s', OLD.delivery_state, NEW.delivery_state);
		END IF;
	ELSIF (OLD.queued_at, OLD.delivered_at, OLD.message_id, OLD.discarded_at, OLD.delivery_failure)
		IS DISTINCT FROM (NEW.queued_at, NEW.delivered_at, NEW.message_id, NEW.discarded_at, NEW.delivery_failure)
	THEN
		RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'A Z8 leave notice delivery is final';
	END IF;
	IF OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at THEN
		RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'A leave notice acknowledgement is final';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "vacation_z8_leave_notice_guard" ON "vacation_z8_leave_notice";
--> statement-breakpoint
CREATE TRIGGER "vacation_z8_leave_notice_guard"
BEFORE UPDATE ON "vacation_z8_leave_notice"
FOR EACH ROW EXECUTE FUNCTION "vacation_z8_leave_notice_guard"();
--> statement-breakpoint
-- The opportunity to take leave is assessed the same way for a delivered Z8 notice as for an
-- external notice: exactly one of the two notices per assessment, one assessment per notice.
ALTER TABLE "vacation_leave_opportunity_assessment" ALTER COLUMN "external_notice_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "vacation_leave_opportunity_assessment" ADD COLUMN IF NOT EXISTS "z8_notice_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vacation_leave_opportunity_assessment"
		ADD CONSTRAINT "vacation_leave_opportunity_assessment_z8_notice_fk"
		FOREIGN KEY (z8_notice_id,organization_id) REFERENCES vacation_z8_leave_notice(id,organization_id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "vacation_leave_opportunity_assessment"
		ADD CONSTRAINT "vacation_leave_opportunity_assessment_one_notice_check"
		CHECK (num_nonnulls(external_notice_id, z8_notice_id) = 1);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vacation_leave_opportunity_assessment_z8_notice_idx" ON "vacation_leave_opportunity_assessment" (z8_notice_id);
