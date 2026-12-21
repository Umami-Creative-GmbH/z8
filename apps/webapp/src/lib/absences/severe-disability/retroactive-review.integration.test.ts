/**
 * #2141: severe disability status recognised retroactively for a leave year whose carryover is
 * already committed, against PostgreSQL. The committed year keeps the additional leave it was
 * committed with (ADR 0005); the historical difference waits for an HR review, neither outstanding
 * nor spendable, and a restoration credits it once in its earning year.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
 */

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	LifecycleDatabaseFixture,
	SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);

const {
	auditLog,
	employeeVacationAllowance,
	vacationAllowance,
	vacationEarningYearLeave,
	vacationPolicyAssignment,
	vacationPolicyExpiryClassification,
} = await import("@/db/schema");
const { createLifecycleDatabaseFixture } =
	await import("@/lib/employee-lifecycle/testing/database.test.fixture");
const { mondayToFriday } = await import("../absence-days");
const { loadVacationBalances } = await import("../vacation-balance-store");
const { commitAnnualVacationCarryover, expireCommittedVacationCarryover } =
	await import("../vacation-carryover");
const { findYearsExceedingBalance } = await import("../vacation-year-balance-store");
const {
	changeSevereDisabilityPeriod,
	recordSevereDisabilityPeriod,
	setSevereDisabilityAlreadyGrantedDays,
} = await import("./severe-disability");
const { loadEmployeesPeriodsAsOf } = await import("./store");
const { loadEmployeesAlreadyGrantedAsOf } = await import("./already-granted-store");
const { listSevereDisabilityLeaveDifferences, reviewSevereDisabilityLeaveDifference } =
	await import("./retroactive-review");
const { SevereDisabilityLeaveReviewRefusal } = await import("./types");
const { SEVERE_DISABILITY_AUDIT_ENTITY_TYPE } = await import("./audit-entity");
const { accrueVacationPeriods } = await import("../vacation-accrual");
const { loadLeaveExpiryHistory } = await import("../leave-notice-correction-store");
const { additionalLeaveVisibility } = await import("./additional-leave-visibility");
const { absencesCollector } = await import("@/lib/personal-data-export/collectors/absences");

