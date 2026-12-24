import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	decimal,
	foreignKey,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
// Import auth tables for FK references
import { organization, user } from "../auth-schema";
import { holidayPresetAssignmentTypeEnum } from "./enums";
import { employee } from "./organization";
import { currentTimestamp } from "./timestamp";

// ============================================
// VACATION ALLOWANCE MANAGEMENT
// ============================================

/**
 * How a vacation policy grants its allowance: all at once for the year (`annual`), or month by
 * month through accrual adjustments (`monthly`, `biweekly`; #1106).
 */
export type VacationAccrualType = "annual" | "monthly" | "biweekly";

// Organization-wide vacation policies (date-based)
export const vacationAllowance = pgTable(
	"vacation_allowance",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),

		// Policy name for identification (e.g., "5-day workers", "4-day workers", "Part-time")
		name: text("name").notNull(),

		// Date-based validity (replaces year)
		startDate: date("start_date").notNull(), // When policy becomes effective
		validUntil: date("valid_until"), // Nullable - auto-set when superseded, null = active

		// Company-wide default flag - only one active default per org
		isCompanyDefault: boolean("is_company_default").default(false).notNull(),

		// Soft delete flag
		isActive: boolean("is_active").default(true).notNull(),

		// Default days for the organization
		defaultAnnualDays: decimal("default_annual_days").notNull(),

		// Accrual settings
		accrualType: text("accrual_type").$type<VacationAccrualType>().notNull(),
		accrualStartMonth: integer("accrual_start_month").default(1), // 1-12, default Jan

		// Carryover rules
		allowCarryover: boolean("allow_carryover").default(false).notNull(),
		maxCarryoverDays: decimal("max_carryover_days"), // null = unlimited
		carryoverExpiryMonths: integer("carryover_expiry_months"), // e.g., 3 months

		// Proration (#1104): prorate the allowance in a year the employee joins or leaves.
		// Only annual policies are prorated; monthly and biweekly accrual already covers part years.
		prorateInStartAndExitYear: boolean("prorate_in_start_and_exit_year").default(true).notNull(),
		// Floor of the prorated allowance once the waiting period is complete. Between 0 and
		// defaultAnnualDays; new policies get min(20, defaultAnnualDays) (defaultStatutoryMinimumDays).
		statutoryMinimumDays: decimal("statutory_minimum_days").notNull(),

		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => currentTimestamp())
			.notNull(),
		createdBy: text("created_by")
			.notNull()
			.references(() => user.id),
	},
	(table) => [
		index("vacationAllowance_organizationId_idx").on(table.organizationId),
		index("vacationAllowance_startDate_idx").on(table.startDate),
		// Unique policy name per org (active policies only)
		uniqueIndex("vacationAllowance_org_name_active_idx")
			.on(table.organizationId, table.name)
			.where(sql`is_active = true AND valid_until IS NULL`),
		// Only one company default per org at a time (active and not superseded)
		uniqueIndex("vacationAllowance_org_company_default_idx")
			.on(table.organizationId)
			.where(sql`is_company_default = true AND is_active = true AND valid_until IS NULL`),
	],
);

// Per-employee vacation allowance overrides
export const employeeVacationAllowance = pgTable(
	"employee_vacation_allowance",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		employeeId: uuid("employee_id")
			.notNull()
			.references(() => employee.id, { onDelete: "cascade" }),
		year: integer("year").notNull(),

		// Override values (null = use organization default)
		customAnnualDays: decimal("custom_annual_days"), // Override for specific employee
		customCarryoverDays: decimal("custom_carryover_days"), // Carried from previous year

		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => currentTimestamp())
			.notNull(),
	},
	(table) => [
		index("employeeVacationAllowance_employeeId_idx").on(table.employeeId),
		index("employeeVacationAllowance_employeeId_year_idx").on(table.employeeId, table.year),
	],
);

/**
 * `manual`: an admin's or manager's adjustment. `accrual`: one period's share written by the
 * monthly/biweekly accrual job, the only source of an accrual policy's allowance (#1106).
 */
export type VacationAdjustmentKind = "manual" | "accrual" | "historical_usage";

