-- Tell administrators when the fair use limit is exceeded (#2383).
-- One total per UTC day for the whole installation, without user data.
CREATE TABLE IF NOT EXISTS "fair_use_daily_count" (
	"day" date PRIMARY KEY NOT NULL,
	"active_users" integer NOT NULL,
	CONSTRAINT "fair_use_daily_count_active_users_check" CHECK ("active_users" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fair_use_notice_email" (
	"notice_started_on" date NOT NULL,
	"phase" text NOT NULL,
	"user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fair_use_notice_email_pk" PRIMARY KEY ("notice_started_on", "phase", "user_id"),
	CONSTRAINT "fair_use_notice_email_phase_check" CHECK ("phase" IN ('notification', 'grace'))
);
