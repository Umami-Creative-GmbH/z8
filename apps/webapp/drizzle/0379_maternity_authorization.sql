-- #2121 (spec #2058): the authority's time-limited authorizations for overtime past § 4 MuSchG and night
-- work from 22:00 to 06:00 (§ 29 Abs. 3 MuSchG). Inclusive days in the organization's calendar. Voided,
-- never edited; the authority and its decision date, no reason, document or note.
CREATE TABLE IF NOT EXISTS "employee_maternity_authorization" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"covers_overtime" boolean NOT NULL,
	"covers_night_work" boolean NOT NULL,
	"authority" text NOT NULL,
	"decided_on" date NOT NULL,
	"valid_from" date NOT NULL,
	"valid_until" date NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	CONSTRAINT "employee_maternity_authorization_organization_fk"
		FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_authorization_employee_fk"
		FOREIGN KEY ("employee_id", "organization_id")
		REFERENCES "employee"("id", "organization_id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_authorization_created_by_fk"
		FOREIGN KEY ("created_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_authorization_voided_by_fk"
		FOREIGN KEY ("voided_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_authorization_scope_check"
		CHECK ("covers_overtime" OR "covers_night_work"),
	CONSTRAINT "employee_maternity_authorization_authority_check"
		CHECK (length(btrim("authority")) BETWEEN 1 AND 200),
	CONSTRAINT "employee_maternity_authorization_dates_check"
		CHECK ("valid_from" >= "decided_on" AND "valid_until" >= "valid_from"),
	CONSTRAINT "employee_maternity_authorization_void_check"
		CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_maternity_authorization_lookup_idx"
	ON "employee_maternity_authorization" ("organization_id", "employee_id", "valid_from");
