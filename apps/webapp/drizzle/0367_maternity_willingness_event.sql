-- Willingness to work in a waivable work-ban period (#2116, spec #2058): the employee's declarations
-- and revocations as append-only events. A row is never changed, and leaves only with its
-- protection record, employee or organization. An event the employee enters in Z8 takes effect at
-- once; a revocation never takes effect before it is recorded.
CREATE UNIQUE INDEX IF NOT EXISTS "employee_maternity_protection_owner_key"
	ON "employee_maternity_protection" ("id", "organization_id", "employee_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_maternity_willingness_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
	"organization_id" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"protection_record_id" uuid NOT NULL,
	"event_kind" text NOT NULL,
	"provenance" text NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"recorded_by" text NOT NULL,
	CONSTRAINT "employee_maternity_willingness_event_organization_fk"
		FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_willingness_event_record_fk"
		FOREIGN KEY ("protection_record_id", "organization_id", "employee_id")
		REFERENCES "employee_maternity_protection"("id", "organization_id", "employee_id")
		ON DELETE CASCADE,
	CONSTRAINT "employee_maternity_willingness_event_recorded_by_fk"
		FOREIGN KEY ("recorded_by") REFERENCES "user"("id"),
	CONSTRAINT "employee_maternity_willingness_event_kind_check"
		CHECK ("event_kind" IN ('declaration', 'revocation')),
	CONSTRAINT "employee_maternity_willingness_event_provenance_check"
		CHECK ("provenance" IN ('employee_declaration', 'org_admin_attestation')),
	CONSTRAINT "employee_maternity_willingness_event_effective_check"
		CHECK (
			("provenance" <> 'employee_declaration' OR "effective_at" = "recorded_at")
			AND ("event_kind" <> 'revocation' OR "effective_at" >= "recorded_at")
		)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_maternity_willingness_event_record_idx"
	ON "employee_maternity_willingness_event" ("organization_id", "protection_record_id", "sequence");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "z8_guard_maternity_willingness_event"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	-- A cascade runs as a trigger itself: only a direct delete has depth 1.
	IF TG_OP = 'UPDATE' OR pg_trigger_depth() <= 1 THEN
		RAISE EXCEPTION 'Willingness events are append-only'
			USING ERRCODE = 'insufficient_privilege';
	END IF;
	RETURN OLD;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "employee_maternity_willingness_event_guard" ON "employee_maternity_willingness_event";
--> statement-breakpoint
CREATE TRIGGER "employee_maternity_willingness_event_guard"
	BEFORE UPDATE OR DELETE ON "employee_maternity_willingness_event"
	FOR EACH ROW EXECUTE FUNCTION "z8_guard_maternity_willingness_event"();
