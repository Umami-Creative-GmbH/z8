-- #2168 (spec #2165): the equipment handout, one physical exchange in which one employee
-- receives equipment on one date. Every issue command now creates one and each assignment
-- references the handout that issued it. Like its assignments a handout is personal history:
-- retention deletes it with its last assignment (`lib/organization/equipment/retention.ts`).
-- Idempotent: the table, column and constraints are created once, and the backfill only gives
-- assignments without a handout one, so a replay never duplicates handouts.
CREATE TABLE IF NOT EXISTS "equipment_handout" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"employee_id" uuid,
	"employment_period_id" uuid,
	"handout_date" date,
	"issued_by" text REFERENCES "user"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_handout_id_org_unique') THEN
		ALTER TABLE "equipment_handout" ADD CONSTRAINT "equipment_handout_id_org_unique" UNIQUE ("id", "organization_id");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_handout_employee_org_fk') THEN
		ALTER TABLE "equipment_handout" ADD CONSTRAINT "equipment_handout_employee_org_fk"
			FOREIGN KEY ("employee_id", "organization_id") REFERENCES "employee"("id", "organization_id") ON DELETE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_handout_period_org_employee_fk') THEN
		ALTER TABLE "equipment_handout" ADD CONSTRAINT "equipment_handout_period_org_employee_fk"
			FOREIGN KEY ("employment_period_id", "organization_id", "employee_id")
			REFERENCES "employee_employment_period"("id", "organization_id", "employee_id") ON DELETE CASCADE;
	END IF;
END $$;
--> statement-breakpoint
-- How many lines the handout issued, so its PDF can say when retention removed some of them.
ALTER TABLE "equipment_handout" ADD COLUMN IF NOT EXISTS "line_count" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_handout_line_count_positive') THEN
		ALTER TABLE "equipment_handout" ADD CONSTRAINT "equipment_handout_line_count_positive" CHECK ("line_count" > 0);
	END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "equipment_assignment" ADD COLUMN IF NOT EXISTS "handout_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_handout_org_fk') THEN
		ALTER TABLE "equipment_assignment" ADD CONSTRAINT "equipment_assignment_handout_org_fk"
			FOREIGN KEY ("handout_id", "organization_id") REFERENCES "equipment_handout"("id", "organization_id");
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_assignment_handout_idx" ON "equipment_assignment" ("organization_id", "handout_id");
--> statement-breakpoint
-- One handout per retained assignment, from its original issue: the issue handover's original
-- date (not a later correction), its issuing actor and recording instant, and the assignment's
-- employee and employment period.
WITH "pending" AS MATERIALIZED (
	SELECT
		a."id" AS "assignment_id",
		gen_random_uuid() AS "handout_id",
		a."organization_id",
		a."employee_id",
		a."employment_period_id",
		h."actual_date",
		h."actor_id",
		coalesce(h."recorded_at", now()) AS "recorded_at"
	FROM "equipment_assignment" a
	LEFT JOIN "equipment_handover" h
		ON h."organization_id" = a."organization_id" AND h."assignment_id" = a."id" AND h."kind" = 'issue'
	WHERE a."handout_id" IS NULL
), "created" AS (
	INSERT INTO "equipment_handout" ("id", "organization_id", "employee_id", "employment_period_id", "handout_date", "issued_by", "created_at")
	SELECT "handout_id", "organization_id", "employee_id", "employment_period_id", "actual_date", "actor_id", "recorded_at"
	FROM "pending"
	RETURNING "id"
)
UPDATE "equipment_assignment" a
SET "handout_id" = p."handout_id"
FROM "pending" p
WHERE a."id" = p."assignment_id" AND EXISTS (SELECT 1 FROM "created" c WHERE c."id" = p."handout_id");
