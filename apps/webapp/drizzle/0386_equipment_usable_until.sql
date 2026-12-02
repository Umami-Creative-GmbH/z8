-- #2182 (spec #2179, ADR 0017): optional usable-until date on individually
-- identified equipment items and optional default equipment lifespan on
-- individually tracked equipment types. Expiry is evaluated live against the
-- organization's local calendar date rather than mutating stored readiness status.
ALTER TABLE "equipment_type" ADD COLUMN IF NOT EXISTS "default_lifespan_value" integer;--> statement-breakpoint
ALTER TABLE "equipment_type" ADD COLUMN IF NOT EXISTS "default_lifespan_unit" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "equipment_type" ADD CONSTRAINT "equipment_type_default_lifespan_check"
		CHECK (
			("default_lifespan_value" IS NULL AND "default_lifespan_unit" IS NULL)
			OR (
				"tracking_mode" = 'individual'
				AND "default_lifespan_value" IS NOT NULL
				AND "default_lifespan_unit" IS NOT NULL
				AND "default_lifespan_value" > 0
				AND (
					("default_lifespan_unit" = 'days' AND "default_lifespan_value" <= 36500)
					OR ("default_lifespan_unit" = 'months' AND "default_lifespan_value" <= 1200)
				)
			)
		);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "equipment_item" ADD COLUMN IF NOT EXISTS "usable_until_date" date;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_item_usable_until_idx"
	ON "equipment_item" ("organization_id", "usable_until_date")
	WHERE "usable_until_date" IS NOT NULL;
