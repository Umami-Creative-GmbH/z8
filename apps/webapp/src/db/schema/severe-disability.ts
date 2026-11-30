import { sql } from "drizzle-orm";
import {
	check,
	date,
	decimal,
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
import { vacationAllowance, vacationCarryoverTransfer } from "./vacation";

/*
 * Not re-exported from the schema barrel (`./index.ts`), like the emergency
 * contacts tables, so the relational `db.query` type stays below TypeScript's
 * instantiation depth. drizzle.config.ts lists it for `db:push`. Only the
 * severe disability module (`lib/absences/severe-disability`) reads or writes it;
 * the vacation balance also reads restored differences (`restored-leave-store.ts`, #2141).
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

/**
 * The additional leave a committed leave year counted (#2141): written with the year-end carryover
 * transfer that commits the year, in the same transaction, only when the year counted any. A
 * committed year keeps this amount however its records change later (Absences ADR 0005); a record
 * entered or changed afterwards only raises a historical difference for HR review
 * (`severeDisabilityLeaveReview`). No row for a committed year means it counted none.
 *
 * Migration: 0368_severe_disability_retroactive_review.sql.
 */
export const severeDisabilityCommittedLeave = pgTable(
	"severe_disability_committed_leave",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		year: integer("year").notNull(),
		transferId: uuid("transfer_id")
			.notNull()
			.references(() => vacationCarryoverTransfer.id, { onDelete: "cascade" }),
		days: decimal("days").notNull(),
		rule: text("rule").$type<"status_all_year" | "status_part_year">().notNull(),
		/** The German-designated policy the days were earned under. */
		earningPolicyId: uuid("earning_policy_id").references(() => vacationAllowance.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("severe_disability_committed_leave_year_idx").on(
			table.organizationId,
			table.employeeId,
			table.year,
		),
		foreignKey({
			name: "severe_disability_committed_leave_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("severe_disability_committed_leave_days_check", sql`${table.days} > 0`),
		check(
			"severe_disability_committed_leave_rule_check",
			sql`${table.rule} IN ('status_all_year','status_part_year')`,
		),
	],
);

export type SevereDisabilityLeaveDecision = "restored" | "not_restored";

/**
 * Why HR makes no restoration: one of a fixed list of non-medical reasons, never free text.
 * Labels live with the review UI.
 */
export const SEVERE_DISABILITY_NOT_RESTORED_REASONS = [
	"granted_outside_z8",
	"status_not_confirmed",
	"earlier_entry_corrected",
] as const;
export type SevereDisabilityNotRestoredReason =
	(typeof SEVERE_DISABILITY_NOT_RESTORED_REASONS)[number];

/**
 * HR's final decision on one historical difference of a committed leave year (#2141): the
 * additional leave the records now derive for the year beyond what it was committed with and what
 * earlier decisions covered. `restored`: the difference counts as leave of `earningYear`, under
 * `earningPolicyId`, in `restoredIntoYear`, without a deadline. `not_restored`: HR documented why.
 *
 * `reviewedThroughDays` is the year's committed days plus every decided difference through this
 * one, so one difference is decided once: a second decision of the same difference has the same
 * value and the unique index refuses it. An update trigger refuses changes.
 *
 * Migration: 0368_severe_disability_retroactive_review.sql.
 */
export const severeDisabilityLeaveReview = pgTable(
	"severe_disability_leave_review",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		earningYear: integer("earning_year").notNull(),
		earningPolicyId: uuid("earning_policy_id").references(() => vacationAllowance.id, {
			onDelete: "set null",
		}),
		committedDays: decimal("committed_days").notNull(),
		derivedDays: decimal("derived_days").notNull(),
		differenceDays: decimal("difference_days").notNull(),
		reviewedThroughDays: decimal("reviewed_through_days").notNull(),
		decision: text("decision").$type<SevereDisabilityLeaveDecision>().notNull(),
		restoredDays: decimal("restored_days").default("0").notNull(),
		restoredIntoYear: integer("restored_into_year"),
		/** Why no restoration is made: required then, null on a restoration; never audited. */
		reasonCode: text("reason_code").$type<SevereDisabilityNotRestoredReason>(),
		decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
		decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("severe_disability_leave_review_difference_idx").on(
			table.organizationId,
			table.employeeId,
			table.earningYear,
			table.reviewedThroughDays,
		),
		index("severe_disability_leave_review_restored_idx").on(
			table.organizationId,
			table.employeeId,
			table.restoredIntoYear,
		),
		foreignKey({
			name: "severe_disability_leave_review_employee_fk",
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("severe_disability_leave_review_difference_check", sql`${table.differenceDays} > 0`),
		check(
			"severe_disability_leave_review_decision_check",
			sql`${table.decision} IN ('restored','not_restored')`,
		),
		check(
			"severe_disability_leave_review_reason_code_check",
			sql`${table.reasonCode} IS NULL OR ${table.reasonCode} IN ('granted_outside_z8','status_not_confirmed','earlier_entry_corrected')`,
		),
		check(
			"severe_disability_leave_review_outcome_check",
			sql`(${table.decision} = 'restored' AND ${table.restoredDays} = ${table.differenceDays} AND ${table.restoredIntoYear} > ${table.earningYear} AND ${table.reasonCode} IS NULL) OR (${table.decision} = 'not_restored' AND ${table.restoredDays} = 0 AND ${table.restoredIntoYear} IS NULL AND ${table.reasonCode} IS NOT NULL)`,
		),
	],
);
