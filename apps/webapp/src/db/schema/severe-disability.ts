import { sql } from "drizzle-orm";
import {
	check,
	date,
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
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
 * Migration: 0366_employee_severe_disability_period.sql. The overlap exclusion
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
