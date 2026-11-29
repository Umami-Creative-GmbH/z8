import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	decimal,
	foreignKey,
	index,
	integer,
	type PgTableExtraConfigValue,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { employee } from "./organization";

/** How an external leave notice reached the employee. */
export type ExternalLeaveNoticeDeliveryMethod = "in_person" | "letter" | "email" | "other";

/**
 * An external leave notice (#2082, spec #2057): HR's dated attestation that the employee was given
 * a notice outside Z8 that asked them to take `days` of leave year `leaveYear` by `deadline` and
 * warned that unused days could lapse. Final; migration 0347 refuses updates.
 */
export const vacationExternalLeaveNotice = pgTable(
	"vacation_external_leave_notice",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		leaveYear: integer("leave_year").notNull(),
		/** The days the notice asked the employee to take; the most it can ever cover. */
		days: decimal("days").notNull(),
		/** Organization-local date the notice was given. */
		deliveredOn: date("delivered_on").notNull(),
		deliveryMethod: text("delivery_method").$type<ExternalLeaveNoticeDeliveryMethod>().notNull(),
		/** How exactly it was given; required for `other`. */
		deliveryDetails: text("delivery_details"),
		/** The deadline the notice stated: its last valid instant in `timezone`. */
		deadline: timestamp("deadline", { withTimezone: true }).notNull(),
		timezone: text("timezone").notNull(),
		/** HR confirms the notice asked the employee to take the days. Always true. */
		requestedToTakeLeave: boolean("requested_to_take_leave").notNull(),
		/** HR confirms the notice warned that unused days could lapse. Always true. */
		warnedOfLapse: boolean("warned_of_lapse").notNull(),
		/** Optional: where supporting documents, such as the signed notice, are kept. */
		supportingDocuments: text("supporting_documents"),
		attestedBy: text("attested_by").references(() => user.id, { onDelete: "set null" }),
		attestedAt: timestamp("attested_at", { withTimezone: true }).defaultNow().notNull(),
		/** The correction (#2086) this notice gives as the corrected notice; set when recorded. */
		correctionId: uuid("correction_id"),
	},
	(table): PgTableExtraConfigValue[] => [
		uniqueIndex("vacation_external_leave_notice_org_id_idx").on(table.id, table.organizationId),
		foreignKey({
			name: "vacation_external_leave_notice_correction_fk",
			columns: [table.correctionId, table.organizationId],
			foreignColumns: [
				vacationLeaveNoticeCorrection.id,
				vacationLeaveNoticeCorrection.organizationId,
			],
		}).onDelete("cascade"),
		index("vacation_external_leave_notice_employee_idx").on(
			table.organizationId,
			table.employeeId,
			table.leaveYear,
		),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("vacation_external_leave_notice_days_check", sql`${table.days} > 0`),
		check(
			"vacation_external_leave_notice_delivery_method_check",
			sql`${table.deliveryMethod} IN ('in_person','letter','email','other')`,
		),
		check(
			"vacation_external_leave_notice_requested_to_take_leave_check",
			sql`${table.requestedToTakeLeave}`,
		),
		check("vacation_external_leave_notice_warned_of_lapse_check", sql`${table.warnedOfLapse}`),
		check(
			"vacation_external_leave_notice_details_check",
			sql`${table.deliveryMethod} <> 'other' OR length(btrim(coalesce(${table.deliveryDetails}, ''))) > 0`,
		),
		check(
			"vacation_external_leave_notice_year_check",
			sql`${table.leaveYear} <= extract(year FROM ${table.deliveredOn})`,
		),
	],
);

/**
 * Where a Z8 leave notice's delivery stands. Only `delivered` (the email transport accepted the
 * message) establishes notice; `queued` (claimed, no outcome yet), `failed` and `unknown` (the
 * outcome was ambiguous) never do, and none of them is sent again automatically.
 */
export type Z8LeaveNoticeDeliveryState =
	| "prepared"
	| "discarded"
	| "queued"
	| "delivered"
	| "failed"
	| "unknown";

/**
 * A Z8 leave notice (#2083, spec #2057): the employee-specific notice Z8 prepared for one leave
 * year, with the deadline and its basis HR confirmed, kept exactly as sent (subject, text, HTML,
 * language, address), and its delivery. Content is final; delivery only moves forward and the
 * employee's acknowledgement is optional (migration 0350).
 */
