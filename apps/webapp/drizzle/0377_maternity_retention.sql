-- #2122 (spec #2058): maternity acknowledgements are erased when their retention expires, like the
-- protection records they belong to. Statutory acknowledgements stay immutable (0333) but for one path:
-- the retention erasure names the employee whose data it erases in a setting local to its transaction,
-- and may then delete her maternity acknowledgements alone, none recorded within the two years.
-- The slack of two days is for the organization's calendar and the clocks; the application decides the
-- exact deadline (`lib/statutory/maternity/retention.ts`). Willingness events need no such path: they go
-- with their protection record (0373). Idempotent: `db:push` re-applies it after 0333.
CREATE OR REPLACE FUNCTION "z8_guard_statutory_acknowledgement"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."input_fingerprint" IS NOT NULL AND pg_trigger_depth() <= 1 AND NOT (
			OLD."review_kind" IN ('maternity_evening_exception', 'maternity_sunday_holiday_exception')
			AND COALESCE(current_setting('z8.maternity_retention_erasure', true), '')
				= OLD."organization_id" || ':' || OLD."employee_id"::text
			AND OLD."acknowledged_at" < now() - interval '2 years' + interval '2 days'
		) THEN
			RAISE EXCEPTION 'Statutory acknowledgements are immutable'
				USING ERRCODE = 'insufficient_privilege';
		END IF;
		RETURN OLD;
	END IF;
	IF OLD."input_fingerprint" IS NOT NULL OR NEW."input_fingerprint" IS NOT NULL THEN
		RAISE EXCEPTION 'Statutory acknowledgements are immutable'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	RETURN NEW;
END;
$$;
