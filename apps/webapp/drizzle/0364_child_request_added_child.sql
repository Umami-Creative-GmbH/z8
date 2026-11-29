-- Spec #2107 ("a child request keeps the child's id"): an approved request to add a
-- child names the child its approval created. Only the addition arm of the shape
-- check changes: an open, rejected, withdrawn or cancelled addition still names none.
ALTER TABLE "personal_details_change_request" DROP CONSTRAINT IF EXISTS "personalDetailsChangeRequest_shape_check";
--> statement-breakpoint
ALTER TABLE "personal_details_change_request" ADD CONSTRAINT "personalDetailsChangeRequest_shape_check" CHECK (("part" <> 'child' AND "child_action" IS NULL AND "child_id" IS NULL
					AND "valid_from" IS NOT NULL AND "proposed" IS NOT NULL)
				OR ("part" = 'child' AND "valid_from" IS NULL AND (
					("child_action" IS NOT DISTINCT FROM 'add' AND ("child_id" IS NULL OR "status" = 'approved') AND "proposed" IS NOT NULL)
					OR ("child_action" IS NOT DISTINCT FROM 'correct' AND "child_id" IS NOT NULL AND "proposed" IS NOT NULL)
					OR ("child_action" IS NOT DISTINCT FROM 'remove' AND "child_id" IS NOT NULL AND "proposed" IS NULL AND "reason" IS NOT NULL))));
--> statement-breakpoint
-- Additions approved under 0363 kept no child id. Their approval audited the request
-- id and the child it created in one row: take the child from the one approval row of
-- the request's organization and employee, and leave it unknown when there is none or
-- more than one. The lookup starts from the additions still missing a child, so
-- audit_log is read only for their employees, through its (entity_type, entity_id)
-- index, and not at all when none is missing. Only approval rows whose metadata is a
-- JSON object are read as JSON (other rows' metadata need not be valid JSON).
WITH "candidate" AS MATERIALIZED (
	SELECT DISTINCT "organization_id", "employee_id"
	FROM "personal_details_change_request"
	WHERE "part" = 'child'
		AND "child_action" = 'add'
		AND "status" = 'approved'
		AND "child_id" IS NULL
), "approval" AS MATERIALIZED (
	SELECT "audit"."organization_id", "audit"."employee_id", "audit"."metadata"
	FROM "candidate"
	JOIN "audit_log" AS "audit"
		ON "audit"."entity_type" = 'employee'
		AND "audit"."entity_id" = "candidate"."employee_id"::text
		AND "audit"."organization_id" = "candidate"."organization_id"
		AND "audit"."employee_id" = "candidate"."employee_id"
	WHERE "audit"."action" = 'personal_details.request_approved'
		-- Neither check casts, so a row jsonb can't hold (e.g. a number out of numeric
		-- range, which IS JSON accepts) is skipped instead of aborting the migration.
		AND "audit"."metadata" IS JSON OBJECT
		AND pg_input_is_valid("audit"."metadata", 'jsonb')
), "added_child" AS (
	SELECT "organization_id", "employee_id",
		"metadata"::jsonb ->> 'requestId' AS "request_id",
		min("metadata"::jsonb ->> 'childId') AS "child_id"
	FROM "approval"
	GROUP BY 1, 2, 3
	HAVING count(*) = 1
)
UPDATE "personal_details_change_request" AS "request"
SET "child_id" = "added_child"."child_id"::uuid
FROM "added_child"
WHERE "request"."part" = 'child'
	AND "request"."child_action" = 'add'
	AND "request"."status" = 'approved'
	AND "request"."child_id" IS NULL
	AND "added_child"."organization_id" = "request"."organization_id"
	AND "added_child"."employee_id" = "request"."employee_id"
	AND "added_child"."request_id" = "request"."id"::text
	AND "added_child"."child_id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
