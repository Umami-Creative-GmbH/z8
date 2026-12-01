-- #2180 (spec #2179): equipment identifier sequences and per-type custom prefixes.
-- Individually tracked equipment types may configure an optional custom prefix
-- (1-20 uppercase ASCII letters, digits, or internal hyphens); types without one
-- fall back to `EQ`. Counters live in a dedicated organization-scoped table keyed
-- by normalized prefix so generating identifiers never touches `equipment_policy.revision`.
ALTER TABLE "equipment_type" ADD COLUMN IF NOT EXISTS "identifier_prefix" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "equipment_type" ADD CONSTRAINT "equipment_type_identifier_prefix_check"
		CHECK (
			"identifier_prefix" IS NULL OR (
				"tracking_mode" = 'individual'
				AND "identifier_prefix" COLLATE "C" ~ '^[A-Z0-9]([A-Z0-9-]{0,18}[A-Z0-9])?$'
			)
		);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "equipment_identifier_sequence" (
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"prefix" text NOT NULL,
	"last_value" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipment_identifier_sequence_organization_id_prefix_pk" PRIMARY KEY("organization_id","prefix"),
	CONSTRAINT "equipment_identifier_sequence_prefix_check" CHECK ("prefix" COLLATE "C" ~ '^[A-Z0-9]([A-Z0-9-]{0,18}[A-Z0-9])?$'),
	CONSTRAINT "equipment_identifier_sequence_last_value_nonnegative" CHECK ("last_value" >= 0)
);
