-- #2171 (spec #2165, ADR 0016): owed equipment accessories close as lost or return waived, are
-- recovered later, and are corrected with a reason.
-- * `equipment_accessory_exception` is an accessory line's loss or return waiver, kept apart from
--   `equipment_exception` so the item's settlement, exports and reminders never count accessories
--   as the item. It is personal history, deleted with its assignment and accessory line.
-- * `equipment_accessory_receipt.exception_id` links a recovery to the decision it was received
--   against, on the same accessory line.
-- Issue and receipt corrections need no new column: they amend the line's settlement `quantity`
-- and rewrite accessory receipt rows in place, keeping previous counts in `equipment_correction`.
-- Idempotent: tables, columns and constraints are created once. No backfill.
CREATE TABLE IF NOT EXISTS "equipment_accessory_exception" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"assignment_id" uuid NOT NULL,
	"accessory_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"reason" text NOT NULL,
	"actor_id" text REFERENCES "user"("id") ON DELETE SET NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_exception_id_org_accessory_unique') THEN
		ALTER TABLE "equipment_accessory_exception" ADD CONSTRAINT "equipment_accessory_exception_id_org_accessory_unique"
			UNIQUE ("id", "organization_id", "accessory_id");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_exception_accessory_fk') THEN
		ALTER TABLE "equipment_accessory_exception" ADD CONSTRAINT "equipment_accessory_exception_accessory_fk"
			FOREIGN KEY ("accessory_id", "organization_id", "assignment_id")
			REFERENCES "equipment_assignment_accessory"("id", "organization_id", "assignment_id") ON DELETE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_exception_kind_check') THEN
		ALTER TABLE "equipment_accessory_exception" ADD CONSTRAINT "equipment_accessory_exception_kind_check"
			CHECK ("kind" in ('lost', 'waived'));
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_exception_quantity_check') THEN
		ALTER TABLE "equipment_accessory_exception" ADD CONSTRAINT "equipment_accessory_exception_quantity_check"
			CHECK ("quantity" > 0 and "received_quantity" >= 0 and "received_quantity" <= "quantity");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_exception_reason_check') THEN
		ALTER TABLE "equipment_accessory_exception" ADD CONSTRAINT "equipment_accessory_exception_reason_check"
			CHECK (length(btrim("reason")) between 1 and 4000);
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_accessory_exception_assignment_idx" ON "equipment_accessory_exception" ("organization_id", "assignment_id");
--> statement-breakpoint
ALTER TABLE "equipment_accessory_receipt" ADD COLUMN IF NOT EXISTS "exception_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_exception_fk') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_exception_fk"
			FOREIGN KEY ("exception_id", "organization_id", "accessory_id")
			REFERENCES "equipment_accessory_exception"("id", "organization_id", "accessory_id") ON DELETE CASCADE;
	END IF;
END $$;
