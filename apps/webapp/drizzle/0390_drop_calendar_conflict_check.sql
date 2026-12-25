-- #2460: the calendar conflict check was never connected to the absence request, so it goes together
-- with the setting that made it mandatory and the switch on each connection. Nothing reads either.
ALTER TABLE "calendar_connection" DROP COLUMN IF EXISTS "conflict_detection_enabled";
--> statement-breakpoint
ALTER TABLE "organization_calendar_settings" DROP COLUMN IF EXISTS "conflict_detection_required";
