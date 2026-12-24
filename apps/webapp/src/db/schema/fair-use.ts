import { sql } from "drizzle-orm";
import { check, date, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "../auth-schema";

/**
 * Active users of the whole installation per UTC day (#2383). Only a total: no
 * user, no organization. See lib/fair-use/notice.ts for which days are kept.
 */
export const fairUseDailyCount = pgTable(
	"fair_use_daily_count",
	{
		day: date("day", { mode: "string" }).primaryKey(),
		activeUsers: integer("active_users").notNull(),
	},
	(table) => [check("fair_use_daily_count_active_users_check", sql`${table.activeUsers} >= 0`)],
);

/** Which platform administrator got the email of which phase, so each is sent once. */
export const fairUseNoticeEmail = pgTable(
	"fair_use_notice_email",
	{
		noticeStartedOn: date("notice_started_on", { mode: "string" }).notNull(),
		phase: text("phase", { enum: ["notification", "grace"] }).notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
	},
	(table) => [
		primaryKey({
			name: "fair_use_notice_email_pk",
			columns: [table.noticeStartedOn, table.phase, table.userId],
		}),
		check("fair_use_notice_email_phase_check", sql`${table.phase} IN ('notification', 'grace')`),
	],
);
