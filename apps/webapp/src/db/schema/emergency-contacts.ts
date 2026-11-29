import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { employee } from "./organization";
import { currentTimestamp } from "./timestamp";

/*
 * Not re-exported from the schema barrel (`./index.ts`), like the personal
 * details tables: one more table in the relational `db.query` type pushes some
 * transactions past TypeScript's instantiation depth (TS2589). Import it from
 * this module; drizzle.config.ts lists it for `db:push`. Only the emergency
 * contacts module (`lib/organization/emergency-contacts`) reads or writes it.
 */

/**
 * An employee's emergency contact in one organization (#2110, spec #2107): a
 * person to call if something happens to them at work. At most two per
 * employee, kept in the order the employee gave them (`position` 1 or 2). Only
 * current values: no history, no requests. Deleted when the employment ends.
 */
export const employeeEmergencyContact = pgTable(
	"employee_emergency_contact",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** 1 or 2: the order the employee gave their contacts in. */
		position: integer("position").notNull(),
		name: text("name").notNull(),
		/** Free text, such as "partner" or "mother". */
		relationship: text("relationship").notNull(),
		phoneNumber: text("phone_number").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		unique("employeeEmergencyContact_org_employee_position_unique").on(
			table.organizationId,
			table.employeeId,
			table.position,
		),
		foreignKey({
			name: "employeeEmergencyContact_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("employeeEmergencyContact_position_check", sql`${table.position} IN (1, 2)`),
		check("employeeEmergencyContact_name_check", sql`char_length(${table.name}) BETWEEN 1 AND 100`),
		check(
			"employeeEmergencyContact_relationship_check",
			sql`char_length(${table.relationship}) BETWEEN 1 AND 50`,
		),
		check(
			"employeeEmergencyContact_phone_number_check",
			sql`char_length(${table.phoneNumber}) <= 30 AND ${table.phoneNumber} ~ '^[0-9 +/()-]*[0-9][0-9 +/()-]*$'`,
		),
	],
);

/**
 * The phone number an employee chooses to give their organization for reaching
 * them outside work channels (#2110). Voluntary: no row means none. Seen and
 * changed like the emergency contacts, and deleted with them.
 */
export const employeePrivatePhoneNumber = pgTable(
	"employee_private_phone_number",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		phoneNumber: text("phone_number").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		primaryKey({
			name: "employeePrivatePhoneNumber_pk",
			columns: [table.organizationId, table.employeeId],
		}),
		foreignKey({
			name: "employeePrivatePhoneNumber_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"employeePrivatePhoneNumber_phone_number_check",
			sql`char_length(${table.phoneNumber}) <= 30 AND ${table.phoneNumber} ~ '^[0-9 +/()-]*[0-9][0-9 +/()-]*$'`,
		),
	],
);
