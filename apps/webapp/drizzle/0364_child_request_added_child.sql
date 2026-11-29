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
