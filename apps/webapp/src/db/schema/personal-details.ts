import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { approvalWorkflow } from "./approval-workflow";
import { genderEnum } from "./enums";
import { employee } from "./organization";
import { currentTimestamp } from "./timestamp";

/*
 * Not re-exported from the schema barrel (`./index.ts`), like the contractor
 * profile: one more table in the relational `db.query` type pushes some
 * transactions past TypeScript's instantiation depth (TS2589). Import it from
 * this module; drizzle.config.ts lists it for `db:push`. Only the personal
 * details module (`lib/organization/personal-details`) reads or writes it.
 */

/**
 * An employee's bank account in one organization as a date-effective history
 * (spec #2068): each row is in force from its valid-from until the next row's.
 * A row without a value ends the bank account from its valid-from. Changing
 * with the valid-from of an existing row replaces that row (a correction).
 */
export const employeeBankAccount = pgTable(
	"employee_bank_account",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** The plain calendar day the value is in force from. */
		validFrom: date("valid_from", { mode: "string" }).notNull(),
		/** Null on an ending row, as are the IBAN and BIC. */
		accountHolder: text("account_holder"),
		/** Normalized: upper case, no spaces; a SEPA IBAN with a valid checksum. */
		iban: text("iban"),
		/** Optional, normalized; format-checked only. */
		bic: text("bic"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		unique("employeeBankAccount_org_employee_valid_from_unique").on(
			table.organizationId,
			table.employeeId,
			table.validFrom,
		),
		foreignKey({
			name: "employeeBankAccount_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"employeeBankAccount_value_check",
			sql`(${table.accountHolder} IS NULL AND ${table.iban} IS NULL AND ${table.bic} IS NULL)
				OR (${table.accountHolder} IS NOT NULL AND ${table.iban} IS NOT NULL)`,
		),
		check(
			"employeeBankAccount_account_holder_check",
			sql`${table.accountHolder} IS NULL OR char_length(${table.accountHolder}) BETWEEN 1 AND 70`,
		),
		check(
			"employeeBankAccount_iban_check",
			sql`${table.iban} IS NULL OR ${table.iban} ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'`,
		),
		check(
			"employeeBankAccount_bic_check",
			sql`${table.bic} IS NULL OR ${table.bic} ~ '^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$'`,
		),
	],
);

export type EmployeeBankAccountRow = typeof employeeBankAccount.$inferSelect;

/**
 * An employee's health insurance in one organization as a date-effective history
 * (spec #2068, #2070), like the bank account: each row is in force from its
 * valid-from until the next row's; a row without a value ends it. A statutory
 * insurer picked from the bundled list carries the name and Betriebsnummer it had
 * when picked, so a later merge or removal from the list never rewrites it.
 * Not read for an External Contractor, but kept.
 */
export const employeeHealthInsurance = pgTable(
	"employee_health_insurance",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** The plain calendar day the value is in force from. */
		validFrom: date("valid_from", { mode: "string" }).notNull(),
		/** statutory or private; null on an ending row, as is the insurer. */
		kind: text("kind").$type<"statutory" | "private">(),
		/** The picked insurer's name as the list had it, or the typed name. */
		insurerName: text("insurer_name"),
		/** Only for a statutory insurer picked from the list. */
		insurerBetriebsnummer: text("insurer_betriebsnummer"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		unique("employeeHealthInsurance_org_employee_valid_from_unique").on(
			table.organizationId,
			table.employeeId,
			table.validFrom,
		),
		foreignKey({
			name: "employeeHealthInsurance_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		// `kind IS NOT NULL` keeps a branch from being unknown (which a check accepts)
		// for a row with an insurer but no kind.
		check(
			"employeeHealthInsurance_value_check",
			sql`(${table.kind} IS NULL AND ${table.insurerName} IS NULL AND ${table.insurerBetriebsnummer} IS NULL)
				OR (${table.kind} IS NOT NULL AND ${table.kind} = 'statutory' AND ${table.insurerName} IS NOT NULL)
				OR (${table.kind} IS NOT NULL AND ${table.kind} = 'private' AND ${table.insurerName} IS NOT NULL AND ${table.insurerBetriebsnummer} IS NULL)`,
		),
		check(
			"employeeHealthInsurance_insurer_name_check",
			sql`${table.insurerName} IS NULL OR char_length(${table.insurerName}) BETWEEN 1 AND 120`,
		),
		check(
			"employeeHealthInsurance_betriebsnummer_check",
			sql`${table.insurerBetriebsnummer} IS NULL OR ${table.insurerBetriebsnummer} ~ '^[0-9]{8}$'`,
		),
	],
);

/**
 * An employee's home address in one organization as a date-effective history
 * (spec #2107, #2108), like the bank account: each row is in force from its
 * valid-from until the next row's; a row without a value ends it. A move changes
 * the whole address from one day. Held by External Contractors too.
 */
export const employeeHomeAddress = pgTable(
	"employee_home_address",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** The plain calendar day the value is in force from. */
		validFrom: date("valid_from", { mode: "string" }).notNull(),
		/** Street and house number; optional. */
		street: text("street"),
		/** An optional additional line, such as a c/o or a building. */
		additionalLine: text("additional_line"),
		/** Null on an ending row, as are the city and country. Five digits in Germany. */
		postalCode: text("postal_code"),
		city: text("city"),
		/** ISO 3166-1 alpha-2, upper case. */
		country: text("country"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		unique("employeeHomeAddress_org_employee_valid_from_unique").on(
			table.organizationId,
			table.employeeId,
			table.validFrom,
		),
		foreignKey({
			name: "employeeHomeAddress_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"employeeHomeAddress_value_check",
			sql`(${table.street} IS NULL AND ${table.additionalLine} IS NULL AND ${table.postalCode} IS NULL AND ${table.city} IS NULL AND ${table.country} IS NULL)
				OR (${table.postalCode} IS NOT NULL AND ${table.city} IS NOT NULL AND ${table.country} IS NOT NULL)`,
		),
		check(
			"employeeHomeAddress_street_check",
			sql`${table.street} IS NULL OR char_length(${table.street}) BETWEEN 1 AND 120`,
		),
		check(
			"employeeHomeAddress_additional_line_check",
			sql`${table.additionalLine} IS NULL OR char_length(${table.additionalLine}) BETWEEN 1 AND 120`,
		),
		check(
			"employeeHomeAddress_postal_code_check",
			sql`${table.postalCode} IS NULL OR char_length(${table.postalCode}) BETWEEN 1 AND 16`,
		),
		check(
			"employeeHomeAddress_city_check",
			sql`${table.city} IS NULL OR char_length(${table.city}) BETWEEN 1 AND 100`,
		),
		check(
			"employeeHomeAddress_country_check",
			sql`${table.country} IS NULL OR ${table.country} ~ '^[A-Z]{2}$'`,
		),
	],
);

/**
 * An employee's children in one organization (spec #2107, #2109): one row per
 * child holding only its current values, not a dated part (ADR 0015).
 * Removing a child deletes its row; the audit entry and the decided change
 * request are its only trail. Kept for an External Contractor, only not read.
 */
export const employeeChild = pgTable(
	"employee_child",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		firstName: text("first_name").notNull(),
		lastName: text("last_name"),
		/** A plain calendar day; never after the day it was recorded in the organization's timezone. */
		dateOfBirth: date("date_of_birth", { mode: "string" }).notNull(),
		/** The employee gender values. */
		gender: genderEnum("gender"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		index("employeeChild_org_employee_idx").on(table.organizationId, table.employeeId),
		foreignKey({
			name: "employeeChild_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("employeeChild_first_name_check", sql`char_length(${table.firstName}) BETWEEN 1 AND 100`),
		check(
			"employeeChild_last_name_check",
			sql`${table.lastName} IS NULL OR char_length(${table.lastName}) BETWEEN 1 AND 100`,
		),
	],
);

/**
 * The email side of the mandatory "personal details changed" notice, recorded in
 * the change's own transaction so no change commits without it (#2069). One row
 * per change; it is attempted right after commit and retried by the
 * `cron:personal-details-changed-emails` sweep until it is sent or no email can
 * reach the employee. Only the IBAN's last four characters are in `notice`.
 * The emergency contacts notice (#2110) uses it too, with no values at all.
 */
export const personalDetailsChangedEmail = pgTable(
	"personal_details_changed_email",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		recipientUserId: text("recipient_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** The change the email tells about: one email per change, however often it is tried. */
		changeId: uuid("change_id").notNull(),
		/** The email's title, message, link and i18n metadata, as the in-app notice has them. */
		notice: jsonb("notice").$type<PersonalDetailsChangedEmailNotice>().notNull(),
		/** pending until sent; unavailable when no email can reach the employee (kiosk-only, no transport). */
		status: text("status").$type<"pending" | "sent" | "unavailable">().default("pending").notNull(),
		attempts: integer("attempts").default(0).notNull(),
		/** When the next attempt may start: after a failure's backoff or a running attempt's claim. */
		availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
		lastError: text("last_error"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
		settledAt: timestamp("settled_at", { withTimezone: true }),
	},
	(table) => [
		unique("personalDetailsChangedEmail_change_unique").on(table.changeId),
		index("personalDetailsChangedEmail_due_idx")
			.on(table.availableAt)
			.where(sql`${table.status} = 'pending'`),
		foreignKey({
			name: "personalDetailsChangedEmail_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"personalDetailsChangedEmail_status_check",
			sql`${table.status} IN ('pending', 'sent', 'unavailable')`,
		),
	],
);

export type PersonalDetailsChangedEmailNotice = {
	/** Also someone else's change to the employee's emergency contacts (#2110), by the same outbox. */
	type: "personal_details_changed" | "emergency_contacts_changed";
	title: string;
	message: string;
	actionUrl: string | null;
	metadata: Record<string, unknown> | null;
};

/**
 * An employee's request to change a part of their own personal details from a
 * valid-from day (#2072, spec #2068), decided through its canonical approval
 * workflow (`personal_details_change`). `original` is the value in force on the
 * valid-from day when requested (null when none was), `proposed` the parsed
 * value applied as asked on approval. One open request per employee and part.
 * The values are the part's own shape (a bank account; health insurance from
 * #2073), never reshaped per part.
 *
 * A child request (#2109, ADR 0015) adds, corrects or removes exactly one child:
 * it has an action and no valid-from; a correction or removal names its child
 * (`child_id`, no foreign key: the request outlives a removed child) and
 * captures the child as recorded when asked in `original`; a removal asks for
 * no value and always has a reason. One open request per recorded child; any
 * number of open requests to add one.
 */
export const personalDetailsChangeRequest = pgTable(
	"personal_details_change_request",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		part: text("part")
			.$type<"bank_account" | "health_insurance" | "home_address" | "child">()
			.notNull(),
		status: text("status")
			.$type<"open" | "approved" | "rejected" | "withdrawn" | "cancelled">()
			.default("open")
			.notNull(),
		original: jsonb("original").$type<Record<string, unknown> | null>(),
		/** Null only for a child removal. */
		proposed: jsonb("proposed").$type<Record<string, unknown> | null>(),
		/** The plain calendar day the proposed value is in force from; null for a child request. */
		validFrom: date("valid_from", { mode: "string" }),
		/** A child request's action; null for every other part. */
		childAction: text("child_action").$type<"add" | "correct" | "remove">(),
		/** The child a correction or removal is about, or the child an approved addition created. */
		childId: uuid("child_id"),
		/** The employee's optional note for the decider; required for a child removal. */
		reason: text("reason"),
		approvalWorkflowId: uuid("approval_workflow_id"),
		submittedBy: text("submitted_by")
			.notNull()
			.references(() => user.id),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		decidedAt: timestamp("decided_at", { withTimezone: true }),
		/** The decider; the requester for a self-approved request, null when cancelled by the system. */
		decidedBy: text("decided_by").references(() => user.id),
		decisionReason: text("decision_reason"),
		/** Approved at once because no one but the requester may decide. */
		selfApproved: boolean("self_approved").default(false).notNull(),
	},
	(table) => [
		foreignKey({
			name: "personalDetailsChangeRequest_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "personalDetailsChangeRequest_workflow_fk",
			columns: [table.approvalWorkflowId, table.organizationId],
			foreignColumns: [approvalWorkflow.id, approvalWorkflow.organizationId],
		}),
		// One open request per employee and dated part; children have their own rule.
		uniqueIndex("personalDetailsChangeRequest_open_idx")
			.on(table.organizationId, table.employeeId, table.part)
			.where(sql`${table.status} = 'open' AND ${table.part} <> 'child'`),
		// One open request per recorded child; an open addition names none, so any number may be open.
		uniqueIndex("personalDetailsChangeRequest_open_child_idx")
			.on(table.organizationId, table.childId)
			.where(sql`${table.status} = 'open' AND ${table.childId} IS NOT NULL`),
		index("personalDetailsChangeRequest_employee_history_idx").on(
			table.organizationId,
			table.employeeId,
			table.createdAt,
		),
		check(
			"personalDetailsChangeRequest_part_check",
			sql`${table.part} IN ('bank_account', 'health_insurance', 'home_address', 'child')`,
		),
		check(
			"personalDetailsChangeRequest_shape_check",
			sql`(${table.part} <> 'child' AND ${table.childAction} IS NULL AND ${table.childId} IS NULL
					AND ${table.validFrom} IS NOT NULL AND ${table.proposed} IS NOT NULL)
				OR (${table.part} = 'child' AND ${table.validFrom} IS NULL AND (
					(${table.childAction} IS NOT DISTINCT FROM 'add' AND (${table.childId} IS NULL OR ${table.status} = 'approved') AND ${table.proposed} IS NOT NULL)
					OR (${table.childAction} IS NOT DISTINCT FROM 'correct' AND ${table.childId} IS NOT NULL AND ${table.proposed} IS NOT NULL)
					OR (${table.childAction} IS NOT DISTINCT FROM 'remove' AND ${table.childId} IS NOT NULL AND ${table.proposed} IS NULL AND ${table.reason} IS NOT NULL)))`,
		),
		check(
			"personalDetailsChangeRequest_status_check",
			sql`${table.status} IN ('open', 'approved', 'rejected', 'withdrawn', 'cancelled')`,
		),
		check(
			"personalDetailsChangeRequest_reason_check",
			sql`${table.reason} IS NULL OR char_length(${table.reason}) BETWEEN 1 AND 2000`,
		),
		check(
			"personalDetailsChangeRequest_decision_reason_check",
			sql`${table.decisionReason} IS NULL OR char_length(${table.decisionReason}) <= 2000`,
		),
	],
);
