import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { employee } from "./organization";

/**
 * HR's finding on an employee's incapacity during one leave year:
 * - `continuous`: unable to work throughout the leave year and through the deadline 15 months after
 *   it ended; the German 15-month rule then lets the year's unused days lapse at that deadline.
 * - `partly_worked`: the employee worked part of the year; the days stay outstanding.
 * - `evidence_gap`: the evidence of incapacity has a gap; the days stay outstanding.
 */
export type ContinuousIncapacityFinding = "continuous" | "partly_worked" | "evidence_gap";

/**
 * Continuous incapacity for leave expiry (#2085, spec #2057): HR's review of whether an employee
 * was continuously unable to work through a leave year and its 15-month deadline. Final; migration
 * 0351 refuses updates. A year may collect several findings until one confirms continuous
 * incapacity, which is unique per employee and leave year and ends the review.
 */
export const vacationContinuousIncapacityReview = pgTable(
	"vacation_continuous_incapacity_review",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** The leave (earning) year reviewed. */
		leaveYear: integer("leave_year").notNull(),
		finding: text("finding").$type<ContinuousIncapacityFinding>().notNull(),
		/** HR confirms incapacity throughout the leave year. Always true when continuous. */
		incapableThroughoutLeaveYear: boolean("incapable_throughout_leave_year").notNull(),
		/** HR confirms incapacity through the 15-month deadline. Always true when continuous. */
		incapableThroughDeadline: boolean("incapable_through_deadline").notNull(),
		/** The evidence HR relied on, such as the certificates of incapacity and their dates. */
		basis: text("basis").notNull(),
		/** 15 months after the leave year ended: last valid instant of 31 March, in `timezone`. */
		deadline: timestamp("deadline", { withTimezone: true }).notNull(),
		timezone: text("timezone").notNull(),
		reviewedBy: text("reviewed_by").references(() => user.id, { onDelete: "set null" }),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("vacation_continuous_incapacity_review_employee_idx").on(
			table.organizationId,
			table.employeeId,
			table.leaveYear,
		),
		uniqueIndex("vacation_continuous_incapacity_review_confirmed_idx")
			.on(table.employeeId, table.leaveYear)
			.where(sql`${table.finding} = 'continuous'`),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_continuous_incapacity_review_finding_check",
			sql`${table.finding} IN ('continuous','partly_worked','evidence_gap')`,
		),
		check(
			"vacation_continuous_incapacity_review_confirmed_check",
			sql`${table.finding} <> 'continuous' OR (${table.incapableThroughoutLeaveYear} AND ${table.incapableThroughDeadline} AND ${table.reviewedAt} > ${table.deadline})`,
		),
		check(
			"vacation_continuous_incapacity_review_basis_check",
			sql`length(btrim(${table.basis})) > 0`,
		),
	],
);
