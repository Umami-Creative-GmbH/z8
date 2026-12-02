ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'equipment_usable_until_reminder';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "equipment_usable_until_reminder_delivery" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
	"item_id" uuid NOT NULL,
	"usable_until_date" date NOT NULL,
	"timezone" text NOT NULL,
	"occasion" text NOT NULL,
	"recipient_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
	"channel" "notification_channel" NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "equipment_usable_until_reminder_item_org_fk" FOREIGN KEY ("item_id", "organization_id") REFERENCES "equipment_item"("id", "organization_id") ON DELETE CASCADE,
	CONSTRAINT "equipment_usable_until_reminder_occasion_channel_unique" UNIQUE ("organization_id", "item_id", "usable_until_date", "timezone", "occasion", "recipient_user_id", "channel"),
	CONSTRAINT "equipment_usable_until_reminder_occasion_check" CHECK ("occasion" IN ('30_days_before', 'on_date')),
	CONSTRAINT "equipment_usable_until_reminder_state_check" CHECK ("state" IN ('pending', 'attempted', 'sent', 'suppressed', 'obsolete', 'unavailable'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_usable_until_reminder_pending_idx" ON "equipment_usable_until_reminder_delivery" ("organization_id", "item_id") WHERE "state" = 'pending';
