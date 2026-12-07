/**
 * #2207: what the Audit log category discloses, as complete ordered rows of both tables. Ada acts
 * on her colleague Bob; each is exported by themselves and by an admin, against a disposable
 * PostgreSQL database. Written against the collector's lists before the declarations in
 * `lib/audit/rules` replaced them, so it also pins how undeclared actions behave.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import type { PersonalDataExportScope, PersonalDataRow } from "./collector";
import { otherPeopleOf } from "./redaction";

const { db } = await import("@/db");
const { auditLogCollector } = await import("./collectors/audit-log");

const ORG = "t2207-org";
const OTHER = "t2207-other";
const ADA = "t2207-ada";
const BOB = "t2207-bob";

const id = (suffix: string) => `22070000-0000-4000-8000-${suffix.padStart(12, "0")}`;
const ids = {
	ada: id("1"),
	bob: id("2"),
	bobElsewhere: id("3"),
	fob: id("a1"),
	colleagueFob: id("a2"),
	kiosk: id("a3"),
	hiddenDocument: id("b1"),
	sharedDocument: id("b2"),
	managerField: id("c1"),
	visibleField: id("c2"),
	/** Records that are gone: no table holds them any more. */
	erasedProtection: id("d1"),
	erasedWillingness: id("d2"),
	bobDraft: id("d3"),
	adaDraft: id("d4"),
	goneReport: id("d5"),
	project: id("e1"),
	bobDisability: id("e2"),
	adaDisability: id("e3"),
	entry: id("f1"),
	workPeriod: id("f2"),
	shiftRequest: id("f3"),
	approvalRequest: id("f4"),
	absenceChange: id("f5"),
	vacationAdjustment: id("f6"),
} as const;

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query("delete from audit_log where organization_id = any($1::text[])", [
		[ORG, OTHER],
	]);
	await admin.query("delete from organization where id = any($1::text[])", [[ORG, OTHER]]);
	await admin.query('delete from "user" where id like $1', ["t2207-%"]);
}

interface SeededRow {
	at: string;
	by: string;
	type: string;
	id: string;
	action: string;
	employeeId?: string;
	metadata?: Record<string, unknown>;
	organizationId?: string;
}

const at = (day: number) => `2026-07-${String(day).padStart(2, "0")}T08:00:00Z`;