// Individual vacation adjustment events (manual adjustments and accrual shares, with full history)
export const vacationAdjustment = pgTable(
	"vacation_adjustment",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		employeeId: uuid("employee_id")
			.notNull()
			.references(() => employee.id, { onDelete: "cascade" }),
		year: integer("year").notNull(),
		days: decimal("days", { precision: 5, scale: 2 }).notNull(), // +/- days adjustment
		reason: text("reason").notNull(),
		kind: text("kind").$type<VacationAdjustmentKind>().default("manual").notNull(),
		// The calendar month (1-12) of `year` an accrual row covers; null on manual rows. Unique per
		// employee and year, so the accrual job can retry and catch up without duplicates. Null
		// only on a legacy duplicate accrual row the 0214 backfill could not give a month.
		accrualMonth: integer("accrual_month"),
		// Frozen reviewed coverage: tracking changes never reinterpret historical usage.
		historicalCoverageStart: date("historical_coverage_start"),
		historicalCoverageEnd: date("historical_coverage_end"),
		historicalTrackingStart: date("historical_tracking_start"),
		historicalTimezone: text("historical_timezone"),
		revision: integer("revision").default(0).notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
		// The adjusting employee; null only on accrual rows, which the system writes.
		adjustedBy: uuid("adjusted_by").references(() => employee.id),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("vacationAdjustment_historical_year_idx")
			.on(table.employeeId, table.year)
			.where(sql`${table.kind} = 'historical_usage'`),
		check(
			"vacation_adjustment_historical_check",
			sql`${table.kind} <> 'historical_usage' OR (${table.days} <= 0 AND mod(${table.days}, 0.5) = 0 AND ${table.historicalCoverageStart} IS NOT NULL AND ${table.historicalCoverageEnd} IS NOT NULL AND ${table.historicalTrackingStart} IS NOT NULL AND ${table.historicalTimezone} IS NOT NULL AND ${table.historicalCoverageStart} <= ${table.historicalCoverageEnd} AND ${table.historicalCoverageEnd} < ${table.historicalTrackingStart} AND extract(year from ${table.historicalCoverageStart}) = ${table.year} AND extract(year from ${table.historicalCoverageEnd}) = ${table.year})`,
		),
		index("vacationAdjustment_employee_year_idx").on(table.employeeId, table.year),
		uniqueIndex("vacationAdjustment_accrual_period_idx")
			.on(table.employeeId, table.year, table.accrualMonth)
			.where(sql`${table.kind} = 'accrual'`),
		check(
			"vacation_adjustment_kind_check",
			sql`${table.kind} IN ('manual', 'accrual', 'historical_usage')`,
		),
		check(
			"vacation_adjustment_manual_adjuster_check",
			sql`${table.kind} = 'accrual' OR ${table.adjustedBy} IS NOT NULL`,
		),
		check(
			"vacation_adjustment_accrual_month_check",
			sql`${table.accrualMonth} IS NULL OR (${table.kind} = 'accrual' AND ${table.accrualMonth} BETWEEN 1 AND 12)`,
		),
	],
);

// Assignment of vacation policies to organizations, teams, or employees
// This enables hierarchical vacation allowances (e.g., German team gets 30 days, Portuguese gets 22)
export const vacationPolicyAssignment = pgTable(
	"vacation_policy_assignment",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		policyId: uuid("policy_id")
			.notNull()
			.references(() => vacationAllowance.id, { onDelete: "cascade" }),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		assignmentType: holidayPresetAssignmentTypeEnum("assignment_type").notNull(),
		teamId: uuid("team_id"),
		employeeId: uuid("employee_id").references(() => employee.id, {
			onDelete: "cascade",
		}),
		priority: integer("priority").default(0).notNull(), // 0=org, 1=team, 2=employee
		effectiveStartDate: date("effective_start_date")
			.default(sql`NULL`)
			.notNull(),
		effectiveEndDate: date("effective_end_date"),
		legacyBaseline: boolean("legacy_baseline").default(false).notNull(),
		reviewedBackdate: boolean("reviewed_backdate").default(false).notNull(),
		effectiveFrom: timestamp("effective_from"),
		effectiveUntil: timestamp("effective_until"),
		isActive: boolean("is_active").default(true).notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		createdBy: text("created_by")
			.notNull()
			.references(() => user.id),
		updatedAt: timestamp("updated_at")
			.$onUpdate(() => currentTimestamp())
			.notNull(),
	},
	(table) => [
		index("vacationPolicyAssignment_policyId_idx").on(table.policyId),
		index("vacationPolicyAssignment_organizationId_idx").on(table.organizationId),
		index("vacationPolicyAssignment_teamId_idx").on(table.teamId),
		index("vacationPolicyAssignment_employeeId_idx").on(table.employeeId),
		// Overlaps are prevented by date-range exclusion constraints in migration 0263.
	],
);

/** One committed year-end decision, including zero days and explicit no-expiry.
 * Legacy allowance rows remain untouched and need no inferred expiry. */
