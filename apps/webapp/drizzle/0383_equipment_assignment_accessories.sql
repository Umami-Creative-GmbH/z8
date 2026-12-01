-- #2170 (spec #2165, ADR 0016): equipment accessories handed out with an individually identified
-- item. Each accessory line is fixed on its assignment at issue and settles with the same arithmetic
-- as the assignment quantity (`lib/organization/equipment/settlement.ts`); the return terms stay on
-- the assignment. Accessory receipts come back with the item (linked to its receipt handover) or
-- later on their own. Both are personal history and are deleted with their assignment.
-- Idempotent: tables and constraints are created once. No backfill: earlier assignments had no
-- accessories.
CREATE TABLE IF NOT EXISTS "equipment_assignment_accessory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"assignment_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"issued_quantity" integer NOT NULL,
	"quantity" integer NOT NULL,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"lost_quantity" integer DEFAULT 0 NOT NULL,
	"waived_quantity" integer DEFAULT 0 NOT NULL,
	"exception_received_quantity" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_id_org_assignment_unique') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_id_org_assignment_unique"
			UNIQUE ("id", "organization_id", "assignment_id");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_position_unique') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_position_unique"
			UNIQUE ("organization_id", "assignment_id", "position");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_assignment_org_fk') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_assignment_org_fk"
			FOREIGN KEY ("assignment_id", "organization_id") REFERENCES "equipment_assignment"("id", "organization_id") ON DELETE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_name_check') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_name_check"
			CHECK (length(btrim("name")) between 1 and 100);
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_quantity_check') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_quantity_check"
			CHECK ("issued_quantity" > 0 and "quantity" >= 0 and "received_quantity" >= 0 and "received_quantity" <= "quantity");
	END IF;
	-- Mirrors settlementViolation in lib/organization/equipment/settlement.ts; the return terms live on the assignment.
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_assignment_accessory_settlement_check') THEN
		ALTER TABLE "equipment_assignment_accessory" ADD CONSTRAINT "equipment_assignment_accessory_settlement_check"
			CHECK ("lost_quantity" >= 0 and "waived_quantity" >= 0 and "exception_received_quantity" >= 0
				and "exception_received_quantity" <= "received_quantity"
				and "exception_received_quantity"::bigint <= "lost_quantity"::bigint + "waived_quantity"
				and "received_quantity"::bigint + "lost_quantity" + "waived_quantity" - "exception_received_quantity" <= "quantity");
	END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "equipment_accessory_receipt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"assignment_id" uuid NOT NULL,
	"accessory_id" uuid NOT NULL,
	"handover_id" uuid,
	"quantity" integer NOT NULL,
	"actual_date" date NOT NULL,
	"condition" text NOT NULL,
	"notes" text,
	"actor_id" text REFERENCES "user"("id") ON DELETE SET NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_id_org_assignment_unique') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_id_org_assignment_unique"
			UNIQUE ("id", "organization_id", "assignment_id");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_accessory_fk') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_accessory_fk"
			FOREIGN KEY ("accessory_id", "organization_id", "assignment_id")
			REFERENCES "equipment_assignment_accessory"("id", "organization_id", "assignment_id") ON DELETE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_handover_fk') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_handover_fk"
			FOREIGN KEY ("handover_id", "organization_id", "assignment_id")
			REFERENCES "equipment_handover"("id", "organization_id", "assignment_id") ON DELETE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_quantity_positive') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_quantity_positive" CHECK ("quantity" > 0);
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_condition_check') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_condition_check"
			CHECK ("condition" in ('good', 'worn', 'damaged', 'unknown'));
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'equipment_accessory_receipt_notes_check') THEN
		ALTER TABLE "equipment_accessory_receipt" ADD CONSTRAINT "equipment_accessory_receipt_notes_check"
			CHECK ("notes" is null or length("notes") <= 4000);
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_accessory_receipt_assignment_idx" ON "equipment_accessory_receipt" ("organization_id", "assignment_id");
