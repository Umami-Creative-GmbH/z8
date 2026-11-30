import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	date,
	foreignKey,
	index,
	integer,
	serial,
	pgTable,
	text,
	time,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "../auth-schema";
import { employeeEmploymentPeriod } from "./employee-lifecycle";
import {
	type MaternityEveningEndingKind,
	type MaternityProtectionRecordKind,
	type MaternityWillingnessEventKind,
	type MaternityWillingnessProvenance,
	type MaternityWorkBanKind,
	maternityEveningEndingKinds,
	maternityProtectionRecordKinds,
	maternityWillingnessEventKinds,
	maternityWillingnessProvenances,
} from "@/lib/statutory/maternity/protection-record-kinds";
import { employee } from "./organization";

// German statutory foundation (#1988, spec #1934). Migration: 0333_statutory_foundation.sql.
// Constraint and foreign-key names match the migration so `drizzle-kit push` keeps them. What
// lives in SQL only (baseline seed, guard triggers, `btree_gist`, the overlap exclusions on
// `statutory_threshold`, study periods and apprentice releases) is re-applied after push by
// `pnpm run db:install-statutory-foundation`, which `db:push` runs.

export const employeeStatutoryOffsetKinds = [
	"external_minijob_monthly_earnings",
	"prior_short_term_work_days",
	"prior_short_term_months",
	"prior_working_student_over_20h_weeks",
] as const;
export type EmployeeStatutoryOffsetKind = (typeof employeeStatutoryOffsetKinds)[number];

export const employeeStudyPeriodKinds = ["lecture_free"] as const;
export type EmployeeStudyPeriodKind = (typeof employeeStudyPeriodKinds)[number];

export const apprenticeReleaseKinds = [
	"vocational_school_day",
	"vocational_school_block_week",
	"exam_day",
	"pre_exam_day",
] as const;
export type ApprenticeReleaseKind = (typeof apprenticeReleaseKinds)[number];

function textIn(column: string, values: readonly string[]) {
	return sql.raw(`"${column}" IN (${values.map((value) => `'${value}'`).join(", ")})`);
}

/** A voided record needs who voided it and why. */
const voidCheckSql = sql`("voided_at" IS NULL) = ("voided_by" IS NULL) AND ("voided_at" IS NULL OR length(btrim(coalesce("void_reason", ''))) > 0)`;

