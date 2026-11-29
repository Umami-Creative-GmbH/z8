-- #2132 (spec #2061): the employer-defined on-call frame of § 12 Abs. 3 Satz 1 TzBfG ("Zeitrahmen",
-- reference days and reference hours) on versioned on-call terms and as a contract template default.
--
-- A frame is a jsonb array of weekly slots {"weekday", "startMinute", "endMinute"}: an ISO weekday
-- (1 = Monday … 7 = Sunday) and a half-open organization-local wall-clock interval
-- [startMinute, endMinute) with 0 <= startMinute < endMinute <= 1440 (1440 = 24:00). Slots on the
-- same weekday must not overlap; touching slots are allowed, so an overnight frame is two slots
-- split at midnight. The empty array means "not recorded": every existing row migrates to it and
-- Z8 never infers a frame. A recorded frame is only allowed with schedule_source = 'on_call' (a NULL
-- schedule_source is not on-call, so the check uses IS NOT DISTINCT FROM, never a NULL result). A
-- frame holds at most 70 slots (MAX_ON_CALL_FRAME_SLOTS).
-- `lib/statutory/on-call/frame.ts` applies the same rules before writing.
CREATE OR REPLACE FUNCTION "z8_on_call_frame_is_valid"("frame" jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
	slot jsonb;
	weekday numeric;
	start_minute numeric;
	end_minute numeric;
BEGIN
	IF frame IS NULL OR jsonb_typeof(frame) <> 'array' THEN
		RETURN false;
	END IF;
	IF jsonb_array_length(frame) > 70 THEN
		RETURN false;
	END IF;
	FOR slot IN SELECT value FROM jsonb_array_elements(frame) LOOP
		IF jsonb_typeof(slot) <> 'object' THEN
			RETURN false;
		END IF;
		IF (SELECT count(*) FROM jsonb_object_keys(slot)) <> 3 THEN
			RETURN false;
		END IF;
		IF jsonb_typeof(slot -> 'weekday') IS DISTINCT FROM 'number'
			OR jsonb_typeof(slot -> 'startMinute') IS DISTINCT FROM 'number'
			OR jsonb_typeof(slot -> 'endMinute') IS DISTINCT FROM 'number' THEN
			RETURN false;
		END IF;
		weekday := (slot ->> 'weekday')::numeric;
		start_minute := (slot ->> 'startMinute')::numeric;
		end_minute := (slot ->> 'endMinute')::numeric;
		IF weekday <> trunc(weekday) OR start_minute <> trunc(start_minute)
			OR end_minute <> trunc(end_minute)
			OR weekday < 1 OR weekday > 7
			OR start_minute < 0 OR start_minute >= end_minute OR end_minute > 1440 THEN
			RETURN false;
		END IF;
	END LOOP;
	-- Every slot is well-formed here, so the casts below cannot fail.
	RETURN NOT EXISTS (
		SELECT 1
		FROM jsonb_array_elements(frame) WITH ORDINALITY AS a(slot, position)
		JOIN jsonb_array_elements(frame) WITH ORDINALITY AS b(slot, position)
			ON a.position < b.position
			AND (a.slot ->> 'weekday')::numeric = (b.slot ->> 'weekday')::numeric
		WHERE (a.slot ->> 'startMinute')::numeric < (b.slot ->> 'endMinute')::numeric
			AND (b.slot ->> 'startMinute')::numeric < (a.slot ->> 'endMinute')::numeric
	);
END;
$$;
--> statement-breakpoint
ALTER TABLE "employee_employment_history"
	ADD COLUMN IF NOT EXISTS "on_call_frame" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "contract_template_version"
	ADD COLUMN IF NOT EXISTS "default_on_call_frame" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "employee_employment_history"
	DROP CONSTRAINT IF EXISTS "employee_employment_history_on_call_frame_check";
--> statement-breakpoint
ALTER TABLE "employee_employment_history"
	ADD CONSTRAINT "employee_employment_history_on_call_frame_check"
	CHECK ("on_call_frame" IS NOT NULL AND z8_on_call_frame_is_valid("on_call_frame") AND ("schedule_source" IS NOT DISTINCT FROM 'on_call' OR "on_call_frame" = '[]'::jsonb));
--> statement-breakpoint
ALTER TABLE "contract_template_version"
	DROP CONSTRAINT IF EXISTS "contract_template_version_on_call_frame_check";
--> statement-breakpoint
ALTER TABLE "contract_template_version"
	ADD CONSTRAINT "contract_template_version_on_call_frame_check"
	CHECK ("default_on_call_frame" IS NOT NULL AND z8_on_call_frame_is_valid("default_on_call_frame") AND ("schedule_source" IS NOT DISTINCT FROM 'on_call' OR "default_on_call_frame" = '[]'::jsonb));
