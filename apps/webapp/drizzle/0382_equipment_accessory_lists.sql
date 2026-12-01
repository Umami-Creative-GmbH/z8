-- #2169 (spec #2165, ADR 0016): equipment accessory lists. An individually tracked type lists its
-- default accessories and each item its own, as `[{ "name": text, "quantity": integer }]`. Registering
-- an item copies its type's defaults; editing either list changes only future handouts. The
-- application validates names (trimmed, unique per list ignoring case) and quantities (positive whole
-- numbers); the database keeps each list an array. Existing items start with their type's defaults,
-- which are empty at launch, so both columns start empty.
ALTER TABLE "equipment_type" ADD COLUMN IF NOT EXISTS "accessory_defaults" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "equipment_item" ADD COLUMN IF NOT EXISTS "accessories" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "equipment_type" ADD CONSTRAINT "equipment_type_accessory_defaults_array"
		CHECK (jsonb_typeof("accessory_defaults") = 'array');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "equipment_item" ADD CONSTRAINT "equipment_item_accessories_array"
		CHECK (jsonb_typeof("accessories") = 'array');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