/** Org-admin statutory warning tiers and the optional JArbSchG shift-publish block. No row = defaults. */
export const organizationStatutoryPreference = pgTable(
	"organization_statutory_preference",
	{
		organizationId: text("organization_id").primaryKey(),
		warningThresholdPercent: integer("warning_threshold_percent").default(80).notNull(),
		criticalThresholdPercent: integer("critical_threshold_percent").default(95).notNull(),
		blockJarbschgShiftPublish: boolean("block_jarbschg_shift_publish").default(false).notNull(),
		/**
		 * #2022, migration 0337: judge External Contractor days of minors under JArbSchG like
		 * employee days. Off: each minor contractor engagement is flagged for review instead.
		 */
		applyJarbschgToMinorContractors: boolean("apply_jarbschg_to_minor_contractors")
			.default(false)
			.notNull(),
		/**
		 * Working-student weekday daytime band (#2017, migration 0336), minutes after local midnight:
		 * `[start, end)`, whole quarter hours, 0 ≤ start < end ≤ 1440. Default 06:00–18:00.
		 */
		workingStudentDaytimeStartMinute: integer("working_student_daytime_start_minute")
			.default(360)
			.notNull(),
		workingStudentDaytimeEndMinute: integer("working_student_daytime_end_minute")
			.default(1080)
			.notNull(),
		/**
		 * § 7 ArbZG averaging deviation (#2130, migration 0368): the collective or works agreement and
		 * its enabling clause, and the averaging windows it sets in whole weeks (1..52) for the standard
		 * rule and for night workers. All three null: no deviation, the statutory baselines apply.
		 */
		arbzgDeviationAgreementReference: text("arbzg_deviation_agreement_reference"),
		arbzgDeviationStandardWindowWeeks: integer("arbzg_deviation_standard_window_weeks"),
		arbzgDeviationNightWorkerWindowWeeks: integer("arbzg_deviation_night_worker_window_weeks"),
		updatedBy: text("updated_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		foreignKey({
			name: "organization_statutory_preference_organization_fk",
			columns: [table.organizationId],
			foreignColumns: [organization.id],
		}).onDelete("cascade"),
		foreignKey({
			name: "organization_statutory_preference_updated_by_fk",
			columns: [table.updatedBy],
			foreignColumns: [user.id],
		}).onDelete("set null"),
		check(
			"organization_statutory_preference_percent_check",
			sql`"warning_threshold_percent" BETWEEN 1 AND 100 AND "critical_threshold_percent" BETWEEN 1 AND 100 AND "warning_threshold_percent" < "critical_threshold_percent"`,
		),
		check(
			"organization_statutory_preference_daytime_band_check",
			sql`"working_student_daytime_start_minute" >= 0 AND "working_student_daytime_end_minute" <= 1440 AND "working_student_daytime_start_minute" < "working_student_daytime_end_minute" AND "working_student_daytime_start_minute" % 15 = 0 AND "working_student_daytime_end_minute" % 15 = 0`,
		),
		// The character class is what JavaScript's trim() strips (PostgreSQL's btrim strips only spaces).
		check(
			"organization_statutory_preference_arbzg_deviation_check",
			sql`("arbzg_deviation_agreement_reference" IS NULL AND "arbzg_deviation_standard_window_weeks" IS NULL AND "arbzg_deviation_night_worker_window_weeks" IS NULL) OR ("arbzg_deviation_agreement_reference" IS NOT NULL AND "arbzg_deviation_standard_window_weeks" IS NOT NULL AND "arbzg_deviation_night_worker_window_weeks" IS NOT NULL AND "arbzg_deviation_agreement_reference" ~ '[^\\t\\n\\v\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]' AND length(btrim("arbzg_deviation_agreement_reference")) <= 500 AND "arbzg_deviation_standard_window_weeks" BETWEEN 1 AND 52 AND "arbzg_deviation_night_worker_window_weeks" BETWEEN 1 AND 52)`,
		),
	],
);

const contextColumns = {
	id: uuid("id").defaultRandom().primaryKey(),
	organizationId: text("organization_id").notNull(),
	employeeId: uuid("employee_id").notNull(),
};

const auditColumns = {
	createdBy: text("created_by").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	voidedAt: timestamp("voided_at", { withTimezone: true }),
	voidedBy: text("voided_by"),
	voidReason: text("void_reason"),
};