export const vacationCarryoverTransfer = pgTable(
	"vacation_carryover_transfer",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		sourceYear: integer("source_year").notNull(),
		allowanceId: uuid("allowance_id").references(() => employeeVacationAllowance.id, {
			onDelete: "set null",
		}),
		outcome: text("outcome").$type<"generated" | "legacy_preserved">().notNull(),
		days: decimal("days").notNull(),
		originalDays: decimal("original_days").notNull(),
		expiryDate: timestamp("expiry_date", { withTimezone: true }),
		timezone: text("timezone").notNull(),
		sourcePolicyId: uuid("source_policy_id"),
		receivingPolicyId: uuid("receiving_policy_id"),
		performedBy: text("performed_by").notNull(),
		/**
		 * Committed by the earning-year planner (#2080), which never lost unclassified or protected
		 * leave; only earlier transfers are examined for historical leave losses (migration 0354).
		 */
		earningYearPlan: boolean("earning_year_plan").default(false).notNull(),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		expiredBy: text("expired_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		expiredAt: timestamp("expired_at", { withTimezone: true }),
	},
	(table) => [
		uniqueIndex("vacation_carryover_transfer_employee_source_idx").on(
			table.employeeId,
			table.sourceYear,
		),
		index("vacation_carryover_transfer_org_idx").on(table.organizationId, table.sourceYear),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_carryover_transfer_outcome_check",
			sql`${table.outcome} IN ('generated','legacy_preserved')`,
		),
		check(
			"vacation_carryover_transfer_days_check",
			sql`${table.days} >= 0 AND ${table.originalDays} >= 0`,
		),
	],
);

/**
 * The scheduled annual carryover from `fromYear` of an organization (#2412). The daily job claims it in
 * January by writing the row and sets `completedAt` when it finished, whatever the problems of single
 * employees. Null: a run is working on it, or crashed. `claimId` changes when another run takes over.
 */
export const vacationCarryoverRun = pgTable(
	"vacation_carryover_run",
	{
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		fromYear: integer("from_year").notNull(),
		claimId: uuid("claim_id").defaultRandom().notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
	},
	(table) => [primaryKey({ columns: [table.organizationId, table.fromYear] })],
);

/**
 * Whether German leave-expiry rules apply to leave earned under a vacation policy (#2080). No row
 * means unclassified: unused days then stay outstanding until HR classifies the policy.
 * `policy_terms`: the policy's own carryover permission, cap and expiry apply.
 */
export type LeaveExpiryRules = "german" | "policy_terms";

/** HR's final designation of a vacation policy's leave-expiry rules; never updated (0346 trigger). */
export const vacationPolicyExpiryClassification = pgTable(
	"vacation_policy_expiry_classification",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		policyId: uuid("policy_id")
			.notNull()
			.references(() => vacationAllowance.id, { onDelete: "cascade" }),
		expiryRules: text("expiry_rules").$type<LeaveExpiryRules>().notNull(),
		/**
		 * German policy only: HR explicitly recorded that the extra contractual days follow the
		 * policy's carryover cap and expiry instead of the statutory protections.
		 */
		extraDaysSeparateTerms: boolean("extra_days_separate_terms").default(false).notNull(),
		/** Where those separate terms are agreed, such as the contract clause. */
		extraDaysTermsBasis: text("extra_days_terms_basis"),
		classifiedBy: text("classified_by").references(() => user.id, { onDelete: "set null" }),
		classifiedAt: timestamp("classified_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("vacation_policy_expiry_classification_policy_idx").on(table.policyId),
		index("vacation_policy_expiry_classification_org_idx").on(table.organizationId),
		check(
			"vacation_policy_expiry_classification_expiry_rules_check",
			sql`${table.expiryRules} IN ('german','policy_terms')`,
		),
		check(
			"vacation_policy_expiry_classification_separate_terms_check",
			sql`${table.expiryRules} = 'german' OR NOT ${table.extraDaysSeparateTerms}`,
		),
		check(
			"vacation_policy_expiry_classification_basis_check",
			sql`NOT ${table.extraDaysSeparateTerms} OR length(btrim(coalesce(${table.extraDaysTermsBasis}, ''))) > 0`,
		),
	],
);

/** `all`: earned without a statutory/extra split; `statutory`/`extra`: split under separate terms. */
export type EarningYearLeavePortion = "all" | "statutory" | "extra";

/**
 * The days of one earning year that a committed year-end transfer carried into its receiving year
 * (#2080). Carrying them again creates a successor row (`carriedFromId`), so earning year and
 * earning policy survive every year-end. `configuredExpiryDate` is the policy's frozen deadline; it
 * applies only where the earning policy's classification establishes it.
 */