export const vacationZ8LeaveNotice = pgTable(
	"vacation_z8_leave_notice",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		leaveYear: integer("leave_year").notNull(),
		/** The outstanding days of the leave year the notice asks the employee to take. */
		days: decimal("days").notNull(),
		/** The deadline HR confirmed: its last valid instant in `timezone`. */
		deadline: timestamp("deadline", { withTimezone: true }).notNull(),
		timezone: text("timezone").notNull(),
		/** The organization-local deadline Z8 proposed. */
		proposedDeadline: date("proposed_deadline").notNull(),
		/** HR's basis for the deadline. */
		deadlineBasis: text("deadline_basis").notNull(),
		recipientEmail: text("recipient_email").notNull(),
		/** The recipient language the notice is written in. */
		locale: text("locale").notNull(),
		subject: text("subject").notNull(),
		bodyText: text("body_text").notNull(),
		bodyHtml: text("body_html").notNull(),
		preparedBy: text("prepared_by").references(() => user.id, { onDelete: "set null" }),
		preparedAt: timestamp("prepared_at", { withTimezone: true }).notNull(),
		deliveryState: text("delivery_state")
			.$type<Z8LeaveNoticeDeliveryState>()
			.default("prepared")
			.notNull(),
		/** Why delivery failed, e.g. `transport_rejected` or `email_unavailable`. */
		deliveryFailure: text("delivery_failure"),
		sentBy: text("sent_by").references(() => user.id, { onDelete: "set null" }),
		queuedAt: timestamp("queued_at", { withTimezone: true }),
		/** Confirmed delivery: when the email transport accepted the notice. */
		deliveredAt: timestamp("delivered_at", { withTimezone: true }),
		messageId: text("message_id"),
		discardedBy: text("discarded_by").references(() => user.id, { onDelete: "set null" }),
		discardedAt: timestamp("discarded_at", { withTimezone: true }),
		/** The employee's optional acknowledgement; never needed to establish notice. */
		acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
		/** The correction (#2086) this notice gives as the corrected notice; set when prepared. */
		correctionId: uuid("correction_id"),
	},
	(table): PgTableExtraConfigValue[] => [
		uniqueIndex("vacation_z8_leave_notice_org_id_idx").on(table.id, table.organizationId),
		foreignKey({
			name: "vacation_z8_leave_notice_correction_fk",
			columns: [table.correctionId, table.organizationId],
			foreignColumns: [
				vacationLeaveNoticeCorrection.id,
				vacationLeaveNoticeCorrection.organizationId,
			],
		}).onDelete("cascade"),
		index("vacation_z8_leave_notice_employee_idx").on(
			table.organizationId,
			table.employeeId,
			table.leaveYear,
		),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check("vacation_z8_leave_notice_days_check", sql`${table.days} > 0`),
		check(
			"vacation_z8_leave_notice_delivery_state_check",
			sql`${table.deliveryState} IN ('prepared','discarded','queued','delivered','failed','unknown')`,
		),
		check(
			"vacation_z8_leave_notice_deadline_basis_check",
			sql`length(btrim(${table.deadlineBasis})) > 0`,
		),
		check(
			"vacation_z8_leave_notice_delivered_check",
			sql`(${table.deliveryState} = 'delivered') = (${table.deliveredAt} IS NOT NULL)`,
		),
		check(
			"vacation_z8_leave_notice_queued_check",
			sql`${table.deliveryState} IN ('prepared','discarded') OR ${table.queuedAt} IS NOT NULL`,
		),
		check(
			"vacation_z8_leave_notice_discarded_check",
			sql`(${table.deliveryState} = 'discarded') = (${table.discardedAt} IS NOT NULL)`,
		),
		check(
			"vacation_z8_leave_notice_acknowledged_check",
			sql`${table.acknowledgedAt} IS NULL OR ${table.deliveryState} = 'delivered'`,
		),
	],
);

/**
 * HR's documented finding that the employee had a real opportunity to take the days a leave notice
 * covers before its deadline (#2082). One per notice, external or delivered Z8 notice (#2083);
 * final.
 */