const ROWS: SeededRow[] = [
	// A fob ended because Ada registered the card Bob used to hold, and one she simply removed.
	{
		at: at(1),
		by: ADA,
		type: "kiosk_fob",
		id: ids.colleagueFob,
		action: "kiosk_fob.ended",
		employeeId: ids.bob,
		metadata: { reason: "departure", endedAtRegistrationOnKioskId: ids.kiosk },
	},
	{
		at: at(2),
		by: ADA,
		type: "kiosk_fob",
		id: ids.fob,
		action: "kiosk_fob.ended",
		employeeId: ids.bob,
		metadata: { reason: "removed" },
	},
	// A document Bob does not see, and one he does; both gone, so their last recorded visibility counts.
	{
		at: at(3),
		by: ADA,
		type: "employee_document",
		id: ids.hiddenDocument,
		action: "personnel_file.document_uploaded",
		employeeId: ids.bob,
		metadata: { document: { title: "HR note", visibility: "hr_only" } },
	},
	{
		at: at(4),
		by: ADA,
		type: "employee_document",
		id: ids.sharedDocument,
		action: "personnel_file.document_uploaded",
		employeeId: ids.bob,
		metadata: { document: { title: "Contract", visibility: "shared" } },
	},
	// Any other action on the hidden document is hidden with it.
	{
		at: at(5),
		by: ADA,
		type: "employee_document",
		id: ids.hiddenDocument,
		action: "absence.sick_detail_changed",
		employeeId: ids.bob,
	},
	// A custom field above employee visibility, and one employees see.
	{
		at: at(6),
		by: ADA,
		type: "employee",
		id: ids.bob,
		action: "custom_field_value.changed",
		metadata: { fieldId: ids.managerField },
	},
	{
		at: at(7),
		by: ADA,
		type: "employee",
		id: ids.bob,
		action: "custom_field_value.changed",
		metadata: { fieldId: ids.visibleField },
	},
	// Erased maternity records: what Ada and Bob did about them belongs to nobody any more.
	{
		at: at(8),
		by: ADA,
		type: "statutory_context",
		id: ids.erasedProtection,
		action: "statutory.protection_record_created",
	},
	{
		at: at(9),
		by: BOB,
		type: "statutory_context",
		id: ids.erasedWillingness,
		action: "statutory.protection_declaration_recorded",
	},
	// Drafts Ada and Bob deleted: the reports are gone.
	{
		at: at(10),
		by: BOB,
		type: "approval",
		id: ids.bobDraft,
		action: "travel_expense.draft_deleted",
		employeeId: ids.bob,
		metadata: { model: "report" },
	},
	{
		at: at(11),
		by: ADA,
		type: "approval",
		id: ids.adaDraft,
		action: "travel_expense.draft_deleted",
		employeeId: ids.ada,
		metadata: { model: "report" },
	},
	// Only the metadata names the subject; naming the actor there says nothing.
	{
		at: at(12),
		by: ADA,
		type: "project",
		id: ids.project,
		action: "project.assignment_added",
		metadata: { employeeId: ids.bob },
	},
	{
		at: at(13),
		by: ADA,
		type: "project",
		id: ids.project,
		action: "project.assignment_added",
		metadata: { employeeId: ids.ada },
	},
	// An undeclared action on a severe disability period: Bob's, then Ada's own.
	{
		at: at(14),
		by: ADA,
		type: "severe_disability_period",
		id: ids.bobDisability,
		action: "severe_disability_period.t2207_undeclared",
		employeeId: ids.bob,
	},
	{
		at: at(15),
		by: ADA,
		type: "severe_disability_period",
		id: ids.adaDisability,
		action: "severe_disability_period.t2207_undeclared",
		employeeId: ids.ada,
	},
	// Generic verbs count per entity type.
	{ at: at(16), by: ADA, type: "work_period", id: ids.workPeriod, action: "update" },
	{
		at: at(17),
		by: BOB,
		type: "shift_request",
		id: ids.shiftRequest,
		action: "cancel",
		employeeId: ids.bob,
	},
	{ at: at(18), by: ADA, type: "approval_request", id: ids.approvalRequest, action: "cancel" },
	// Writers that store the actor in employee_id, on a report that is gone.
	{
		at: at(19),
		by: ADA,
		type: "approval",
		id: ids.goneReport,
		action: "travel_expense.returned",
		employeeId: ids.ada,
	},
	{
		at: at(20),
		by: ADA,
		type: "time_entry",
		id: ids.goneReport,
		action: "approval_chain.t2207_undeclared",
		employeeId: ids.ada,
	},
	{
		at: at(21),
		by: ADA,
		type: "time_entry",
		id: ids.goneReport,
		action: "approval_policy.t2207_undeclared",
		employeeId: ids.ada,
	},
	// An undeclared action.
	{
		at: at(22),
		by: ADA,
		type: "employee",
		id: ids.bob,
		action: "employee.t2207_undeclared",
	},
	// Another organization's rows, by Ada on Bob and by Bob there.
	{
		at: at(23),
		by: ADA,
		type: "employee",
		id: ids.bob,
		action: "manager.assigned",
		employeeId: ids.bob,
		organizationId: OTHER,
	},
	{
		at: at(24),
		by: BOB,
		type: "employee",
		id: ids.bobElsewhere,
		action: "employee.updated",
		employeeId: ids.bobElsewhere,
		organizationId: OTHER,
	},
	// A document action on another entity type names no document to check.
	{
		at: at(25),
		by: ADA,
		type: "employee",
		id: ids.bob,
		action: "personnel_file.document_uploaded",
	},
	// Declared as shown in #2208: Bob's absence change request and his previously taken vacation.
	{
		at: at(26),
		by: ADA,
		type: "absence_change_request",
		id: ids.absenceChange,
		action: "absence_change.approved",
		employeeId: ids.bob,
	},
	{
		at: at(27),
		by: ADA,
		type: "vacation_adjustment",
		id: ids.vacationAdjustment,
		action: "vacation.historical_usage_reviewed",
		employeeId: ids.bob,
	},
];

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, created_at) values
		 ($1, 'Acme GmbH', $1, 'Europe/Berlin', now()), ($2, 'Other GmbH', $2, 'UTC', now())`,
		[ORG, OTHER],
	);
	await admin.query(
		`insert into "user" (id, name, email, created_at, updated_at) values
		 ($1, 'Ada Actor', 't2207-ada@example.test', now(), now()),
		 ($2, 'Bob Builder', 't2207-bob@example.test', now(), now())`,
		[ADA, BOB],
	);
	await admin.query(
		`insert into employee (id, user_id, organization_id, role, is_active, updated_at) values
		 ($1, $4, $6, 'admin', true, now()), ($2, $5, $6, 'employee', true, now()),
		 ($3, $5, $7, 'employee', true, now())`,
		[ids.ada, ids.bob, ids.bobElsewhere, ADA, BOB, ORG, OTHER],
	);
	await admin.query(
		`insert into custom_field_definition (id, organization_id, entity, name, type, visibility, edit_level, position)
		 values ($1, $3, 'employee', 'Flight risk', 'text', 'manager', 'manager', 0),
		 ($2, $3, 'employee', 'Shirt size', 'text', 'employee', 'manager', 1)`,
		[ids.managerField, ids.visibleField, ORG],
	);
	// Bob's records that still exist.
	await admin.query(
		`insert into time_entry (id, employee_id, organization_id, type, timestamp, utc_offset_minutes,
			timezone_source, hash, created_by, created_at)
		 values ($1, $2, $3, 'clock_in', '2026-07-01T07:00:00Z', 120, 'test', md5(random()::text), $4,
			'2026-07-01T07:00:00Z')`,
		[ids.entry, ids.bob, ORG, BOB],
	);
	await admin.query(
		`insert into work_period (id, employee_id, organization_id, clock_in_id, start_time, updated_at)
		 values ($1, $2, $3, $4, '2026-07-01 07:00:00', now())`,
		[ids.workPeriod, ids.bob, ORG, ids.entry],
	);
	await admin.query(
		`insert into approval_request (id, organization_id, entity_type, entity_id, requested_by, approver_id, status,
			updated_at) values ($1, $2, 'time_entry', $3, $4, $5, 'pending', now())`,
		[ids.approvalRequest, ORG, ids.entry, ids.bob, ids.ada],
	);
	for (const row of ROWS) {
		await admin.query(
			`insert into audit_log (organization_id, entity_type, entity_id, action, performed_by, employee_id, metadata,
				timestamp) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
			[
				row.organizationId ?? ORG,
				row.type,
				row.id,
				row.action,
				row.by,
				row.employeeId ?? null,
				row.metadata ? JSON.stringify(row.metadata) : null,
				new Date(row.at),
			],
		);
	}
}