describe("retroactive severe disability status in committed years (#2141)", () => {
	let fixture: LifecycleDatabaseFixture;
	let worker: SeededEmployee;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01' where organization_id=$1",
			[fixture.organizationId],
		);
		worker = await fixture.seedEmployee({ startDate: new Date("2020-01-01T00:00:00.000Z") });
	});
	afterEach(async () => {
		await fixture?.close();
	});

	/** A German-designated company default policy from 2025: 30 days, carryover of up to 10. */
	async function germanPolicy() {
		const [created] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Vacation ${randomUUID()}`,
				startDate: "2025-01-01",
				isCompanyDefault: true,
				defaultAnnualDays: "30",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				allowCarryover: true,
				maxCarryoverDays: "10",
				carryoverExpiryMonths: 3,
				createdBy: fixture.ownerUserId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId: created.id,
			expiryRules: "german",
			classifiedBy: fixture.ownerUserId,
		});
		return created.id;
	}

	async function recordStatus(validFrom: string, validUntil: string | null = null) {
		await recordSevereDisabilityPeriod(
			{
				organizationId: fixture.organizationId,
				actorUserId: fixture.ownerUserId,
				employeeId: worker.employeeId,
				validFrom,
				validUntil,
			},
			{ database: fixture.db },
		);
	}

	async function commitYear(year: number) {
		const committed = await commitAnnualVacationCarryover(
			fixture.organizationId,
			year,
			fixture.ownerUserId,
			"UTC",
		);
		expect(committed.errors).toEqual([]);
	}

	async function balanceOf(year: number, currentDate?: Date) {
		const result = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [worker.employeeId],
			year,
			timezone: "UTC",
			...(currentDate ? { currentDate } : {}),
		});
		return result.balances.get(worker.employeeId);
	}

	async function carriedRows(year: number) {
		return fixture.db
			.select({
				earningYear: vacationEarningYearLeave.earningYear,
				portion: vacationEarningYearLeave.portion,
				days: vacationEarningYearLeave.days,
				forfeitedDays: vacationEarningYearLeave.forfeitedDays,
				expiredAt: vacationEarningYearLeave.expiredAt,
			})
			.from(vacationEarningYearLeave)
			.where(
				and(
					eq(vacationEarningYearLeave.employeeId, worker.employeeId),
					eq(vacationEarningYearLeave.receivingYear, year),
				),
			);
	}

	const clockAt = (iso: string) => ({ nowInstant: () => Temporal.Instant.from(iso) });

	function differences(actorUserId = fixture.ownerUserId, at = "2027-02-15T09:00:00Z") {
		return listSevereDisabilityLeaveDifferences(
			{ organizationId: fixture.organizationId, actorUserId, employeeId: worker.employeeId },
			{ database: fixture.db, clock: clockAt(at) },
		);
	}

	function review(
		input: {
			earningYear: number;
			baselineDays: number;
			derivedDays: number;
			decision: "restored" | "not_restored";
			reasonCode?: "granted_outside_z8" | "status_not_confirmed" | "earlier_entry_corrected" | null;
		},
		actorUserId = fixture.ownerUserId,
		at = "2027-02-15T09:00:00Z",
	) {
		return reviewSevereDisabilityLeaveDifference(
			{
				organizationId: fixture.organizationId,
				actorUserId,
				employeeId: worker.employeeId,
				reasonCode: null,
				...input,
			},
			{ database: fixture.db, clock: clockAt(at) },
		);
	}

	// The year is committed without a snapshot row: § 208 ships with this review, so it counted 0,
	// and a status recorded later makes the whole amount a pending difference (#2141 review).
	it("leaves committed carryover unchanged and shows the difference pending HR review", async () => {
		await germanPolicy();
		await commitYear(2026);
		const committedRows = await carriedRows(2027);
		const committedSource = await balanceOf(2026);
		const committedReceiving = await balanceOf(2027);

		// Recognised in 2027 from 1 July 2026: six full months, 3 days for 2026.
		await recordStatus("2026-07-01");

		expect(await carriedRows(2027)).toEqual(committedRows);
		// The committed year keeps its amount; 2027 is open and gains its own 5 days only.
		expect(await balanceOf(2026)).toMatchObject({
			totalDays: committedSource?.totalDays,
			remainingDays: committedSource?.remainingDays,
		});
		expect((await balanceOf(2027))?.totalDays).toBe((committedReceiving?.totalDays ?? 0) + 5);
		expect(await differences()).toEqual([
			expect.objectContaining({
				employeeId: worker.employeeId,
				earningYear: 2026,
				committedDays: 0,
				derivedDays: 3,
				differenceDays: 3,
				review: null,
			}),
		]);
	});

	it("keeps the pending difference out of the available balance and requests", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-07-01");
		const check = (endDate: string) =>
			findYearsExceedingBalance(fixture.db, {
				organizationId: fixture.organizationId,
				employeeId: worker.employeeId,
				absence: {
					startDate: "2026-03-02",
					startPeriod: "full_day",
					endDate,
					endPeriod: "full_day",
				},
				isWorkingDay: mondayToFriday,
				currentDate: new Date("2027-02-01T00:00:00.000Z"),
			});

		// 2 March to 10 April 2026: 30 working days, all the committed year holds.
		expect(await check("2026-04-10")).toEqual([]);
		// Through 15 April: 33 days would need the 3 pending days.
		expect((await check("2026-04-15")).map((impact) => impact.year)).toEqual([2026]);
	});

	it("credits a restoration once in its earning year, German-protected and never expiring", async () => {
		const policyId = await germanPolicy();
		await commitYear(2026);
		const before = await balanceOf(2027);
		await recordStatus("2026-07-01");
		const receivingWithOwn = await balanceOf(2027);

		const restored = await review({
			earningYear: 2026,
			baselineDays: 0,
			derivedDays: 3,
			decision: "restored",
		});
		expect(restored).toMatchObject({ restoredDays: 3, restoredIntoYear: 2027 });

		// The committed year and its carryover stay as committed; 2027 gains the 3 days once.
		expect((await balanceOf(2026))?.totalDays).toBe(30);
		const receiving = await balanceOf(2027);
		expect(receiving?.totalDays).toBe((receivingWithOwn?.totalDays ?? 0) + 3);
		expect(receiving?.totalDays).toBe((before?.totalDays ?? 0) + 5 + 3);
		expect(receiving?.earningYears).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					earningYear: 2026,
					earningPolicyId: policyId,
					protection: "german_protection",
					days: 3,
					expiryDate: null,
				}),
			]),
		);
		expect(await differences()).toEqual([
			expect.objectContaining({
				earningYear: 2026,
				committedDays: 0,
				derivedDays: 3,
				differenceDays: 3,
				review: expect.objectContaining({
					decision: "restored",
					restoredDays: 3,
					restoredIntoYear: 2027,
				}),
			}),
		]);

		// Decided once: a second review of the same difference is refused.
		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" }),
		).rejects.toMatchObject({ code: "already_reviewed" });
		expect((await balanceOf(2027))?.totalDays).toBe(receiving?.totalDays);

		// Carried on at the next year-end, the restored days keep their earning year and never expire.
		await commitYear(2027);
		const afterDeadline = new Date("2028-06-01T00:00:00.000Z");
		await expireCommittedVacationCarryover(
			fixture.organizationId,
			fixture.ownerUserId,
			afterDeadline,
			"UTC",
		);
		const restoredRow = (await balanceOf(2028, afterDeadline))?.earningYears?.find(
			(row) => row.earningYear === 2026 && row.portion === "statutory",
		);
		expect(restoredRow).toMatchObject({
			days: 3,
			remainingDays: 3,
			protection: "german_protection",
			expired: false,
			expiryDate: null,
		});
	});

	it("refuses racing decisions of one difference but one", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-07-01");

		const outcomes = await Promise.allSettled([
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" }),
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" }),
		]);
		expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
		const refused = outcomes.find((outcome) => outcome.status === "rejected");
		expect(refused?.status === "rejected" && refused.reason).toBeInstanceOf(
			SevereDisabilityLeaveReviewRefusal,
		);
	});

	it("names why no restoration is made from fixed reasons and audits years and day counts only", async () => {
		await germanPolicy();
		await commitYear(2026);
		const before = await balanceOf(2027);
		await recordStatus("2026-07-01");

		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "not_restored" }),
		).rejects.toMatchObject({ code: "reason_required" });
		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 2, decision: "restored" }),
		).rejects.toMatchObject({ code: "difference_changed" });
		await review({
			earningYear: 2026,
			baselineDays: 0,
			derivedDays: 3,
			decision: "not_restored",
			reasonCode: "granted_outside_z8",
		});

		expect((await balanceOf(2027))?.totalDays).toBe((before?.totalDays ?? 0) + 5);
		expect(await differences()).toEqual([
			expect.objectContaining({
				earningYear: 2026,
				review: expect.objectContaining({
					decision: "not_restored",
					restoredDays: 0,
					reasonCode: "granted_outside_z8",
				}),
			}),
		]);
		// The database refuses a note on a restoration and free text on a refusal.
		await expect(
			fixture.pool.query(
				`insert into severe_disability_leave_review (organization_id, employee_id, earning_year, committed_days, derived_days, difference_days, reviewed_through_days, decision, restored_days, restored_into_year, reason_code)
				 values ($1, $2, 2026, 3, 4, 1, 4, 'restored', 1, 2027, 'granted_outside_z8')`,
				[fixture.organizationId, worker.employeeId],
			),
		).rejects.toThrow(/outcome_check/);
		await expect(
			fixture.pool.query(
				`insert into severe_disability_leave_review (organization_id, employee_id, earning_year, committed_days, derived_days, difference_days, reviewed_through_days, decision, reason_code)
				 values ($1, $2, 2026, 3, 4, 1, 4, 'not_restored', 'Diagnosis changed')`,
				[fixture.organizationId, worker.employeeId],
			),
		).rejects.toThrow(/reason_code_check/);
		const entries = await fixture.db
			.select()
			.from(auditLog)
			.where(
				and(
					eq(auditLog.organizationId, fixture.organizationId),
					eq(auditLog.action, "severe_disability_period.leave_reviewed"),
				),
			);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			entityType: SEVERE_DISABILITY_AUDIT_ENTITY_TYPE,
			employeeId: worker.employeeId,
		});
		expect(JSON.parse(entries[0].metadata ?? "{}")).toEqual({
			earningYear: 2026,
			committedDays: 0,
			derivedDays: 3,
			differenceDays: 3,
			restoredDays: 0,
			restoredIntoYear: null,
			sequence: expect.any(Number),
		});

		// The employee's personal data export holds the decision.
		const collected = await absencesCollector.collect(fixture.db, {
			organizationId: fixture.organizationId,
			employeeId: worker.employeeId,
			userId: worker.userId,
			kind: "employee",
		});
		const part = collected.parts.find(
			(candidate) => candidate.key === "severe_disability_leave_reviews",
		);
		expect(part?.kind === "table" && part.rows).toEqual([
			expect.objectContaining({
				earning_year: 2026,
				difference_days: 3,
				decision: "not_restored",
				restored_days: 0,
				reason_code: "granted_outside_z8",
			}),
		]);
	});

	it("raises only the new surplus when the record reaches further back after a decision", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-07-01");
		await review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" });

		// Now known to hold all of 2026: 5 days, of which 3 are decided.
		await fixture.pool.query(
			"update employee_severe_disability_period set valid_from = DATE '2025-03-01' where employee_id = $1",
			[worker.employeeId],
		);
		expect(await differences()).toEqual([
			expect.objectContaining({ committedDays: 0, differenceDays: 3, review: expect.anything() }),
			expect.objectContaining({
				committedDays: 3,
				derivedDays: 5,
				differenceDays: 2,
				review: null,
			}),
		]);
		await review({ earningYear: 2026, baselineDays: 3, derivedDays: 5, decision: "restored" });
		expect((await balanceOf(2026))?.totalDays).toBe(30);
		expect(
			(await balanceOf(2027))?.earningYears
				?.filter((row) => row.earningYear === 2026 && row.portion === "statutory")
				.reduce((sum, row) => sum + row.days, 0),
		).toBe(5);
	});

	/** Runs `work` with the app's Date at `instant` (audit timestamps follow it). */
	async function atTime<T>(instant: string, work: () => Promise<T>): Promise<T> {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(instant));
		try {
			return await work();
		} finally {
			vi.useRealTimers();
		}
	}

	describe("a closed year with accrual postings but no transfer", () => {
		async function postedYear() {
			const [created] = await fixture.db
				.insert(vacationAllowance)
				.values({
					organizationId: fixture.organizationId,
					name: `Accrual ${randomUUID()}`,
					startDate: "2025-01-01",
					isCompanyDefault: true,
					defaultAnnualDays: "24",
					statutoryMinimumDays: "20",
					accrualType: "monthly",
					createdBy: fixture.ownerUserId,
				})
				.returning();
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules: "german",
				classifiedBy: fixture.ownerUserId,
			});
			await accrueVacationPeriods(fixture.organizationId, {
				year: 2026,
				months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
			});
		}
		const inJanuary = new Date("2027-01-20T00:00:00.000Z");

		it("is committed: a status recorded after the close is reviewed, not spendable", async () => {
			await postedYear();
			await atTime("2027-01-15T09:00:00Z", () => recordStatus("2026-07-01"));

			expect((await balanceOf(2026, inJanuary))?.totalDays).toBe(24);
			const check = (endDate: string) =>
				findYearsExceedingBalance(fixture.db, {
					organizationId: fixture.organizationId,
					employeeId: worker.employeeId,
					absence: {
						startDate: "2026-03-02",
						startPeriod: "full_day",
						endDate,
						endPeriod: "full_day",
					},
					isWorkingDay: mondayToFriday,
					currentDate: inJanuary,
				});
			// 2 March to 2 April 2026: 24 working days; through 7 April: 27 would need the 3 pending.
			expect(await check("2026-04-02")).toEqual([]);
			expect((await check("2026-04-07")).map((impact) => impact.year)).toEqual([2026]);
			expect(await differences()).toEqual([
				expect.objectContaining({
					earningYear: 2026,
					committedDays: 0,
					derivedDays: 3,
					differenceDays: 3,
					review: null,
				}),
			]);
		});

		/** The days HR states 2026 already includes; its custom allowance is the basis. */
		async function stateAlreadyGranted(days: number) {
			await setSevereDisabilityAlreadyGrantedDays(
				{
					organizationId: fixture.organizationId,
					actorUserId: fixture.ownerUserId,
					employeeId: worker.employeeId,
					leaveYear: 2026,
					days,
				},
				{ database: fixture.db },
			);
		}
		async function postedYearWithBasis() {
			await postedYear();
			await fixture.db
				.insert(employeeVacationAllowance)
				.values({ employeeId: worker.employeeId, year: 2026, customAnnualDays: "24" });
		}

		it("keeps its baseline when the stated days drop after the close: 5 − 2, later 0", async () => {
			await postedYearWithBasis();
			await atTime("2026-12-15T09:00:00Z", async () => {
				await recordStatus("2024-05-01");
				await stateAlreadyGranted(2);
			});
			const atClose = (await balanceOf(2026, inJanuary))?.totalDays;
			await atTime("2027-01-15T09:00:00Z", () => stateAlreadyGranted(0));

			// The committed year keeps its 3 days; the 2 days no longer stated go to review.
			expect((await balanceOf(2026, inJanuary))?.totalDays).toBe(atClose);
			expect(await differences()).toEqual([
				expect.objectContaining({
					earningYear: 2026,
					committedDays: 3,
					derivedDays: 5,
					differenceDays: 2,
					review: null,
				}),
			]);
		});

		it("keeps its baseline when days are stated after the close: 5, later 5 − 2", async () => {
			await postedYearWithBasis();
			await atTime("2026-12-15T09:00:00Z", () => recordStatus("2024-05-01"));
			const atClose = (await balanceOf(2026, inJanuary))?.totalDays;
			await atTime("2027-01-15T09:00:00Z", () => stateAlreadyGranted(2));

			// A later statement never lowers the committed year.
			expect((await balanceOf(2026, inJanuary))?.totalDays).toBe(atClose);
			expect(await differences()).toEqual([]);
		});

		it("keeps counting a status recorded before the close", async () => {
			await postedYear();
			await atTime("2026-12-15T09:00:00Z", () => recordStatus("2026-07-01"));

			expect((await balanceOf(2026, inJanuary))?.totalDays).toBe(27);
			expect(await differences()).toEqual([]);
		});
	});

	describe("the year a restoration counts in", () => {
		it("is the next year when the earning year was committed early, in December", async () => {
			await germanPolicy();
			await commitYear(2026);
			await recordStatus("2026-07-01");

			const restored = await review(
				{ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" },
				fixture.ownerUserId,
				"2026-12-28T09:00:00Z",
			);
			expect(restored.restoredIntoYear).toBe(2027);
		});

		it("skips the decision's own year once its carryover is committed", async () => {
			await germanPolicy();
			await commitYear(2026);
			await recordStatus("2026-07-01");
			await commitYear(2027);

			const restored = await review(
				{ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" },
				fixture.ownerUserId,
				"2027-12-20T09:00:00Z",
			);
			expect(restored.restoredIntoYear).toBe(2028);
			expect(
				(await balanceOf(2028))?.earningYears?.find(
					(row) => row.earningYear === 2026 && row.portion === "statutory",
				),
			).toMatchObject({ days: 3 });
		});
	});

	it("keeps a committed year's days when fresh derivation is skipped, alone or with colleagues", async () => {
		await germanPolicy();
		await recordStatus("2024-05-01");
		await commitYear(2026);
		// The employee alone moves to a policy following its own terms for 2026, after the commit.
		const [ownTerms] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Own terms ${randomUUID()}`,
				startDate: "2025-01-01",
				defaultAnnualDays: "30",
				statutoryMinimumDays: "20",
				accrualType: "annual",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId: ownTerms.id,
			expiryRules: "policy_terms",
			classifiedBy: fixture.ownerUserId,
		});
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId: ownTerms.id,
			assignmentType: "employee",
			employeeId: worker.employeeId,
			effectiveStartDate: "2026-01-01",
			createdBy: fixture.ownerUserId,
		});
		const colleague = await fixture.seedEmployee({
			startDate: new Date("2020-01-01T00:00:00.000Z"),
		});

		for (const employeeIds of [[worker.employeeId], [worker.employeeId, colleague.employeeId]]) {
			const result = await loadVacationBalances(fixture.db, {
				organizationId: fixture.organizationId,
				employeeIds,
				year: 2026,
				timezone: "UTC",
			});
			expect(result.additionalLeave.get(worker.employeeId)?.days, String(employeeIds.length)).toBe(
				5,
			);
			expect(result.balances.get(worker.employeeId)?.totalDays).toBe(35);
		}
	});

	it("refuses a stale form and waits for the record's lock", async () => {
		await germanPolicy();
		await commitYear(2026);
		// November and December: 10/12 day, rounded up to 1.
		await recordStatus("2026-11-01");
		await review({ earningYear: 2026, baselineDays: 0, derivedDays: 1, decision: "restored" });
		// From September: 4 months, 1.67 → 2; a newer surplus of the same size, 1 day.
		await fixture.pool.query(
			"update employee_severe_disability_period set valid_from = DATE '2026-09-01' where employee_id = $1",
			[worker.employeeId],
		);
		// A form still showing the decided difference never decides the newer one.
		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 1, decision: "restored" }),
		).rejects.toBeInstanceOf(SevereDisabilityLeaveReviewRefusal);
		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 2, decision: "restored" }),
		).rejects.toMatchObject({ code: "difference_changed" });
		expect(await differences()).toEqual([
			expect.objectContaining({ committedDays: 0, review: expect.anything() }),
			expect.objectContaining({ committedDays: 1, derivedDays: 2, review: null }),
		]);

		// A status write in flight holds the record's lock: the decision waits for it.
		const holder = await fixture.pool.connect();
		try {
			await holder.query("begin");
			await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`severe-disability:${fixture.organizationId}:${worker.employeeId}`,
			]);
			let settled = false;
			const decision = review({
				earningYear: 2026,
				baselineDays: 1,
				derivedDays: 2,
				decision: "restored",
			}).finally(() => {
				settled = true;
			});
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(settled).toBe(false);
			await holder.query("commit");
			await expect(decision).resolves.toMatchObject({ restoredDays: 1 });
		} finally {
			holder.release();
		}
	});

	it("refuses a stale form as changed once its difference vanished", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-11-01");
		expect(await differences()).toEqual([expect.objectContaining({ differenceDays: 1 })]);
		await fixture.pool.query(
			"delete from employee_severe_disability_period where employee_id = $1",
			[worker.employeeId],
		);
		await expect(
			review({ earningYear: 2026, baselineDays: 0, derivedDays: 1, decision: "restored" }),
		).rejects.toMatchObject({ code: "difference_changed" });
	});

	describe("the record's write sequence", () => {
		const recordScope = () => ({
			organizationId: fixture.organizationId,
			actorUserId: fixture.ownerUserId,
			employeeId: worker.employeeId,
		});
		async function sequences() {
			const { rows } = await fixture.pool.query<{ sequence: number }>(
				`select ((metadata)::jsonb ->> 'sequence')::integer as sequence from audit_log
				 where employee_id = $1 and entity_type = $2 order by timestamp, id`,
				[worker.employeeId, SEVERE_DISABILITY_AUDIT_ENTITY_TYPE],
			);
			return rows.map((row) => row.sequence);
		}
		/** Rewrites the audit rows after `after` in reverse sequence, so they come back reversed. */
		async function reverseRowsAfter(after: string) {
			await fixture.pool.query(
				`with moved as (delete from audit_log where employee_id = $1 and timestamp > $2 returning *)
				 insert into audit_log select * from moved
				 order by ((metadata)::jsonb ->> 'sequence')::integer desc`,
				[worker.employeeId, after],
			);
		}

		/**
		 * A closed, posted 2026: the status from 2024 (5 days) and nothing stated at the close; in
		 * one millisecond of January 2027, A → B → C → B for the period and 0 → 2 → 1 → 2 days.
		 */
		async function repeatedValuesAfterTheClose() {
			const [created] = await fixture.db
				.insert(vacationAllowance)
				.values({
					organizationId: fixture.organizationId,
					name: `Accrual ${randomUUID()}`,
					startDate: "2025-01-01",
					isCompanyDefault: true,
					defaultAnnualDays: "24",
					statutoryMinimumDays: "20",
					accrualType: "monthly",
					createdBy: fixture.ownerUserId,
				})
				.returning();
			await fixture.db.insert(vacationPolicyExpiryClassification).values({
				organizationId: fixture.organizationId,
				policyId: created.id,
				expiryRules: "german",
				classifiedBy: fixture.ownerUserId,
			});
			await accrueVacationPeriods(fixture.organizationId, {
				year: 2026,
				months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
			});
			await fixture.db
				.insert(employeeVacationAllowance)
				.values({ employeeId: worker.employeeId, year: 2026, customAnnualDays: "24" });
			const { id } = await atTime("2026-12-15T09:00:00.000Z", () =>
				recordSevereDisabilityPeriod(
					{
						...recordScope(),
						validFrom: "2024-05-01",
						validUntil: null,
					},
					{ database: fixture.db },
				),
			);
			const atClose = await balanceOf(2026, new Date("2027-01-20T00:00:00.000Z"));
			await atTime("2027-01-11T09:00:00.000Z", async () => {
				for (const validFrom of ["2026-07-01", "2026-03-01", "2026-07-01"])
					await changeSevereDisabilityPeriod(
						{
							...recordScope(),
							periodId: id,
							validFrom,
							validUntil: null,
						},
						{ database: fixture.db },
					);
				for (const days of [2, 1, 2])
					await setSevereDisabilityAlreadyGrantedDays(
						{ ...recordScope(), leaveYear: 2026, days },
						{ database: fixture.db },
					);
			});
			return { id, atClose };
		}

		it("rebuilds the year-end baseline from writes sharing a millisecond, whatever the row order", async () => {
			const { id, atClose } = await repeatedValuesAfterTheClose();
			const close = { organizationId: fixture.organizationId, employeeIds: [worker.employeeId] };
			const at = new Date("2026-12-31T23:59:59.999Z");
			for (const order of ["as written", "reversed"]) {
				if (order === "reversed") await reverseRowsAfter("2027-01-01T00:00:00Z");
				expect(
					await loadEmployeesPeriodsAsOf(fixture.db, {
						...close,
						at,
						from: "2026-01-01",
						until: "2026-12-31",
					}),
					order,
				).toEqual({
					periods: [expect.objectContaining({ id, validFrom: "2024-05-01", validUntil: null })],
					ambiguous: new Set(),
				});
				expect(
					await loadEmployeesAlreadyGrantedAsOf(fixture.db, { ...close, at, leaveYear: 2026 }),
					order,
				).toEqual({ days: new Map(), ambiguous: new Set() });
				// The committed year keeps its 5 days; the record now derives 3 − 2 = 1 below them.
				expect(
					(await balanceOf(2026, new Date("2027-01-20T00:00:00.000Z")))?.totalDays,
					order,
				).toBe(atClose?.totalDays);
				expect(await differences(), order).toEqual([]);
			}
		});

		it("fails closed: writes that cannot be ordered leave the baseline unknown, for review", async () => {
			const { atClose } = await repeatedValuesAfterTheClose();
			// Two writes after the close share a sequence.
			await fixture.pool.query(
				`update audit_log set metadata = jsonb_set((metadata)::jsonb, '{sequence}', '2')::text
				 where employee_id = $1 and ((metadata)::jsonb ->> 'sequence')::integer = 3`,
				[worker.employeeId],
			);
			// No guess: the year counts none of the 5 days, and the whole derivation awaits HR.
			expect((await balanceOf(2026, new Date("2027-01-20T00:00:00.000Z")))?.totalDays).toBe(
				(atClose?.totalDays ?? 0) - 5,
			);
			expect(await differences()).toEqual([
				expect.objectContaining({ earningYear: 2026, committedDays: 0, review: null }),
			]);
		});

		it("fails closed on a number shared across a status change and a statement", async () => {
			const { atClose } = await repeatedValuesAfterTheClose();
			// Periods 2, 3, 4 and statements 5, 6, 7 after the close: give the first statement 2.
			await fixture.pool.query(
				`update audit_log set metadata = jsonb_set((metadata)::jsonb, '{sequence}', '2')::text
				 where employee_id = $1 and ((metadata)::jsonb ->> 'sequence')::integer = 5`,
				[worker.employeeId],
			);
			expect((await balanceOf(2026, new Date("2027-01-20T00:00:00.000Z")))?.totalDays).toBe(
				(atClose?.totalDays ?? 0) - 5,
			);
			expect(await differences()).toEqual([
				expect.objectContaining({ earningYear: 2026, committedDays: 0, review: null }),
			]);
		});

		it("gives concurrent writers distinct, increasing numbers", async () => {
			await germanPolicy();
			await Promise.all([
				recordSevereDisabilityPeriod(
					{
						...recordScope(),
						validFrom: "2025-01-01",
						validUntil: "2025-06-30",
					},
					{ database: fixture.db },
				),
				recordSevereDisabilityPeriod(
					{
						...recordScope(),
						validFrom: "2026-01-01",
						validUntil: "2026-06-30",
					},
					{ database: fixture.db },
				),
				recordSevereDisabilityPeriod(
					{
						...recordScope(),
						validFrom: "2027-01-01",
						validUntil: null,
					},
					{ database: fixture.db },
				),
			]);
			expect((await sequences()).toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
		});
	});
	it("shows a restoration in the balance history only when asked for a permitted viewer", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-07-01");
		await review({ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" });
		const history = (include: boolean) =>
			loadLeaveExpiryHistory(fixture.db, {
				organizationId: fixture.organizationId,
				employeeId: worker.employeeId,
				includeSevereDisabilityRestorations: include,
			});

		expect(await history(true)).toEqual([
			expect.objectContaining({
				kind: "severe_disability_restoration",
				at: new Date("2027-02-15T09:00:00Z"),
				earningYear: 2026,
				days: 3,
				restoredIntoYear: 2027,
			}),
		]);
		expect(await history(false)).toEqual([]);
		// Only the employee and permission holders get it: a manager is a totals-only viewer.
		const manager = await fixture.seedEmployee();
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		const scope = { organizationId: fixture.organizationId, employeeId: worker.employeeId };
		expect(
			(await additionalLeaveVisibility(fixture.db, { ...scope, viewerUserId: worker.userId }))
				.seesComponents,
		).toBe(true);
		expect(
			(await additionalLeaveVisibility(fixture.db, { ...scope, viewerUserId: manager.userId }))
				.seesComponents,
		).toBe(false);
	});

	describe("with days HR states were already granted (#2140)", () => {
		function alreadyGranted(days: number) {
			return setSevereDisabilityAlreadyGrantedDays(
				{
					organizationId: fixture.organizationId,
					actorUserId: fixture.ownerUserId,
					employeeId: worker.employeeId,
					leaveYear: 2026,
					days,
				},
				{ database: fixture.db },
			);
		}

		/** 2026 committed with 1 § 208 day; the status then known to hold all year: 5 derived. */
		async function committedWithOneDay() {
			await germanPolicy();
			// The basis for stating already granted days: a custom allowance of 2026.
			await fixture.db
				.insert(employeeVacationAllowance)
				.values({ employeeId: worker.employeeId, year: 2026, customAnnualDays: "30" });
			// November and December: 10/12 day, rounded up to 1.
			await recordStatus("2026-11-01");
			await commitYear(2026);
			await fixture.pool.query(
				"update employee_severe_disability_period set valid_from = DATE '2024-05-01' where employee_id = $1",
				[worker.employeeId],
			);
		}

		it("nets them before comparing: 5 derived, 2 already granted, 1 committed → 2 pending", async () => {
			await committedWithOneDay();
			await alreadyGranted(2);

			expect(await differences()).toEqual([
				expect.objectContaining({
					earningYear: 2026,
					committedDays: 1,
					derivedDays: 3,
					differenceDays: 2,
					review: null,
				}),
			]);
			// The committed year still counts its 1 day.
			expect((await balanceOf(2026))?.totalDays).toBe(31);
		});

		it("changes the pending difference at once when the stated days change", async () => {
			await committedWithOneDay();
			expect(await differences()).toEqual([expect.objectContaining({ differenceDays: 4 })]);
			await alreadyGranted(3);
			expect(await differences()).toEqual([
				expect.objectContaining({ committedDays: 1, derivedDays: 2, differenceDays: 1 }),
			]);
			// A form opened before the change no longer decides.
			await expect(
				review({ earningYear: 2026, baselineDays: 1, derivedDays: 5, decision: "restored" }),
			).rejects.toMatchObject({ code: "difference_changed" });
			// Fully offset beyond the committed day: nothing is pending.
			await alreadyGranted(4);
			expect(await differences()).toEqual([]);
		});

		it("leaves a year committed by its transfer on its snapshot when days are stated later", async () => {
			await germanPolicy();
			await fixture.db
				.insert(employeeVacationAllowance)
				.values({ employeeId: worker.employeeId, year: 2026, customAnnualDays: "30" });
			await recordStatus("2024-05-01");
			await commitYear(2026);
			const committed = (await balanceOf(2026))?.totalDays;

			await alreadyGranted(2);
			expect((await balanceOf(2026))?.totalDays).toBe(committed);
			expect(committed).toBe(35);
			expect(await differences()).toEqual([]);
		});

		it("waits for the record's lock before stating them, like status writes and decisions", async () => {
			await committedWithOneDay();
			const holder = await fixture.pool.connect();
			try {
				await holder.query("begin");
				await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
					`severe-disability:${fixture.organizationId}:${worker.employeeId}`,
				]);
				let settled = false;
				const write = alreadyGranted(2).finally(() => {
					settled = true;
				});
				await new Promise((resolve) => setTimeout(resolve, 500));
				expect(settled).toBe(false);
				await holder.query("commit");
				await write;
			} finally {
				holder.release();
			}
			expect(await differences()).toEqual([expect.objectContaining({ differenceDays: 2 })]);
		});
	});

	it("stacks on the accrual floor: floor tops up accrual, § 208 on top, restored days apart", async () => {
		// A minor (14 on 1 January 2027: youth minimum 25 days) on a German 20-day monthly policy,
		// leaving on 31 July 2027 after the waiting period: seven accrued shares, floored at 25.
		const [policy] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: `Monthly ${randomUUID()}`,
				startDate: "2027-01-01",
				defaultAnnualDays: "20",
				statutoryMinimumDays: "20",
				accrualType: "monthly",
				createdBy: fixture.ownerUserId,
			})
			.returning();
		await fixture.db.insert(vacationPolicyExpiryClassification).values({
			organizationId: fixture.organizationId,
			policyId: policy.id,
			expiryRules: "german",
			classifiedBy: fixture.ownerUserId,
		});
		const minor = await fixture.seedEmployee({
			withPeriod: false,
			isActive: false,
			startDate: new Date("2020-01-01T00:00:00.000Z"),
			endDate: new Date("2027-07-31T00:00:00.000Z"),
		});
		await fixture.pool.query("update employee set birthday=$1 where id=$2", [
			new Date("2012-06-01T00:00:00.000Z"),
			minor.employeeId,
		]);
		await fixture.db.insert(vacationPolicyAssignment).values({
			organizationId: fixture.organizationId,
			policyId: policy.id,
			assignmentType: "employee",
			employeeId: minor.employeeId,
			effectiveStartDate: "2027-01-01",
			createdBy: fixture.ownerUserId,
		});
		await accrueVacationPeriods(fixture.organizationId, {
			year: 2027,
			months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
		});
		const read = async () =>
			(
				await loadVacationBalances(fixture.db, {
					organizationId: fixture.organizationId,
					employeeIds: [minor.employeeId],
					year: 2027,
					timezone: "UTC",
					currentDate: new Date("2027-08-15T00:00:00.000Z"),
				})
			).balances.get(minor.employeeId);
		expect(await read()).toMatchObject({ totalDays: 25 });

		// Status all year: one working week, in full after the waiting period (left after 30 June).
		await recordSevereDisabilityPeriod(
			{
				organizationId: fixture.organizationId,
				actorUserId: fixture.ownerUserId,
				employeeId: minor.employeeId,
				validFrom: "2024-05-01",
				validUntil: null,
			},
			{ database: fixture.db },
		);
		// And 3 days of a 2026 difference HR restored into 2027.
		await fixture.pool.query(
			`insert into severe_disability_leave_review (organization_id,employee_id,earning_year,earning_policy_id,committed_days,derived_days,difference_days,reviewed_through_days,decision,restored_days,restored_into_year,decided_by)
			 values ($1,$2,2026,$3,0,3,3,3,'restored',3,2027,$4)`,
			[fixture.organizationId, minor.employeeId, policy.id, fixture.ownerUserId],
		);

		const balance = await read();
		// 25 floored accrual + 5 § 208 + 3 restored: the floor never absorbs either.
		expect(balance).toMatchObject({ totalDays: 33, remainingDays: 33 });
		expect(balance?.allowance?.accrualFloorDays).toBe(25);
		expect(balance?.earningYears).toEqual([
			expect.objectContaining({
				earningYear: 2026,
				portion: "statutory",
				protection: "german_protection",
				days: 3,
				expiryDate: null,
			}),
		]);
	});

	it("lets only holders of the severe disability permission see and review differences", async () => {
		await germanPolicy();
		await commitYear(2026);
		await recordStatus("2026-07-01");
		const manager = await fixture.seedEmployee();
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);

		expect(await differences(manager.userId)).toBeNull();
		expect(await differences(worker.userId)).toBeNull();
		await expect(
			review(
				{ earningYear: 2026, baselineDays: 0, derivedDays: 3, decision: "restored" },
				manager.userId,
			),
		).rejects.toMatchObject({ code: "not_allowed" });
		expect(await differences()).toEqual([expect.objectContaining({ review: null })]);
	});

	it("raises no difference for a status recorded before the year was committed", async () => {
		await germanPolicy();
		await recordStatus("2026-07-01");
		await commitYear(2026);

		expect((await balanceOf(2026))?.totalDays).toBe(33);
		expect(await differences()).toEqual([]);
		// A later shortening never rewrites the committed year.
		await fixture.pool.query(
			"update employee_severe_disability_period set valid_until = DATE '2026-08-31' where employee_id = $1",
			[worker.employeeId],
		);
		expect((await balanceOf(2026))?.totalDays).toBe(33);
		expect(await differences()).toEqual([]);
	});
});
