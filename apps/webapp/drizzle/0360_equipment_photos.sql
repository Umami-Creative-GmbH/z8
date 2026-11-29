-- Equipment photos (#2104): optional photos on equipment types (at most one) and
-- individually identified items (up to ten, one cover). The upload ledger keeps
-- each object's identity without a type, item or organization foreign key, so
-- cleanup survives the cascades that delete photos.
CREATE TABLE "equipment_photo_upload" (
 "id" uuid PRIMARY KEY NOT NULL,
 "organization_id" text NOT NULL,
 "type_id" uuid,
 "item_id" uuid,
 "uploaded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "upload_order" integer NOT NULL,
 "storage_key" text NOT NULL CONSTRAINT "equipment_photo_upload_storage_unique" UNIQUE,
 "storage_bucket" text,
 "storage_version_id" text,
 "status" text DEFAULT 'pending' NOT NULL CONSTRAINT "equipment_photo_upload_status_check" CHECK (status IN ('pending','attached','cleanup_required','cleaned')),
 "created_at" timestamp with time zone DEFAULT now() NOT NULL,
 "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
 "attempts" integer DEFAULT 0 NOT NULL,
 "last_error" text,
 CONSTRAINT "equipment_photo_upload_identity_unique" UNIQUE (id,organization_id),
 CONSTRAINT "equipment_photo_upload_subject_check" CHECK (num_nonnulls(type_id,item_id) = 1)
);
--> statement-breakpoint
CREATE INDEX "equipment_photo_upload_cleanup_idx" ON "equipment_photo_upload" (status,next_attempt_at);
--> statement-breakpoint
CREATE TABLE "equipment_photo" (
 "id" uuid PRIMARY KEY NOT NULL,
 "organization_id" text NOT NULL,
 "type_id" uuid,
 "item_id" uuid,
 "is_cover" boolean DEFAULT false NOT NULL,
 "uploaded_by" text REFERENCES "user"("id") ON DELETE SET NULL,
 "upload_order" integer NOT NULL,
 "storage_key" text NOT NULL CONSTRAINT "equipment_photo_storage_unique" UNIQUE,
 "storage_bucket" text NOT NULL,
 "storage_version_id" text,
 "width" integer NOT NULL,
 "height" integer NOT NULL,
 "size_bytes" integer NOT NULL,
 "created_at" timestamp with time zone DEFAULT now() NOT NULL,
 CONSTRAINT "equipment_photo_upload_fk" FOREIGN KEY (id,organization_id) REFERENCES "equipment_photo_upload"(id,organization_id),
 CONSTRAINT "equipment_photo_type_fk" FOREIGN KEY (type_id,organization_id) REFERENCES "equipment_type"(id,organization_id) ON DELETE CASCADE,
 CONSTRAINT "equipment_photo_item_fk" FOREIGN KEY (item_id,organization_id) REFERENCES "equipment_item"(id,organization_id) ON DELETE CASCADE,
 CONSTRAINT "equipment_photo_subject_check" CHECK (num_nonnulls(type_id,item_id) = 1),
 CONSTRAINT "equipment_photo_cover_check" CHECK (NOT is_cover OR item_id IS NOT NULL),
 CONSTRAINT "equipment_photo_dimensions_check" CHECK (width BETWEEN 1 AND 2560 AND height BETWEEN 1 AND 2560 AND size_bytes > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "equipment_photo_one_per_type" ON "equipment_photo" (organization_id,type_id) WHERE type_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "equipment_photo_one_cover_per_item" ON "equipment_photo" (organization_id,item_id) WHERE is_cover;
--> statement-breakpoint
CREATE INDEX "equipment_photo_item_idx" ON "equipment_photo" (organization_id,item_id);
--> statement-breakpoint
-- Any removal, including a cascade, queues the stored object for deletion.
CREATE FUNCTION equipment_photo_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE equipment_photo_upload SET status='cleanup_required',next_attempt_at=now() WHERE id=OLD.id AND organization_id=OLD.organization_id;
 RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER equipment_photo_cleanup AFTER DELETE ON equipment_photo FOR EACH ROW EXECUTE FUNCTION equipment_photo_cleanup();
