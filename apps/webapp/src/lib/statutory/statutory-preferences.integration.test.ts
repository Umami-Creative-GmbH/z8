/**
 * #1988: organization statutory warning preferences (warning / critical tiers and the optional
 * JArbSchG shift-publish block) are organization-scoped, validated, and default when unset.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { ValidationError } from "@/lib/effect/errors";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";
import {
	loadOrganizationStatutoryPreferences,
	saveOrganizationStatutoryPreferences,
} from "./preferences";
import { loadStatutorySettingsOverview } from "./settings-overview";

describe("organization statutory preferences (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const pool = integrationAdminPool();
	const fx = statutoryFixture(pool, "t1988-prefs");

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	it("defaults to 80 % warning, 95 % critical and no publish block", async () => {
		const org = await fx.organization("a");

		expect(await loadOrganizationStatutoryPreferences(db, org.id)).toEqual({
			warningThresholdPercent: 80,
			criticalThresholdPercent: 95,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
			isDefault: true,
		});
	});

	it("keeps each organization's preferences to itself", async () => {
		const orgA = await fx.organization("a");
		const orgB = await fx.organization("b");
		const adminA = await fx.user("admin-a");

		await saveOrganizationStatutoryPreferences(db, {
			organizationId: orgA.id,
			actorUserId: adminA.userId,
			warningThresholdPercent: 70,
			criticalThresholdPercent: 90,
			blockJarbschgShiftPublish: true,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
		});
		const saved = await saveOrganizationStatutoryPreferences(db, {
			organizationId: orgA.id,
			actorUserId: adminA.userId,
			warningThresholdPercent: 75,
			criticalThresholdPercent: 90,
			blockJarbschgShiftPublish: true,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 420,
			workingStudentDaytimeEndMinute: 1140,
			arbzgDeviation: null,
		});

		// The audit log records what the save replaced.
		expect(saved.previous).toMatchObject({
			warningThresholdPercent: 70,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
			isDefault: false,
		});
		expect(await loadOrganizationStatutoryPreferences(db, orgA.id)).toEqual({
			warningThresholdPercent: 75,
			criticalThresholdPercent: 90,
			blockJarbschgShiftPublish: true,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 420,
			workingStudentDaytimeEndMinute: 1140,
			arbzgDeviation: null,
			isDefault: false,
		});
		expect(await loadOrganizationStatutoryPreferences(db, orgB.id)).toMatchObject({
			warningThresholdPercent: 80,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
			isDefault: true,
		});
	});

	it("stores whether minor contractors are judged under JArbSchG, per organization (#2022)", async () => {
		const orgA = await fx.organization("a");
		const orgB = await fx.organization("b");
		const admin = await fx.user("admin");

		const saved = await saveOrganizationStatutoryPreferences(db, {
			organizationId: orgA.id,
			actorUserId: admin.userId,
			warningThresholdPercent: 80,
			criticalThresholdPercent: 95,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: true,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
		});

		expect(saved.previous).toMatchObject({ applyJarbschgToMinorContractors: false });
		expect(await loadOrganizationStatutoryPreferences(db, orgA.id)).toMatchObject({
			applyJarbschgToMinorContractors: true,
			isDefault: false,
		});
		expect(await loadOrganizationStatutoryPreferences(db, orgB.id)).toMatchObject({
			applyJarbschgToMinorContractors: false,
			isDefault: true,
		});
	});

	it("refuses a daytime band the database would not hold, keeping the stored one", async () => {
		const org = await fx.organization("a");
		const admin = await fx.user("admin");
		const base = {
			organizationId: org.id,
			actorUserId: admin.userId,
			warningThresholdPercent: 80,
			criticalThresholdPercent: 95,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: false,
			arbzgDeviation: null,
		};
		await saveOrganizationStatutoryPreferences(db, {
			...base,
			workingStudentDaytimeStartMinute: 420,
			workingStudentDaytimeEndMinute: 1140,
			arbzgDeviation: null,
		});

		for (const [start, end, refusal] of [
			[1140, 420, "statutory_daytime_band_start_not_before_end"],
			[425, 1140, "statutory_daytime_band_out_of_range"],
			[420, 1455, "statutory_daytime_band_out_of_range"],
		] as const) {
			const attempt = saveOrganizationStatutoryPreferences(db, {
				...base,
				workingStudentDaytimeStartMinute: start,
				workingStudentDaytimeEndMinute: end,
			});
			await expect(attempt).rejects.toMatchObject({ refusal });
		}
		// The table's own check holds the same rule for writes that bypass the module.
		await expect(
			pool.query(
				`UPDATE organization_statutory_preference SET working_student_daytime_end_minute = 1081 WHERE organization_id = $1`,
				[org.id],
			),
		).rejects.toThrow(/organization_statutory_preference_daytime_band_check/);
		expect(await loadOrganizationStatutoryPreferences(db, org.id)).toMatchObject({
			workingStudentDaytimeStartMinute: 420,
			workingStudentDaytimeEndMinute: 1140,
			arbzgDeviation: null,
		});
	});

	describe("§ 7 ArbZG averaging deviation (#2130)", () => {
		const statutory = {
			warningThresholdPercent: 80,
			criticalThresholdPercent: 95,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
		};
		const metall = {
			agreementReference: "MTV Metall NRW, § 3 Nr. 2",
			standardWindowWeeks: 52,
			nightWorkerWindowWeeks: 8,
		};

		it("stores both periods and the agreement per organization, returning the one it replaced", async () => {
			const orgA = await fx.organization("a");
			const orgB = await fx.organization("b");
			const admin = await fx.user("admin");

			const first = await saveOrganizationStatutoryPreferences(db, {
				...statutory,
				organizationId: orgA.id,
				actorUserId: admin.userId,
				arbzgDeviation: { ...metall, agreementReference: "  MTV Metall NRW, § 3 Nr. 2  " },
			});
			expect(first.previous.arbzgDeviation).toBeNull();
			expect(first.arbzgDeviation).toEqual(metall);

			const second = await saveOrganizationStatutoryPreferences(db, {
				...statutory,
				organizationId: orgA.id,
				actorUserId: admin.userId,
				arbzgDeviation: { ...metall, standardWindowWeeks: 26 },
			});
			expect(second.previous.arbzgDeviation).toEqual(metall);
			expect((await loadOrganizationStatutoryPreferences(db, orgA.id)).arbzgDeviation).toEqual({
				...metall,
				standardWindowWeeks: 26,
			});
			expect((await loadOrganizationStatutoryPreferences(db, orgB.id)).arbzgDeviation).toBeNull();

			// Removing the deviation returns to the statutory windows.
			const removed = await saveOrganizationStatutoryPreferences(db, {
				...statutory,
				organizationId: orgA.id,
				actorUserId: admin.userId,
				arbzgDeviation: null,
			});
			expect(removed.previous.arbzgDeviation).toEqual({ ...metall, standardWindowWeeks: 26 });
			expect((await loadOrganizationStatutoryPreferences(db, orgA.id)).arbzgDeviation).toBeNull();
		});

		it("refuses a deviation without a reference or outside 1–52 weeks, keeping the stored one", async () => {
			const org = await fx.organization("a");
			const admin = await fx.user("admin");
			const base = { ...statutory, organizationId: org.id, actorUserId: admin.userId };
			await saveOrganizationStatutoryPreferences(db, { ...base, arbzgDeviation: metall });

			for (const [arbzgDeviation, refusal] of [
				[{ ...metall, agreementReference: " " }, "statutory_arbzg_deviation_reference_invalid"],
				[{ ...metall, standardWindowWeeks: 53 }, "statutory_arbzg_deviation_weeks_out_of_range"],
				[{ ...metall, nightWorkerWindowWeeks: 0 }, "statutory_arbzg_deviation_weeks_out_of_range"],
			] as const) {
				await expect(
					saveOrganizationStatutoryPreferences(db, { ...base, arbzgDeviation }),
				).rejects.toMatchObject({ refusal });
			}
			// The table's own check holds the same rule for writes that bypass the module.
			for (const update of [
				"arbzg_deviation_standard_window_weeks = 53",
				"arbzg_deviation_agreement_reference = NULL",
				"arbzg_deviation_agreement_reference = ' '",
				// Whatever the module's trim leaves empty: tabs, line breaks and Unicode spaces too.
				"arbzg_deviation_agreement_reference = E'\\t'",
				"arbzg_deviation_agreement_reference = E' \\n\\r\\u000B\\f'",
				"arbzg_deviation_agreement_reference = E'\\u00A0\\u2003\\u202F\\uFEFF'",
			]) {
				await expect(
					pool.query(
						`UPDATE organization_statutory_preference SET ${update} WHERE organization_id = $1`,
						[org.id],
					),
				).rejects.toThrow(/organization_statutory_preference_arbzg_deviation_check/);
			}
			expect((await loadOrganizationStatutoryPreferences(db, org.id)).arbzgDeviation).toEqual(
				metall,
			);
		});

		/**
		 * Saves both deviations while another transaction holds the organization's row, and lets go
		 * of it with `release` once both saves wait for it.
		 */
		async function saveBothBehind(
			org: { id: string },
			hold: string,
			release: "COMMIT" | "ROLLBACK",
			deviations: readonly [typeof metall, typeof metall],
		) {
			const admin = await fx.user("admin");
			const holder = await pool.connect();
			try {
				await holder.query("BEGIN");
				await holder.query(hold, [org.id]);
				const saves = Promise.all(
					deviations.map((arbzgDeviation) =>
						saveOrganizationStatutoryPreferences(db, {
							...statutory,
							organizationId: org.id,
							actorUserId: admin.userId,
							arbzgDeviation,
						}),
					),
				);
				await vi.waitFor(
					async () => {
						const { rows } = await pool.query(
							`SELECT 1 FROM pg_stat_activity
							 WHERE datname = current_database() AND wait_event_type = 'Lock'
							   AND query ILIKE '%organization_statutory_preference%'`,
						);
						expect(rows).toHaveLength(2);
					},
					{ timeout: 10_000, interval: 20 },
				);
				await holder.query(release);
				return await saves;
			} finally {
				await holder.query("ROLLBACK");
				holder.release();
			}
		}

		/** The deviation each save replaced, the save that stayed stored last. */
		async function replacedInOrder(
			org: { id: string },
			saves: Awaited<ReturnType<typeof saveBothBehind>>,
		) {
			const stored = (await loadOrganizationStatutoryPreferences(db, org.id)).arbzgDeviation;
			const last = saves.find(
				(save) => save.arbzgDeviation?.standardWindowWeeks === stored?.standardWindowWeeks,
			);
			const first = saves.find((save) => save !== last);
			return { first, last };
		}

		const b = { ...metall, standardWindowWeeks: 26 };
		const c = { ...metall, standardWindowWeeks: 12 };

		it("returns the deviation each of two concurrent saves actually replaced", async () => {
			const org = await fx.organization("a");
			const admin = await fx.user("first-admin");
			await saveOrganizationStatutoryPreferences(db, {
				...statutory,
				organizationId: org.id,
				actorUserId: admin.userId,
				arbzgDeviation: metall,
			});

			const saves = await saveBothBehind(
				org,
				"SELECT 1 FROM organization_statutory_preference WHERE organization_id = $1 FOR UPDATE",
				"COMMIT",
				[b, c],
			);

			const { first, last } = await replacedInOrder(org, saves);
			expect(first?.previous.arbzgDeviation).toEqual(metall);
			expect(last?.previous.arbzgDeviation).toEqual(first?.arbzgDeviation);
		});

		it("does so for an organization's first two saves, where only one replaces the defaults", async () => {
			const org = await fx.organization("a");

			const saves = await saveBothBehind(
				org,
				"INSERT INTO organization_statutory_preference (organization_id) VALUES ($1)",
				"ROLLBACK",
				[b, c],
			);

			const { first, last } = await replacedInOrder(org, saves);
			expect(first?.previous).toMatchObject({ arbzgDeviation: null, isDefault: true });
			expect(last?.previous).toMatchObject({
				arbzgDeviation: first?.arbzgDeviation,
				isDefault: false,
			});
		});
	});

	it("gives org admins every baseline marked past, current or upcoming plus the preferences", async () => {
		const org = await fx.organization("a");

		const overview = await loadStatutorySettingsOverview(db, {
			organizationId: org.id,
			today: "2026-11-23",
		});

		const caps = overview.baselines
			.filter((row) => row.key === "de_minijob_monthly_limit_cents")
			.map((row) => [row.effectiveFromDate, row.value, row.status]);
		expect(caps.slice(-3)).toEqual([
			["2025-01-01", 55_600, "past"],
			["2026-01-01", 60_300, "current"],
			["2027-01-01", 63_300, "upcoming"],
		]);
		expect(overview.baselines.find((row) => row.key === "de_jarbschg_night_start")).toMatchObject({
			domain: "youth_protection",
			value: 1200,
			unit: "minute_of_day",
			legalReference: "§ 14 Abs. 1 JArbSchG",
			status: "current",
		});
		expect(overview.preferences.isDefault).toBe(true);
	});

	it.each([
		[95, 95, "statutory_warning_not_below_critical"],
		[96, 95, "statutory_warning_not_below_critical"],
		[0, 95, "statutory_percent_out_of_range"],
		[80, 101, "statutory_percent_out_of_range"],
	])("refuses warning %i %% / critical %i %%", async (warning, critical, refusal) => {
		const org = await fx.organization("a");
		const admin = await fx.user("admin");

		const attempt = saveOrganizationStatutoryPreferences(db, {
			organizationId: org.id,
			actorUserId: admin.userId,
			warningThresholdPercent: warning,
			criticalThresholdPercent: critical,
			blockJarbschgShiftPublish: false,
			applyJarbschgToMinorContractors: false,
			workingStudentDaytimeStartMinute: 360,
			workingStudentDaytimeEndMinute: 1080,
			arbzgDeviation: null,
		});

		await expect(attempt).rejects.toBeInstanceOf(ValidationError);
		await expect(attempt).rejects.toMatchObject({ refusal });
		expect((await loadOrganizationStatutoryPreferences(db, org.id)).isDefault).toBe(true);
	});
});