export const vacationEarningYearLeave = pgTable(
	"vacation_earning_year_leave",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		transferId: uuid("transfer_id")
			.notNull()
			.references(() => vacationCarryoverTransfer.id, { onDelete: "cascade" }),
		receivingYear: integer("receiving_year").notNull(),
		earningYear: integer("earning_year").notNull(),
		earningPolicyId: uuid("earning_policy_id").references(() => vacationAllowance.id, {
			onDelete: "set null",
		}),
		portion: text("portion").$type<EarningYearLeavePortion>().notNull(),
		days: decimal("days").notNull(),
		forfeitedDays: decimal("forfeited_days").default("0").notNull(),
		configuredExpiryDate: timestamp("configured_expiry_date", { withTimezone: true }),
		timezone: text("timezone").notNull(),
		carriedFromId: uuid("carried_from_id"),
		expiredDays: decimal("expired_days").default("0").notNull(),
		expiredAt: timestamp("expired_at", { withTimezone: true }),
		expiredBy: text("expired_by"),
		/**
		 * Days that never take `configuredExpiryDate`: restored leave and days under HR review a
		 * year-end carried into this row (migration 0354). Never debited or forfeited.
		 */
		undatedDays: decimal("undated_days").default("0").notNull(),
		/**
		 * Of `undatedDays`, restored § 208 days that never expire automatically, neither by a leave
		 * notice nor by the 15-month rule (#2141, migration 0371).
		 */
		neverExpiringDays: decimal("never_expiring_days").default("0").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("vacation_earning_year_leave_transfer_idx").on(
			table.transferId,
			table.earningYear,
			table.portion,
		),
		uniqueIndex("vacation_earning_year_leave_successor_idx")
			.on(table.carriedFromId)
			.where(sql`${table.carriedFromId} IS NOT NULL`),
		index("vacation_earning_year_leave_employee_idx").on(
			table.organizationId,
			table.employeeId,
			table.receivingYear,
		),
		foreignKey({
			columns: [table.carriedFromId],
			foreignColumns: [table.id],
		}).onDelete("set null"),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_earning_year_leave_portion_check",
			sql`${table.portion} IN ('all','statutory','extra')`,
		),
		check("vacation_earning_year_leave_days_check", sql`${table.days} >= 0`),
		check("vacation_earning_year_leave_forfeited_days_check", sql`${table.forfeitedDays} >= 0`),
		check(
			"vacation_earning_year_leave_years_check",
			sql`${table.earningYear} < ${table.receivingYear}`,
		),
		check(
			"vacation_earning_year_leave_expired_check",
			sql`${table.expiredDays} >= 0 AND ${table.expiredDays} <= ${table.days} AND (${table.expiredAt} IS NULL) = (${table.expiredBy} IS NULL)`,
		),
		check(
			"vacation_earning_year_leave_undated_check",
			sql`${table.undatedDays} >= 0 AND ${table.undatedDays} <= ${table.days}`,
		),
		check(
			"vacation_earning_year_leave_never_expiring_check",
			sql`${table.neverExpiringDays} >= 0 AND ${table.neverExpiringDays} <= ${table.undatedDays}`,
		),
	],
);

/** Why identifiable leave was lost before its earning policy was classified (#2087). */
export type HistoricalLeaveLossReason = "expired" | "carryover_not_allowed" | "carryover_capped";

/** HR's final decision on one historical leave loss. */
export type HistoricalLeaveLossDecision = "restored" | "expiry_stands";

/**
 * HR's final review of one identifiable leave loss from before its earning policy was classified
 * (#2087, migration 0348). `restored`: the lost days count again as leave of `earningYear` and
 * `earningPolicyId` in `restoredIntoYear`. `expiry_stands`: HR documented why the loss stands. One
 * row per `lossKey`; an update trigger refuses changes.
 */
