import { sql } from "drizzle-orm";
import {
	check,
	decimal,
	foreignKey,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization } from "../auth-schema";
import { employee } from "./organization";
import { type EarningYearLeavePortion, vacationEarningYearLeave } from "./vacation";

/** Where the leave notice behind a notice-based expiry was given: outside Z8 or through Z8. */
export type LeaveNoticeSource = "external" | "z8";

/**
 * A notice-based expiry (#2084, spec #2057): after the deadline of a leave notice whose
 * opportunity to take leave HR documented, the expiry job debited `expiredDays` of the
 * `coveredDays` that notice covered on one German-protected earning-year row. One per (row,
 * notice), so a notice expires its days once across retries and concurrent runs; the covered days
 * the employee used stay charged under the notice's deadline. Final; migration 0350 refuses
 * updates. A reversal (#2086) adds its own record.
 */
export const vacationLeaveNoticeExpiry = pgTable(
	"vacation_leave_notice_expiry",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		leaveId: uuid("leave_id")
			.notNull()
			.references(() => vacationEarningYearLeave.id, { onDelete: "cascade" }),
		noticeSource: text("notice_source").$type<LeaveNoticeSource>().notNull(),
		/** The external or Z8 leave notice; its own table keeps it final. */
		noticeId: uuid("notice_id").notNull(),
		earningYear: integer("earning_year").notNull(),
		portion: text("portion").$type<EarningYearLeavePortion>().notNull(),
		/** The notice's deadline: its last valid instant in `timezone`. */
		deadline: timestamp("deadline", { withTimezone: true }).notNull(),
		timezone: text("timezone").notNull(),
		/** Days of the row the notice covered with a documented opportunity. */
		coveredDays: decimal("covered_days").notNull(),
		/** The covered days still unused after the deadline, debited from the row. */
		expiredDays: decimal("expired_days").notNull(),
		expiredAt: timestamp("expired_at", { withTimezone: true }).notNull(),
		/** The user id, or `system-automation` for the scheduled job. */
		expiredBy: text("expired_by").notNull(),
	},
	(table) => [
		uniqueIndex("vacation_leave_notice_expiry_notice_idx").on(
			table.leaveId,
			table.noticeSource,
			table.noticeId,
		),
		index("vacation_leave_notice_expiry_employee_idx").on(table.organizationId, table.employeeId),
		index("vacation_leave_notice_expiry_by_notice_idx").on(table.noticeSource, table.noticeId),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_leave_notice_expiry_source_check",
			sql`${table.noticeSource} IN ('external','z8')`,
		),
		check(
			"vacation_leave_notice_expiry_portion_check",
			sql`${table.portion} IN ('all','statutory','extra')`,
		),
		check(
			"vacation_leave_notice_expiry_days_check",
			sql`${table.expiredDays} >= 0 AND ${table.expiredDays} <= ${table.coveredDays}`,
		),
	],
);
