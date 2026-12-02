import { sql } from "drizzle-orm";
import {
	check,
	date,
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { notificationChannelEnum } from "./enums";
import { equipmentAssignment, equipmentItem } from "./equipment";

/** Delivery evidence, never equipment state. Delete with retained assignment history (#1549). */
export const equipmentReminderDelivery = pgTable(
	"equipment_reminder_delivery",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentId: uuid("assignment_id").notNull(),
		deadline: date("deadline").notNull(),
		timezone: text("timezone").notNull(),
		occasionDate: date("occasion_date").notNull(),
		audience: text("audience", { enum: ["employee", "staff"] }).notNull(),
		recipientUserId: text("recipient_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		channel: notificationChannelEnum("channel").notNull(),
		state: text("state", {
			enum: [
				"pending",
				"attempted",
				"sent",
				"suppressed",
				"obsolete",
				"unavailable",
			],
		})
			.notNull()
			.default("pending"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
		sentAt: timestamp("sent_at", { withTimezone: true }),
	},
	(t) => [
		foreignKey({
			name: "equipment_reminder_assignment_org_fk",
			columns: [t.assignmentId, t.organizationId],
			foreignColumns: [
				equipmentAssignment.id,
				equipmentAssignment.organizationId,
			],
		}).onDelete("cascade"),
		unique("equipment_reminder_occasion_channel_unique").on(
			t.organizationId,
			t.assignmentId,
			t.deadline,
			t.timezone,
			t.occasionDate,
			t.audience,
			t.recipientUserId,
			t.channel,
		),
		check(
			"equipment_reminder_audience_check",
			sql`${t.audience} in ('employee', 'staff')`,
		),
		check(
			"equipment_reminder_state_check",
			sql`${t.state} in ('pending', 'attempted', 'sent', 'suppressed', 'obsolete', 'unavailable')`,
		),
	],
);

/**
 * Nonpersonal item-level delivery ledger for staff usable-until reminders (#2186, ADR 0017).
 * Keyed on the item and its usable-until date rather than an assignment, so personal-history
 * retention cleanup never deletes it and correcting an item's date schedules fresh occasions.
 */
export const equipmentUsableUntilReminderDelivery = pgTable(
	"equipment_usable_until_reminder_delivery",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		itemId: uuid("item_id").notNull(),
		usableUntilDate: date("usable_until_date").notNull(),
		timezone: text("timezone").notNull(),
		occasion: text("occasion", { enum: ["30_days_before", "on_date"] }).notNull(),
		recipientUserId: text("recipient_user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		channel: notificationChannelEnum("channel").notNull(),
		state: text("state", {
			enum: [
				"pending",
				"attempted",
				"sent",
				"suppressed",
				"obsolete",
				"unavailable",
			],
		})
			.notNull()
			.default("pending"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
		sentAt: timestamp("sent_at", { withTimezone: true }),
	},
	(t) => [
		foreignKey({
			name: "equipment_usable_until_reminder_item_org_fk",
			columns: [t.itemId, t.organizationId],
			foreignColumns: [equipmentItem.id, equipmentItem.organizationId],
		}).onDelete("cascade"),
		unique("equipment_usable_until_reminder_occasion_channel_unique").on(
			t.organizationId,
			t.itemId,
			t.usableUntilDate,
			t.timezone,
			t.occasion,
			t.recipientUserId,
			t.channel,
		),
		index("equipment_usable_until_reminder_pending_idx")
			.on(t.organizationId, t.itemId)
			.where(sql`${t.state} = 'pending'`),
		check(
			"equipment_usable_until_reminder_occasion_check",
			sql`${t.occasion} in ('30_days_before', 'on_date')`,
		),
		check(
			"equipment_usable_until_reminder_state_check",
			sql`${t.state} in ('pending', 'attempted', 'sent', 'suppressed', 'obsolete', 'unavailable')`,
		),
	],
);