async function exported(who: "ada" | "bob", kind: PersonalDataExportScope["kind"]) {
	const scope: PersonalDataExportScope = {
		organizationId: ORG,
		employeeId: ids[who],
		userId: who === "ada" ? ADA : BOB,
		kind,
	};
	const collected = await auditLogCollector.collect(db, scope);
	const table = (key: string): PersonalDataRow[] => {
		const part = collected.parts.find((candidate) => candidate.key === key);
		if (part?.kind !== "table") throw new Error(`no table part ${key}`);
		return part.rows;
	};
	return {
		entries: table("entries"),
		actionsOnOthers: table("actions_on_others"),
		/** Bob's opaque id in this export. */
		bob: otherPeopleOf(scope).employee(ids.bob),
	};
}

/** A complete `entries` row. */
const entry = (
	day: number,
	action: string,
	entityType: string,
	entityId: string,
	performedBy: string,
	performedByYou: boolean,
	metadata: Record<string, unknown> | null = null,
) => ({
	timestamp: at(day),
	action,
	entity_type: entityType,
	entity_id: entityId,
	performed_by: performedBy,
	performed_by_you: performedByYou,
	ip_address: null,
	user_agent: null,
	changes: null,
	metadata: metadata && JSON.stringify(metadata),
});

/** Bob's entries #2208 declared as shown. */
const declaredLater = () => [
	entry(
		26,
		"absence_change.approved",
		"absence_change_request",
		ids.absenceChange,
		"Ada Actor",
		false,
	),
	entry(
		27,
		"vacation.historical_usage_reviewed",
		"vacation_adjustment",
		ids.vacationAdjustment,
		"Ada Actor",
		false,
	),
];

