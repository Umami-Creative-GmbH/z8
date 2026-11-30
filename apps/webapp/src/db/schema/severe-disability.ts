import { sql } from "drizzle-orm";
import {
	check,
	date,
	foreignKey,
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { employee } from "./organization";
import { currentTimestamp } from "./timestamp";

/*
 * Not re-exported from the schema barrel (`./index.ts`), like the emergency
 * contacts tables, so the relational `db.query` type stays below TypeScript's
 * instantiation depth. drizzle.config.ts lists it for `db:push`. Only the
 * severe disability module (`lib/absences/severe-disability`) reads or writes it.
 *
 * Migration: 0365_employee_severe_disability_period.sql. The overlap exclusion
 * lives only there; `db:install-statutory-foundation` (run by `db:push`)
 * re-applies it to a pushed table.
 */

/**
 * One period in which an employee's recognised severe disability (§ 208 SGB IX,
 * #2138, spec #2062) applies in one organization: from `validFrom` through
 * `validUntil`, the last eligible day; open-ended while `validUntil` is null.
 * One employee's periods never overlap. Deliberately nothing else: no degree of
 * disability, diagnosis, document or note. Equal status (Gleichstellung) is not
 * recorded here.
 */
export const employeeSevereDisabilityPeriod = pgTable(
	"employee_severe_disability_period",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		validFrom: date("valid_from", { mode: "string" }).notNull(),
		/** The last eligible day; null while the status has no known end. */
		validUntil: date("valid_until", { mode: "string" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		index("employeeSevereDisabilityPeriod_org_employee_idx").on(
			table.organizationId,
			table.employeeId,
		),
		foreignKey({
			name: "employeeSevereDisabilityPeriod_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"employeeSevereDisabilityPeriod_dates_check",
			sql`${table.validUntil} IS NULL OR ${table.validUntil} >= ${table.validFrom}`,
		),
	],
);

/**
 * The days of additional leave for severe disability that HR states an employee's custom
 * allowance or manual adjustments of one leave year already include (#2140, spec #2062), so the
 * derived § 208 leave is not granted twice. No row means 0; only a stated amount counts, never a
 * matching number of days elsewhere. Read and written only by the severe disability module, under
 * the severe disability permission. Migration: 0367_employee_severe_disability_already_granted.sql.
 */
export const employeeSevereDisabilityAlreadyGranted = pgTable(
	"employee_severe_disability_already_granted",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** The calendar leave year. */
		leaveYear: integer("leave_year").notNull(),
		/** Days already granted, above 0; stating 0 removes the row. */
		days: numeric("days", { precision: 5, scale: 2 }).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
	},
	(table) => [
		uniqueIndex("employeeSevereDisabilityAlreadyGranted_org_employee_year_idx").on(
			table.organizationId,
			table.employeeId,
			table.leaveYear,
		),
		foreignKey({
			name: "employeeSevereDisabilityAlreadyGranted_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("employeeSevereDisabilityAlreadyGranted_days_check", sql`${table.days} > 0`),
		check(
			"employeeSevereDisabilityAlreadyGranted_year_check",
			sql`${table.leaveYear} BETWEEN 1900 AND 9999`,
		),
	],
);
