/**
 * Spec #2057 review: `db:push` re-applies the vacation leave guard triggers that exist only in SQL,
 * so a pushed database keeps final records final like a migrated one.
 */
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import {
	vacationEarningYearLeave,
	vacationLeaveLossReview,
	vacationLeaveReview,
	vacationPolicyExpiryClassification,
} from "./schema/vacation";
import { vacationContinuousIncapacityReview } from "./schema/vacation-leave-incapacity";
import {
	vacationExternalLeaveNotice,
	vacationLeaveNoticeCorrection,
	vacationLeaveOpportunityAssessment,
	vacationZ8LeaveNotice,
} from "./schema/vacation-leave-notice";
import {
	vacationLeaveNoticeExpiry,
	vacationLeaveNoticeExpiryReversal,
} from "./schema/vacation-leave-notice-expiry";
import {
	installVacationLeaveGuards,
	vacationLeaveGuardStatements,
} from "./install-vacation-leave-guards";

const GUARDS = [
	"vacation_continuous_incapacity_review_guard",
	"vacation_external_leave_notice_guard",
	"vacation_leave_loss_review_guard",
	"vacation_leave_notice_correction_guard",
	"vacation_leave_notice_expiry_guard",
	"vacation_leave_notice_expiry_reversal_guard",
	"vacation_leave_opportunity_assessment_guard",
	"vacation_policy_expiry_classification_guard",
	"vacation_z8_leave_notice_guard",
];

describe("installVacationLeaveGuards (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000 });
	const pool = integrationAdminPool();

	async function installedGuards() {
		const { rows } = await pool.query<{ tgname: string }>(
			"SELECT tgname FROM pg_trigger WHERE tgname = ANY($1::text[]) ORDER BY tgname",
			[GUARDS],
		);
		return rows.map((row) => row.tgname);
	}

	it("takes only idempotent guard statements from the migrations", async () => {
		const statements = await vacationLeaveGuardStatements();
		expect(statements.length).toBeGreaterThan(GUARDS.length);
		for (const statement of statements)
			expect(statement).toMatch(/CREATE OR REPLACE FUNCTION|DROP TRIGGER IF EXISTS|CREATE TRIGGER/);
		expect(statements.join("\n")).not.toMatch(/CREATE TABLE|INSERT INTO|ALTER TABLE/);
	});

	it("restores dropped guards and is safe to repeat", async () => {
		expect(await installedGuards()).toEqual(GUARDS);
		await pool.query(
			'DROP TRIGGER IF EXISTS "vacation_z8_leave_notice_guard" ON "vacation_z8_leave_notice"',
		);
		await pool.query(
			'DROP TRIGGER IF EXISTS "vacation_leave_notice_expiry_guard" ON "vacation_leave_notice_expiry"',
		);
		await installVacationLeaveGuards(pool);
		await installVacationLeaveGuards(pool);
		expect(await installedGuards()).toEqual(GUARDS);
	});

	it("declares in Drizzle every check the migrations create, by name", async () => {
		const tables = [
			vacationPolicyExpiryClassification,
			vacationEarningYearLeave,
			vacationLeaveReview,
			vacationLeaveLossReview,
			vacationContinuousIncapacityReview,
			vacationExternalLeaveNotice,
			vacationLeaveOpportunityAssessment,
			vacationZ8LeaveNotice,
			vacationLeaveNoticeCorrection,
			vacationLeaveNoticeExpiry,
			vacationLeaveNoticeExpiryReversal,
		].map((table) => getTableConfig(table));
		for (const table of tables) {
			const { rows } = await pool.query<{ conname: string }>(
				`SELECT conname FROM pg_constraint
				 WHERE contype = 'c' AND conrelid = $1::regclass ORDER BY conname`,
				[table.name],
			);
			expect(table.checks.map((check) => check.name).toSorted(), `${table.name} checks`).toEqual(
				rows.map((row) => row.conname),
			);
		}
	});
});
