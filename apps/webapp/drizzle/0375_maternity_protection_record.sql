-- Maternity protection records (#2115, spec #2058): statutory context an org admin enters for an
-- employee, voided and never edited. A work-ban period (mandatory or waivable) or a limits period.
-- Z8 stores only the effective dates: no due date, birth date, health fact or note, and a void
-- records who and when, never why.
CREATE TABLE IF NOT EXISTS "employee_maternity_protection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"record_kind" text NOT NULL,
	"work_ban_kind" text,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	CONSTRAINT "employee_maternity_protection_organization_fk"
		FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_protection_employee_fk"
		FOREIGN KEY ("employee_id", "organization_id")
		REFERENCES "employee"("id", "organization_id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_protection_created_by_fk"
		FOREIGN KEY ("created_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_protection_voided_by_fk"
		FOREIGN KEY ("voided_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_protection_kind_check"
		CHECK ("record_kind" IN ('work_ban', 'limits_period')),
	CONSTRAINT "employee_maternity_protection_work_ban_kind_check"
		CHECK (
			("record_kind" = 'work_ban' AND "work_ban_kind" IS NOT NULL AND "work_ban_kind" IN ('mandatory', 'waivable'))
			OR ("record_kind" <> 'work_ban' AND "work_ban_kind" IS NULL)
		),
	CONSTRAINT "employee_maternity_protection_date_range_check" CHECK ("ends_on" >= "starts_on"),
	CONSTRAINT "employee_maternity_protection_void_check"
		CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_maternity_protection_lookup_idx"
	ON "employee_maternity_protection" ("organization_id", "employee_id", "starts_on");
