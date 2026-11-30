-- #2122 (spec #2058): maternity acknowledgements are erased when their retention expires, like the
-- protection records they belong to. Statutory acknowledgements stay immutable (0333) but for one path:
-- the retention erasure names the employee whose data it erases in a setting local to its transaction,
-- and may then delete her maternity acknowledgements alone, while nothing of her maternity protection
-- data ended or changed within the two years: the records that retention counts, still there as the
-- acknowledgements go first. The slack of two days is for the organization's calendar and the clocks; the
-- application decides the exact deadline under its lock (`lib/statutory/maternity/retention.ts`).
-- Asked for each deleted row, by the indexes on the employee's rows. Willingness events need no such path:
-- they go with their protection record (0376). Idempotent: `db:push` re-applies it after 0333.
CREATE OR REPLACE FUNCTION "z8_guard_statutory_acknowledgement"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	cutoff timestamp with time zone := now() - interval '2 years' + interval '2 days';
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."input_fingerprint" IS NOT NULL AND pg_trigger_depth() <= 1 THEN
			IF OLD."review_kind" NOT IN ('maternity_evening_exception', 'maternity_sunday_holiday_exception')
				OR COALESCE(current_setting('z8.maternity_retention_erasure', true), '')
					<> OLD."organization_id" || ':' || OLD."employee_id"::text
			THEN
				RAISE EXCEPTION 'Statutory acknowledgements are immutable'
					USING ERRCODE = 'insufficient_privilege';
			END IF;
			IF OLD."acknowledged_at" >= cutoff
				OR EXISTS (
					SELECT 1 FROM "employee_maternity_protection" protection
					WHERE protection."organization_id" = OLD."organization_id"
						AND protection."employee_id" = OLD."employee_id"
						AND (
							protection."created_at" >= cutoff
							OR protection."voided_at" >= cutoff
							-- A voided record counts by its void alone.
							OR (
								protection."voided_at" IS NULL
								AND protection."ends_on" >= (cutoff AT TIME ZONE 'UTC')::date
							)
						)
				)
				OR EXISTS (
					SELECT 1 FROM "employee_maternity_willingness_event" event
					JOIN "employee_maternity_protection" protection
						ON protection."id" = event."protection_record_id"
					WHERE event."organization_id" = OLD."organization_id"
						AND protection."organization_id" = OLD."organization_id"
						AND protection."employee_id" = OLD."employee_id"
						AND event."recorded_at" >= cutoff
				)
				OR EXISTS (
					SELECT 1 FROM "employee_maternity_evening_ending" ending
					WHERE ending."organization_id" = OLD."organization_id"
						AND ending."employee_id" = OLD."employee_id"
						AND (ending."created_at" >= cutoff OR ending."voided_at" >= cutoff)
				)
				OR EXISTS (
					SELECT 1 FROM "employee_maternity_authorization" granted
					WHERE granted."organization_id" = OLD."organization_id"
						AND granted."employee_id" = OLD."employee_id"
						AND (granted."created_at" >= cutoff OR granted."voided_at" >= cutoff)
				)
				OR EXISTS (
					SELECT 1 FROM "contract_review_acknowledgement" peer
					WHERE peer."organization_id" = OLD."organization_id"
						AND peer."employee_id" = OLD."employee_id"
						AND peer."review_kind" IN ('maternity_evening_exception', 'maternity_sunday_holiday_exception')
						AND peer."acknowledged_at" >= cutoff
				)
			THEN
				RAISE EXCEPTION 'Statutory acknowledgements are immutable'
					USING ERRCODE = 'insufficient_privilege';
			END IF;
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