export const vacationLeaveLossReview = pgTable(
	"vacation_leave_loss_review",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		/** `expired:<earning-year leave id>` or `year_end:<transfer id>`. */
		lossKey: text("loss_key").notNull(),
		lossReason: text("loss_reason").$type<HistoricalLeaveLossReason>().notNull(),
		earningYear: integer("earning_year").notNull(),
		earningPolicyId: uuid("earning_policy_id").references(() => vacationAllowance.id, {
			onDelete: "set null",
		}),
		portion: text("portion").$type<EarningYearLeavePortion>().notNull(),
		lostDays: decimal("lost_days").notNull(),
		decision: text("decision").$type<HistoricalLeaveLossDecision>().notNull(),
		restoredDays: decimal("restored_days").default("0").notNull(),
		restoredIntoYear: integer("restored_into_year"),
		decisionReason: text("decision_reason"),
		decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
		decidedAt: timestamp("decided_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("vacation_leave_loss_review_loss_idx").on(table.organizationId, table.lossKey),
		index("vacation_leave_loss_review_restored_idx").on(
			table.organizationId,
			table.employeeId,
			table.restoredIntoYear,
		),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_leave_loss_review_loss_reason_check",
			sql`${table.lossReason} IN ('expired','carryover_not_allowed','carryover_capped')`,
		),
		check(
			"vacation_leave_loss_review_portion_check",
			sql`${table.portion} IN ('all','statutory','extra')`,
		),
		check("vacation_leave_loss_review_lost_days_check", sql`${table.lostDays} > 0`),
		check(
			"vacation_leave_loss_review_decision_check",
			sql`${table.decision} IN ('restored','expiry_stands')`,
		),
		check(
			"vacation_leave_loss_review_outcome_check",
			sql`(${table.decision} = 'restored' AND ${table.restoredDays} = ${table.lostDays} AND ${table.restoredIntoYear} > ${table.earningYear}) OR (${table.decision} = 'expiry_stands' AND ${table.restoredDays} = 0 AND ${table.restoredIntoYear} IS NULL AND length(btrim(coalesce(${table.decisionReason}, ''))) > 0)`,
		),
	],
);

/** Why days a timely request protected beyond their deadline returned to HR review (#2081). */
export type VacationLeaveReviewReason = "denied_after_deadline" | "cancelled_after_deadline";
export type VacationLeaveReviewDecision = "kept" | "expired";

/**
 * Days of one earning-year row that a request submitted by the row's established deadline held
 * beyond it, returned to HR review when the request was denied or its approved vacation cancelled
 * after the deadline (#2081). They no longer follow the row's deadline: they stay requestable in
 * their original earning year until HR keeps them or documents why expiry stands and expires the
 * days still unused, once. Migration 0349.
 */
export const vacationLeaveReview = pgTable(
	"vacation_leave_review",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		employeeId: uuid("employee_id").notNull(),
		leaveId: uuid("leave_id")
			.notNull()
			.references(() => vacationEarningYearLeave.id, { onDelete: "cascade" }),
		/** The denied or cancelled absence; no foreign key, since cancelling deletes it. */
		absenceId: uuid("absence_id"),
		reason: text("reason").$type<VacationLeaveReviewReason>().notNull(),
		days: decimal("days").notNull(),
		returnedAt: timestamp("returned_at", { withTimezone: true }).notNull(),
		returnedBy: text("returned_by").references(() => user.id, { onDelete: "set null" }),
		decision: text("decision").$type<VacationLeaveReviewDecision>(),
		decisionBasis: text("decision_basis"),
		expiredDays: decimal("expired_days").default("0").notNull(),
		decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
		decidedAt: timestamp("decided_at", { withTimezone: true }),
		/**
		 * The open year holding the days for review when the row's receiving year was already closed
		 * by its year-end at release (migration 0354); null = the row's receiving year.
		 */
		heldInYear: integer("held_in_year"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("vacation_leave_review_employee_idx").on(table.organizationId, table.employeeId),
		index("vacation_leave_review_leave_idx").on(table.leaveId),
		index("vacation_leave_review_held_idx")
			.on(table.organizationId, table.employeeId, table.heldInYear)
			.where(sql`${table.heldInYear} IS NOT NULL`),
		foreignKey({
			columns: [table.employeeId, table.organizationId],
			foreignColumns: [employee.id, employee.organizationId],
		}).onDelete("cascade"),
		check(
			"vacation_leave_review_reason_check",
			sql`${table.reason} IN ('denied_after_deadline','cancelled_after_deadline')`,
		),
		check("vacation_leave_review_days_check", sql`${table.days} > 0`),
		check(
			"vacation_leave_review_decision_check",
			sql`${table.decision} IS NULL OR ${table.decision} IN ('kept','expired')`,
		),
		check(
			"vacation_leave_review_decided_check",
			sql`(${table.decision} IS NULL) = (${table.decidedAt} IS NULL)`,
		),
		check(
			"vacation_leave_review_expired_check",
			sql`${table.expiredDays} >= 0 AND ${table.expiredDays} <= ${table.days} AND (${table.decision} = 'expired' OR ${table.expiredDays} = 0)`,
		),
		check(
			"vacation_leave_review_basis_check",
			sql`${table.decision} IS DISTINCT FROM 'expired' OR length(btrim(coalesce(${table.decisionBasis}, ''))) > 0`,
		),
	],
);