/** The four foreign keys every per-employee statutory context table has, named as in SQL. */
function contextForeignKeys(
	prefix: string,
	table: {
		organizationId: AnyPgColumn;
		employeeId: AnyPgColumn;
		createdBy: AnyPgColumn;
		voidedBy: AnyPgColumn;
	},
) {
	return [
		foreignKey({
			name: `${prefix}_organization_fk`,
			columns: [table.organizationId],
			foreignColumns: [organization.id],
		}).onDelete("cascade"),
		foreignKey({
			name: `${prefix}_employee_fk`,
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		foreignKey({
			name: `${prefix}_created_by_fk`,
			columns: [table.createdBy],
			foreignColumns: [user.id],
		}),
		foreignKey({
			name: `${prefix}_voided_by_fk`,
			columns: [table.voidedBy],
			foreignColumns: [user.id],
		}),
	];
}

/**
 * External / prior-employment statutory offsets. `valid_until_date` is exclusive.
 * - `external_minijob_monthly_earnings`: `amount_cents` + `currency` for every calendar month in
 *   `[valid_from_date, valid_until_date)`; both dates are the first of a month, so a month either
 *   counts in full or not at all.
 * - `prior_short_term_*`: `count_value` for exactly one calendar year (Jan 1 .. next Jan 1).
 * - `prior_working_student_over_20h_weeks`: `count_value` consecutive Monday–Sunday weeks above
 *   20 h, starting on the Monday `valid_from_date` (`valid_until_date` = start + 7 × count), so a
 *   rolling 12-month window can age each week out exactly.
 */
export const employeeStatutoryOffset = pgTable(
	"employee_statutory_offset",
	{
		...contextColumns,
		offsetKind: text("offset_kind").$type<EmployeeStatutoryOffsetKind>().notNull(),
		validFromDate: date("valid_from_date", { mode: "string" }).notNull(),
		validUntilDate: date("valid_until_date", { mode: "string" }),
		amountCents: integer("amount_cents"),
		currency: text("currency"),
		countValue: integer("count_value"),
		sourceEmployer: text("source_employer"),
		note: text("note").notNull(),
		...auditColumns,
	},
	(table) => [
		index("employeeStatutoryOffset_lookup_idx").on(
			table.organizationId,
			table.employeeId,
			table.offsetKind,
			table.validFromDate,
		),
		...contextForeignKeys("employee_statutory_offset", table),
		check(
			"employee_statutory_offset_kind_check",
			textIn("offset_kind", employeeStatutoryOffsetKinds),
		),
		check(
			"employee_statutory_offset_date_range_check",
			sql`"valid_until_date" IS NULL OR "valid_until_date" > "valid_from_date"`,
		),
		check("employee_statutory_offset_note_check", sql`length(btrim("note")) > 0`),
		check("employee_statutory_offset_void_check", voidCheckSql),
		// coalesce: a CHECK that evaluates to NULL passes, so a missing count or end date must fail.
		check(
			"employee_statutory_offset_value_check",
			sql`coalesce(CASE "offset_kind"
				WHEN 'external_minijob_monthly_earnings' THEN
					"amount_cents" IS NOT NULL AND "amount_cents" >= 0
					AND "currency" IS NOT NULL AND "count_value" IS NULL
					AND extract(day FROM "valid_from_date") = 1
					AND ("valid_until_date" IS NULL OR extract(day FROM "valid_until_date") = 1)
				WHEN 'prior_short_term_work_days' THEN
					"count_value" BETWEEN 0 AND 366 AND "amount_cents" IS NULL
					AND date_trunc('year', "valid_from_date")::date = "valid_from_date"
					AND "valid_until_date" = ("valid_from_date" + interval '1 year')::date
				WHEN 'prior_short_term_months' THEN
					"count_value" BETWEEN 0 AND 12 AND "amount_cents" IS NULL
					AND date_trunc('year', "valid_from_date")::date = "valid_from_date"
					AND "valid_until_date" = ("valid_from_date" + interval '1 year')::date
				WHEN 'prior_working_student_over_20h_weeks' THEN
					"count_value" BETWEEN 1 AND 53 AND "amount_cents" IS NULL
					AND "valid_until_date" IS NOT NULL
					AND extract(isodow FROM "valid_from_date") = 1
					AND "valid_until_date" - "valid_from_date" = 7 * "count_value"
				ELSE false
			END, false)`,
		),
	],
);

/** Working-student lecture-free (semester break) intervals; `ends_on` is inclusive. */
export const employeeStudyPeriod = pgTable(
	"employee_study_period",
	{
		...contextColumns,
		periodKind: text("period_kind")
			.$type<EmployeeStudyPeriodKind>()
			.default("lecture_free")
			.notNull(),
		startsOn: date("starts_on", { mode: "string" }).notNull(),
		endsOn: date("ends_on", { mode: "string" }).notNull(),
		note: text("note"),
		...auditColumns,
	},
	(table) => [
		...contextForeignKeys("employee_study_period", table),
		check("employee_study_period_kind_check", textIn("period_kind", employeeStudyPeriodKinds)),
		check("employee_study_period_date_range_check", sql`"ends_on" >= "starts_on"`),
		check("employee_study_period_void_check", voidCheckSql),
	],
);

/** Apprentice vocational-school and exam release records (BBiG § 15 / JArbSchG § 9); `ends_on` inclusive. */
export const employeeApprenticeRelease = pgTable(
	"employee_apprentice_release",
	{
		...contextColumns,
		releaseKind: text("release_kind").$type<ApprenticeReleaseKind>().notNull(),
		startsOn: date("starts_on", { mode: "string" }).notNull(),
		endsOn: date("ends_on", { mode: "string" }).notNull(),
		/** School lessons on a vocational-school day (> 5 lessons credits a full day). */
		lessonCount: integer("lesson_count"),
		/**
		 * Planned school minutes per week of a block-release record (>= 25 h across >= 5 days), or
		 * an exam's participation time including breaks.
		 */
		schoolMinutes: integer("school_minutes"),
		/** When an exam starts (local wall time); with it, the exam day credits only its time. */
		examStartTime: time("exam_start_time"),
		/**
		 * When a short school day's lessons start and end (local wall time): shifts during them, and
		 * before lessons starting before 09:00, conflict with the release (§ 9 Abs. 1 JArbSchG,
		 * § 15 Abs. 1 BBiG). Its `school_minutes` hold the school time between them.
		 */
		schoolStartTime: time("school_start_time"),
		schoolEndTime: time("school_end_time"),
		/** On a pre-exam day: the exam it was released for. Voiding the exam voids it. */
		examReleaseId: uuid("exam_release_id"),
		/**
		 * On a release voided to make room for another (a school day for a pre-exam day, a pre-exam
		 * day for a full block day): that release. Voiding it restores this one, when its days are
		 * still free.
		 */
		supersededByReleaseId: uuid("superseded_by_release_id"),
		note: text("note"),
		...auditColumns,
	},
	(table) => [
		...contextForeignKeys("employee_apprentice_release", table),
		foreignKey({
			name: "employee_apprentice_release_exam_release_fk",
			columns: [table.examReleaseId],
			foreignColumns: [table.id],
		}),
		check(
			"employee_apprentice_release_exam_link_check",
			sql`"exam_release_id" IS NULL OR "release_kind" <> 'exam_day'`,
		),
		foreignKey({
			name: "employee_apprentice_release_superseded_by_fk",
			columns: [table.supersededByReleaseId],
			foreignColumns: [table.id],
		}),
		check(
			"employee_apprentice_release_superseded_check",
			sql`"superseded_by_release_id" IS NULL OR "voided_at" IS NOT NULL`,
		),
		check(
			"employee_apprentice_release_school_time_check",
			sql`("school_start_time" IS NULL AND "school_end_time" IS NULL) OR ("release_kind" = 'vocational_school_day' AND "school_start_time" IS NOT NULL AND "school_end_time" IS NOT NULL AND "school_end_time" > "school_start_time" AND "school_minutes" IS NOT NULL)`,
		),
		check("employee_apprentice_release_kind_check", textIn("release_kind", apprenticeReleaseKinds)),
		check("employee_apprentice_release_date_range_check", sql`"ends_on" >= "starts_on"`),
		check(
			"employee_apprentice_release_single_day_check",
			sql`"release_kind" = 'vocational_school_block_week' OR "ends_on" = "starts_on"`,
		),
		check(
			"employee_apprentice_release_amounts_check",
			sql`("lesson_count" IS NULL OR "lesson_count" BETWEEN 0 AND 20) AND ("school_minutes" IS NULL OR "school_minutes" BETWEEN 0 AND 10080)`,
		),
		check(
			"employee_apprentice_release_exam_time_check",
			sql`"exam_start_time" IS NULL OR ("release_kind" = 'exam_day' AND "school_minutes" IS NOT NULL)`,
		),
		check("employee_apprentice_release_void_check", voidCheckSql),
	],
);

/**
 * Maternity protection records (#2115, spec #2058, migration 0372): an org admin's effective
 * restriction for an employee, inclusive dates in the organization's calendar. A `work_ban`
 * (`mandatory` or `waivable`) or a `limits_period` (§§ 4–6 MuSchG). No health facts, no note, and a
 * void records who and when only. Voided, never edited: a changed date is a void and a new record.
 */
export const employeeMaternityProtection = pgTable(
	"employee_maternity_protection",
	{
		...contextColumns,
		recordKind: text("record_kind").$type<MaternityProtectionRecordKind>().notNull(),
		workBanKind: text("work_ban_kind").$type<MaternityWorkBanKind>(),
		startsOn: date("starts_on", { mode: "string" }).notNull(),
		endsOn: date("ends_on", { mode: "string" }).notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		voidedAt: timestamp("voided_at", { withTimezone: true }),
		voidedBy: text("voided_by"),
	},
	(table) => [
		index("employee_maternity_protection_lookup_idx").on(
			table.organizationId,
			table.employeeId,
			table.startsOn,
		),
		// What a willingness event references: the record with its organization and employee.
		uniqueIndex("employee_maternity_protection_owner_key").on(
			table.id,
			table.organizationId,
			table.employeeId,
		),
		...contextForeignKeys("employee_maternity_protection", table),
		check(
			"employee_maternity_protection_kind_check",
			textIn("record_kind", maternityProtectionRecordKinds),
		),
		check(
			"employee_maternity_protection_work_ban_kind_check",
			sql`("record_kind" = 'work_ban' AND "work_ban_kind" IS NOT NULL AND "work_ban_kind" IN ('mandatory', 'waivable')) OR ("record_kind" <> 'work_ban' AND "work_ban_kind" IS NULL)`,
		),
		check("employee_maternity_protection_date_range_check", sql`"ends_on" >= "starts_on"`),
		check(
			"employee_maternity_protection_void_check",
			sql`("voided_at" IS NULL) = ("voided_by" IS NULL)`,
		),
	],
);

/**
 * Willingness events (#2116, migration 0373): the employee's declarations and revocations for a
 * waivable work-ban period, append-only (a trigger refuses an update, and a delete that is not a
 * cascade; `db:push` re-applies it like 0333's). `sequence` is the recording order.
 */
export const employeeMaternityWillingnessEvent = pgTable(
	"employee_maternity_willingness_event",
	{
		...contextColumns,
		sequence: bigint("sequence", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
		protectionRecordId: uuid("protection_record_id").notNull(),
		eventKind: text("event_kind").$type<MaternityWillingnessEventKind>().notNull(),
		provenance: text("provenance").$type<MaternityWillingnessProvenance>().notNull(),
		effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
		recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
		recordedBy: text("recorded_by").notNull(),
	},
	(table) => [
		index("employee_maternity_willingness_event_record_idx").on(
			table.organizationId,
			table.protectionRecordId,
			table.sequence,
		),
		foreignKey({
			name: "employee_maternity_willingness_event_organization_fk",
			columns: [table.organizationId],
			foreignColumns: [organization.id],
		}).onDelete("cascade"),
		foreignKey({
			name: "employee_maternity_willingness_event_record_fk",
			columns: [table.protectionRecordId, table.organizationId, table.employeeId],
			foreignColumns: [
				employeeMaternityProtection.id,
				employeeMaternityProtection.organizationId,
				employeeMaternityProtection.employeeId,
			],
		}).onDelete("cascade"),
		foreignKey({
			name: "employee_maternity_willingness_event_recorded_by_fk",
			columns: [table.recordedBy],
			foreignColumns: [user.id],
		}),
		check(
			"employee_maternity_willingness_event_kind_check",
			textIn("event_kind", maternityWillingnessEventKinds),
		),
		check(
			"employee_maternity_willingness_event_provenance_check",
			textIn("provenance", maternityWillingnessProvenances),
		),
		check(
			"employee_maternity_willingness_event_effective_check",
			sql`("provenance" <> 'employee_declaration' OR "effective_at" = "recorded_at") AND ("event_kind" <> 'revocation' OR "effective_at" >= "recorded_at")`,
		),
	],
);

/**
 * The authority's decisions that end an employee's evening exception (#2119, § 28 MuSchG, migration
 * 0375): a refusal or a provisional prohibition, in force from its recording until it is withdrawn
 * (the void columns). Withdrawn, never edited; no reason and no note. The acknowledgements it ends
 * are in `contract_review_acknowledgement`.
 */
export const employeeMaternityEveningEnding = pgTable(
	"employee_maternity_evening_ending",
	{
		...contextColumns,
		endingKind: text("ending_kind").$type<MaternityEveningEndingKind>().notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		voidedAt: timestamp("voided_at", { withTimezone: true }),
		voidedBy: text("voided_by"),
	},
	(table) => [
		index("employee_maternity_evening_ending_lookup_idx").on(
			table.organizationId,
			table.employeeId,
			table.createdAt,
		),
		...contextForeignKeys("employee_maternity_evening_ending", table),
		check(
			"employee_maternity_evening_ending_kind_check",
			textIn("ending_kind", maternityEveningEndingKinds),
		),
		check(
			"employee_maternity_evening_ending_void_check",
			sql`("voided_at" IS NULL) = ("voided_by" IS NULL)`,
		),
	],
);

/**
 * The authority's time-limited authorizations (#2121, § 29 Abs. 3 MuSchG, migration 0376) for overtime
 * and night work from 22:00 to 06:00, inclusive days in the organization's calendar. Voided, never
 * edited; no reason and no note.
 */
export const employeeMaternityAuthorization = pgTable(
	"employee_maternity_authorization",
	{
		...contextColumns,
		coversOvertime: boolean("covers_overtime").notNull(),
		coversNightWork: boolean("covers_night_work").notNull(),
		authority: text("authority").notNull(),
		decidedOn: date("decided_on", { mode: "string" }).notNull(),
		validFrom: date("valid_from", { mode: "string" }).notNull(),
		validUntil: date("valid_until", { mode: "string" }).notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		voidedAt: timestamp("voided_at", { withTimezone: true }),
		voidedBy: text("voided_by"),
	},
	(table) => [
		index("employee_maternity_authorization_lookup_idx").on(
			table.organizationId,
			table.employeeId,
			table.validFrom,
		),
		...contextForeignKeys("employee_maternity_authorization", table),
		check(
			"employee_maternity_authorization_scope_check",
			sql`"covers_overtime" OR "covers_night_work"`,
		),
		check(
			"employee_maternity_authorization_authority_check",
			sql`length(btrim("authority")) BETWEEN 1 AND 200`,
		),
		check(
			"employee_maternity_authorization_dates_check",
			sql`"valid_from" >= "decided_on" AND "valid_until" >= "valid_from"`,
		),
		check(
			"employee_maternity_authorization_void_check",
			sql`("voided_at" IS NULL) = ("voided_by" IS NULL)`,
		),
	],
);

export type EmployeeMaternityProtection = typeof employeeMaternityProtection.$inferSelect;

export type OrganizationStatutoryPreference = typeof organizationStatutoryPreference.$inferSelect;
export type EmployeeStatutoryOffset = typeof employeeStatutoryOffset.$inferSelect;
export type EmployeeStudyPeriod = typeof employeeStudyPeriod.$inferSelect;
export type EmployeeApprenticeRelease = typeof employeeApprenticeRelease.$inferSelect;

export const agriculturalDeclaration = pgTable(
	"agricultural_declaration",
	{
		organizationId: text("organization_id").notNull(),
		employeeId: uuid("employee_id").notNull(),
		periodId: uuid("period_id").notNull(),
		effectiveFrom: date("effective_from").notNull(),
		establishmentNumber: text("establishment_number").notNull(),
		eligible: boolean("eligible").notNull(),
		id: serial("id").primaryKey(),
		recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
		recordedBy: text("recorded_by").references(() => user.id, { onDelete: "set null" }),
	},
	(t) => [
		index("agricultural_declaration_date").on(t.periodId, t.effectiveFrom),
		check("agricultural_declaration_number", sql`${t.establishmentNumber} ~ '^[0-9]{8}$'`),
		foreignKey({
			name: "agricultural_declaration_period_fk",
			columns: [t.periodId, t.organizationId, t.employeeId],
			foreignColumns: [
				employeeEmploymentPeriod.id,
				employeeEmploymentPeriod.organizationId,
				employeeEmploymentPeriod.employeeId,
			],
		}).onDelete("cascade"),
	],
);