/** A complete `actions_on_others` row. */
const action = (day: number, recordKind: string, name: string, otherPerson: string | null) => ({
	record_kind: recordKind,
	authority: "audit_log",
	action: name,
	acted_at: at(day),
	as_deputy: false,
	other_person: otherPerson,
});

describe("personal data export: what the audit log discloses (#2207)", () => {
	beforeAll(seed);
	afterAll(cleanup);

	it("shows the subject only declared entries that pass their check, in the employee export", async () => {
		const { entries, actionsOnOthers } = await exported("bob", "employee");
		expect(entries).toEqual([
			entry(2, "kiosk_fob.ended", "kiosk_fob", ids.fob, "Ada Actor", false, { reason: "removed" }),
			entry(
				4,
				"personnel_file.document_uploaded",
				"employee_document",
				ids.sharedDocument,
				"Ada Actor",
				false,
				{ document: { title: "Contract", visibility: "shared" } },
			),
			entry(7, "custom_field_value.changed", "employee", ids.bob, "Ada Actor", false, {
				fieldId: ids.visibleField,
			}),
			entry(10, "travel_expense.draft_deleted", "approval", ids.bobDraft, "Bob Builder", true, {
				model: "report",
			}),
			entry(16, "update", "work_period", ids.workPeriod, "Ada Actor", false),
			entry(17, "cancel", "shift_request", ids.shiftRequest, "Bob Builder", true),
			entry(25, "personnel_file.document_uploaded", "employee", ids.bob, "Ada Actor", false),
			...declaredLater(),
		]);
		expect(actionsOnOthers).toEqual([
			action(9, "statutory_context", "statutory.protection_declaration_recorded", null),
		]);
	});

	it("gives the admin export every entry about the subject, declared or not", async () => {
		const { entries, actionsOnOthers } = await exported("bob", "admin");
		expect(entries).toEqual([
			entry(1, "kiosk_fob.ended", "kiosk_fob", ids.colleagueFob, "Ada Actor", false, {
				reason: "departure",
				endedAtRegistrationOnKioskId: ids.kiosk,
			}),
			entry(2, "kiosk_fob.ended", "kiosk_fob", ids.fob, "Ada Actor", false, { reason: "removed" }),
			entry(
				3,
				"personnel_file.document_uploaded",
				"employee_document",
				ids.hiddenDocument,
				"Ada Actor",
				false,
				{ document: { title: "HR note", visibility: "hr_only" } },
			),
			entry(
				4,
				"personnel_file.document_uploaded",
				"employee_document",
				ids.sharedDocument,
				"Ada Actor",
				false,
				{ document: { title: "Contract", visibility: "shared" } },
			),
			entry(
				5,
				"absence.sick_detail_changed",
				"employee_document",
				ids.hiddenDocument,
				"Ada Actor",
				false,
			),
			entry(6, "custom_field_value.changed", "employee", ids.bob, "Ada Actor", false, {
				fieldId: ids.managerField,
			}),
			entry(7, "custom_field_value.changed", "employee", ids.bob, "Ada Actor", false, {
				fieldId: ids.visibleField,
			}),
			entry(10, "travel_expense.draft_deleted", "approval", ids.bobDraft, "Bob Builder", true, {
				model: "report",
			}),
			entry(
				14,
				"severe_disability_period.t2207_undeclared",
				"severe_disability_period",
				ids.bobDisability,
				"Ada Actor",
				false,
			),
			entry(16, "update", "work_period", ids.workPeriod, "Ada Actor", false),
			entry(17, "cancel", "shift_request", ids.shiftRequest, "Bob Builder", true),
			entry(18, "cancel", "approval_request", ids.approvalRequest, "Ada Actor", false),
			entry(22, "employee.t2207_undeclared", "employee", ids.bob, "Ada Actor", false),
			entry(25, "personnel_file.document_uploaded", "employee", ids.bob, "Ada Actor", false),
			...declaredLater(),
		]);
		expect(actionsOnOthers).toEqual([
			action(9, "statutory_context", "statutory.protection_declaration_recorded", null),
		]);
	});

	/** What Ada did to Bob or to no person, in both of her exports. */
	const adasActions = (bob: string | null) => [
		action(2, "kiosk_fob", "kiosk_fob.ended", bob),
		action(3, "employee_document", "personnel_file.document_uploaded", bob),
		action(4, "employee_document", "personnel_file.document_uploaded", bob),
		action(5, "employee_document", "absence.sick_detail_changed", bob),
		action(6, "employee", "custom_field_value.changed", bob),
		action(7, "employee", "custom_field_value.changed", bob),
		action(8, "statutory_context", "statutory.protection_record_created", null),
		action(12, "project", "project.assignment_added", bob),
		action(13, "project", "project.assignment_added", null),
		action(16, "work_period", "update", bob),
		action(18, "approval_request", "cancel", bob),
		action(19, "approval", "travel_expense.returned", null),
		action(20, "time_entry", "approval_chain.t2207_undeclared", null),
		action(21, "time_entry", "approval_policy.t2207_undeclared", null),
		action(22, "employee", "employee.t2207_undeclared", bob),
		action(25, "employee", "personnel_file.document_uploaded", bob),
		action(26, "absence_change_request", "absence_change.approved", bob),
		action(27, "vacation_adjustment", "vacation.historical_usage_reviewed", bob),
	];

	it("lists the actor's actions without the colleague's fob or severe disability, in the employee export", async () => {
		const { entries, actionsOnOthers, bob } = await exported("ada", "employee");
		expect(entries).toEqual([
			entry(11, "travel_expense.draft_deleted", "approval", ids.adaDraft, "Ada Actor", true, {
				model: "report",
			}),
		]);
		expect(bob).toMatch(/^person-/);
		expect(actionsOnOthers).toEqual(adasActions(bob));
	});

	it("adds the colleague's fob, never their severe disability, to the actor's admin export", async () => {
		const { entries, actionsOnOthers, bob } = await exported("ada", "admin");
		expect(entries).toEqual([
			entry(11, "travel_expense.draft_deleted", "approval", ids.adaDraft, "Ada Actor", true, {
				model: "report",
			}),
			entry(
				15,
				"severe_disability_period.t2207_undeclared",
				"severe_disability_period",
				ids.adaDisability,
				"Ada Actor",
				true,
			),
		]);
		expect(actionsOnOthers).toEqual([
			action(1, "kiosk_fob", "kiosk_fob.ended", bob),
			...adasActions(bob),
		]);
	});
});