export const vacationLeaveOpportunityAssessment = pgTable(
	"vacation_leave_opportunity_assessment",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		/** Exactly one of `externalNoticeId` and `z8NoticeId` is set. */
		externalNoticeId: uuid("external_notice_id"),
		z8NoticeId: uuid("z8_notice_id"),
		basis: text("basis").notNull(),
		assessedBy: text("assessed_by").references(() => user.id, { onDelete: "set null" }),
		assessedAt: timestamp("assessed_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("vacation_leave_opportunity_assessment_notice_idx").on(table.externalNoticeId),
		foreignKey({
			columns: [table.externalNoticeId, table.organizationId],
			foreignColumns: [vacationExternalLeaveNotice.id, vacationExternalLeaveNotice.organizationId],
		}).onDelete("cascade"),
		uniqueIndex("vacation_leave_opportunity_assessment_z8_notice_idx").on(table.z8NoticeId),
		foreignKey({
			name: "vacation_leave_opportunity_assessment_z8_notice_fk",
			columns: [table.z8NoticeId, table.organizationId],
			foreignColumns: [vacationZ8LeaveNotice.id, vacationZ8LeaveNotice.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_leave_opportunity_assessment_one_notice_check",
			sql`num_nonnulls(${table.externalNoticeId}, ${table.z8NoticeId}) = 1`,
		),
		check(
			"vacation_leave_opportunity_assessment_basis_check",
			sql`length(btrim(${table.basis})) > 0`,
		),
	],
);

/**
 * HR's confirmation (#2086, spec #2057) that a delivered leave notice, external or Z8, stated the
 * wrong deadline. The notice itself stays as it was given; expiry under it is suspended for good.
 * `correctedDeadline` is the deadline HR confirmed instead: a corrected notice (`correctionId` on
 * the notice) must state it, and only its own opportunity assessment lets the days lapse again. If
 * the incorrect notice had already expired days, the correction restored them
 * (`vacationLeaveNoticeExpiryReversal`). One per notice; final (migration 0353).
 */
export const vacationLeaveNoticeCorrection = pgTable(
	"vacation_leave_notice_correction",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** Exactly one of `externalNoticeId` and `z8NoticeId` is set: the incorrect notice. */
		externalNoticeId: uuid("external_notice_id"),
		z8NoticeId: uuid("z8_notice_id"),
		leaveYear: integer("leave_year").notNull(),
		/** The incorrect notice's deadline, as it stated it. */
		originalDeadline: timestamp("original_deadline", { withTimezone: true }).notNull(),
		/** The deadline HR confirmed instead: its last valid instant in `timezone`. */
		correctedDeadline: timestamp("corrected_deadline", { withTimezone: true }).notNull(),
		timezone: text("timezone").notNull(),
		/** Why the original deadline was wrong and the corrected one applies. */
		basis: text("basis").notNull(),
		confirmedBy: text("confirmed_by").references(() => user.id, { onDelete: "set null" }),
		confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull(),
	},
	(table): PgTableExtraConfigValue[] => [
		uniqueIndex("vacation_leave_notice_correction_org_id_idx").on(table.id, table.organizationId),
		uniqueIndex("vacation_leave_notice_correction_external_idx").on(table.externalNoticeId),
		uniqueIndex("vacation_leave_notice_correction_z8_idx").on(table.z8NoticeId),
		index("vacation_leave_notice_correction_employee_idx").on(
			table.organizationId,
			table.employeeId,
		),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "vacation_leave_notice_correction_external_fk",
			columns: [table.externalNoticeId, table.organizationId],
			foreignColumns: [vacationExternalLeaveNotice.id, vacationExternalLeaveNotice.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: "vacation_leave_notice_correction_z8_fk",
			columns: [table.z8NoticeId, table.organizationId],
			foreignColumns: [vacationZ8LeaveNotice.id, vacationZ8LeaveNotice.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_leave_notice_correction_one_notice_check",
			sql`num_nonnulls(${table.externalNoticeId}, ${table.z8NoticeId}) = 1`,
		),
		check("vacation_leave_notice_correction_basis_check", sql`length(btrim(${table.basis})) > 0`),
		check(
			"vacation_leave_notice_correction_deadline_check",
			sql`${table.correctedDeadline} <> ${table.originalDeadline}`,
		),
	],
);
