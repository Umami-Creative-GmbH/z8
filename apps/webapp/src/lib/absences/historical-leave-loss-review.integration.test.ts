import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	absenceCategory,
	absenceEntry,
	employeeVacationAllowance,
	vacationAllowance,
	vacationCarryoverTransfer,
	vacationEarningYearLeave,
	vacationLeaveLossReview,
	vacationPolicyAssignment,
} from "@/db/schema";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const session = vi.hoisted(() => ({ userId: "", organizationId: "" }));
// The app clock (`Temporal.Now`) follows the faked Date.
vi.mock("temporal-polyfill", async (original) =>
	(await import("@/test/integration-harness")).temporalPolyfill(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: session.userId, role: "user", email: "loss-review@test.invalid" },
				session: {
					id: session.userId,
					userId: session.userId,
					activeOrganizationId: session.organizationId,
				},
			}),
		},
	},
}));
vi.mock("@/lib/queue", async (original) =>
	(await import("@/test/integration-harness")).calendarSyncQueue(original),
);
vi.mock("@/lib/notifications/triggers", async (original) =>
	(await import("@/test/integration-harness")).notificationTriggers(original),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);
vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);

const { calculateAnnualCarryover, expireCarryoverDays } = await import("./vacation.service");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { classifyVacationPolicyExpiryRules } =
	await import("@/app/[locale]/(app)/settings/vacation/expiry-classification-actions");
const { listHistoricalLeaveLosses, reviewHistoricalLeaveLoss } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-loss-review-actions");
const { requestAbsenceEffect } =
	await import("@/app/[locale]/(app)/absences/request-absence-effect");

const BERLIN = "Europe/Berlin";
const LAST_VALID_INSTANT = new Date("2028-06-30T21:59:59.999Z");
const AFTER_DEADLINE = new Date("2028-07-01T00:00:00Z");
/** Review happens in August 2028 (organization-local year 2028). */
const REVIEW_TIME = new Date("2028-08-01T08:00:00Z");

describe("historical leave loss review (#2087)", () => {
	vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
	let memberUserId: string;
	let categoryId: string;

	beforeEach(async () => {
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01', calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
		await fixture.pool.query("update organization set timezone=$2 where id=$1", [
			fixture.organizationId,
			BERLIN,
		]);
		const person = await fixture.seedEmployee({
			role: "member",
			startDate: new Date("2020-01-01T00:00:00Z"),
			withPeriod: false,
		});
		employeeId = person.employeeId;
		employeeUserId = person.userId;
		memberUserId = (await fixture.seedEmployee({ role: "member" })).userId;
		const [category] = await fixture.db
			.insert(absenceCategory)
			.values({
				organizationId: fixture.organizationId,
				name: "Vacation",
				type: "vacation",
				countsAgainstVacation: true,
				requiresApproval: false,
			})
			.returning();
		categoryId = category.id;
		session.userId = fixture.ownerUserId;
		session.organizationId = fixture.organizationId;
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	/** 24-day 2027 source policy and a 30-day 2028 receiving policy with a six-month deadline. */
	async function seedPolicies(source: { allowCarryover: boolean }) {
		const [, sourcePolicy, receiving] = await fixture.db
			.insert(vacationAllowance)
			.values([
				{
					organizationId: fixture.organizationId,
					name: "Default",
					startDate: "2026-01-01",
					isCompanyDefault: true,
					defaultAnnualDays: "30",
					statutoryMinimumDays: "20",
					accrualType: "annual" as const,
					createdBy: fixture.ownerUserId,
				},
				{
					organizationId: fixture.organizationId,
					name: "Source 2027",
					startDate: "2027-01-01",
					validUntil: "2027-12-31",
					defaultAnnualDays: "24",
					statutoryMinimumDays: "20",
					accrualType: "annual" as const,
					allowCarryover: source.allowCarryover,
					maxCarryoverDays: "7",
					createdBy: fixture.ownerUserId,
				},
				{
					organizationId: fixture.organizationId,
					name: "Receiving 2028",
					startDate: "2028-01-01",
					defaultAnnualDays: "30",
					statutoryMinimumDays: "20",
					accrualType: "annual" as const,
					allowCarryover: false,
					carryoverExpiryMonths: 6,
					createdBy: fixture.ownerUserId,
				},
			])
			.returning();
		await fixture.db.insert(vacationPolicyAssignment).values([
			{
				organizationId: fixture.organizationId,
				policyId: sourcePolicy.id,
				assignmentType: "employee" as const,
				employeeId,
				effectiveStartDate: "2027-01-01",
				effectiveEndDate: "2028-01-01",
				createdBy: fixture.ownerUserId,
			},
			{
				organizationId: fixture.organizationId,
				policyId: receiving.id,
				assignmentType: "employee" as const,
				employeeId,
				effectiveStartDate: "2028-01-01",
				createdBy: fixture.ownerUserId,
			},
		]);
		return { source: sourcePolicy, receiving };
	}

	/**
	 * What the year-end did before earning policies could be classified: carryover disallowed, so
	 * the 2027 transfer carried none of the 24 unused days.
	 */
	async function historicalDisallowedYearEnd(sourcePolicyId: string, receivingPolicyId: string) {
		await fixture.db.insert(vacationCarryoverTransfer).values({
			organizationId: fixture.organizationId,
			employeeId,
			sourceYear: 2027,
			outcome: "generated",
			days: "0",
			originalDays: "0",
			expiryDate: LAST_VALID_INSTANT,
			timezone: BERLIN,
			sourcePolicyId,
			receivingPolicyId,
			performedBy: "system-automation",
			createdAt: new Date("2027-12-31T23:00:00Z"),
		});
	}

	/**
	 * What the year-end and expiry job did before classification: seven of 24 days carried (cap 7)
	 * and expired at midnight on 1 July 2028; migration 0346 kept the expiry as a debited row.
	 */
	async function historicalCappedAndExpired(sourcePolicyId: string, receivingPolicyId: string) {
		const [allowance] = await fixture.db
			.insert(employeeVacationAllowance)
			.values({
				employeeId,
				year: 2028,
				customCarryoverDays: "0",
				updatedAt: AFTER_DEADLINE,
			})
			.returning();
		const [transfer] = await fixture.db
			.insert(vacationCarryoverTransfer)
			.values({
				organizationId: fixture.organizationId,
				employeeId,
				sourceYear: 2027,
				allowanceId: allowance.id,
				outcome: "generated",
				days: "7",
				originalDays: "7",
				expiryDate: LAST_VALID_INSTANT,
				timezone: BERLIN,
				sourcePolicyId,
				receivingPolicyId,
				performedBy: "system-automation",
				createdAt: new Date("2027-12-31T23:00:00Z"),
				expiredAt: AFTER_DEADLINE,
				expiredBy: "system-automation",
			})
			.returning();
		const [row] = await fixture.db
			.insert(vacationEarningYearLeave)
			.values({
				organizationId: fixture.organizationId,
				employeeId,
				transferId: transfer.id,
				receivingYear: 2028,
				earningYear: 2027,
				earningPolicyId: sourcePolicyId,
				portion: "all",
				days: "7",
				configuredExpiryDate: LAST_VALID_INSTANT,
				timezone: BERLIN,
				expiredDays: "7",
				expiredAt: AFTER_DEADLINE,
				expiredBy: "system-automation",
				createdAt: new Date("2027-12-31T23:00:00Z"),
			})
			.returning();
		return { transfer, row };
	}

	async function balance2028() {
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2028,
			timezone: BERLIN,
			currentDate: REVIEW_TIME,
		});
		return balances.balances.get(employeeId);
	}

	async function losses() {
		const result = await listHistoricalLeaveLosses();
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	async function requestVacation(startDate: string, endDate: string) {
		const previousUser = session.userId;
		session.userId = employeeUserId;
		try {
			return await requestAbsenceEffect({
				categoryId,
				startDate,
				endDate,
				startPeriod: "full_day",
				endPeriod: "full_day",
			});
		} finally {
			session.userId = previousUser;
		}
	}

	function reviewAt() {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(REVIEW_TIME);
	}

	it("flags the 24 days a disallowed year-end lost and makes them requestable once HR restores them to 2027", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: false });
		await historicalDisallowedYearEnd(source.id, receiving.id);
		reviewAt();

		const [loss, ...others] = await losses();
		expect(others).toEqual([]);
		expect(loss).toMatchObject({
			employeeId,
			earningYear: 2027,
			earningPolicyId: source.id,
			earningPolicyName: "Source 2027",
			days: 24,
			reason: "carryover_not_allowed",
			review: null,
		});
		expect(loss.employeeName).toEqual(expect.any(String));

		// Outstanding days stay requestable through ordinary approval while the loss is under review.
		expect((await requestVacation("2028-08-01", "2028-09-11")).success).toBe(true); // 30 days
		const beyond = await requestVacation("2028-09-12", "2028-10-13"); // 24 days
		expect(beyond).toMatchObject({ success: false });

		const restored = await reviewHistoricalLeaveLoss({
			lossKey: loss.lossKey,
			decision: "restored",
			reason: null,
		});
		expect(restored).toMatchObject({
			success: true,
			data: { decision: "restored", restoredDays: 24, restoredIntoYear: 2028 },
		});
		// The restored 2027 days are undated and older than 2028's own leave, so vacation uses them
		// first (Absences CONTEXT charge order).
		expect(await balance2028()).toMatchObject({
			totalDays: 54,
			usedDays: 30,
			remainingDays: 24,
			earningYears: [
				expect.objectContaining({
					earningYear: 2027,
					earningPolicyId: source.id,
					protection: "unclassified",
					days: 24,
					usedDays: 24,
					remainingDays: 0,
					expiryDate: null,
				}),
			],
		});

		// Repeating the restoration cannot credit the same loss twice.
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: loss.lossKey,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: false, refusal: "already_reviewed" });
		expect(await balance2028()).toMatchObject({ totalDays: 54 });

		expect((await requestVacation("2028-09-12", "2028-10-13")).success).toBe(true);
		expect(await balance2028()).toMatchObject({ usedDays: 54, remainingDays: 0, overdrawnDays: 0 });
		expect(await losses()).toEqual([
			expect.objectContaining({
				lossKey: loss.lossKey,
				review: expect.objectContaining({
					decision: "restored",
					restoredDays: 24,
					restoredIntoYear: 2028,
					decidedBy: fixture.ownerUserId,
				}),
			}),
		]);
	});

	it("flags a capped year-end and a pre-classification expiry, and restores the expired days once across concurrent decisions", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: true });
		const { row } = await historicalCappedAndExpired(source.id, receiving.id);
		reviewAt();
		expect(await balance2028()).toMatchObject({ totalDays: 30 });

		const found = await losses();
		expect(found).toHaveLength(2);
		const expired = found.find((loss) => loss.reason === "expired");
		const capped = found.find((loss) => loss.reason === "carryover_capped");
		expect(expired).toMatchObject({
			lossKey: `expired:${row.id}`,
			earningYear: 2027,
			days: 7,
			lostAt: LAST_VALID_INSTANT,
		});
		expect(capped).toMatchObject({ earningYear: 2027, days: 17, maxCarryoverDays: 7 });

		const decisions = await Promise.all(
			[1, 2].map(() =>
				reviewHistoricalLeaveLoss({
					lossKey: `expired:${row.id}`,
					decision: "restored",
					reason: "Expired before the policy was classified",
				}),
			),
		);
		expect(decisions.filter((decision) => decision.success)).toHaveLength(1);
		expect(decisions.find((decision) => !decision.success)).toMatchObject({
			refusal: "already_reviewed",
		});
		expect(await balance2028()).toMatchObject({ totalDays: 37, remainingDays: 37 });
		expect(
			await fixture.db
				.select()
				.from(vacationLeaveLossReview)
				.where(eq(vacationLeaveLossReview.organizationId, fixture.organizationId)),
		).toHaveLength(1);
	});

	it("carries restored days with their earning year and policy through the next year-end", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: true });
		// Before classification the 2027 year-end carried seven of 24 days (cap 7); none expired yet.
		const { transfer, row } = await historicalCappedAndExpired(source.id, receiving.id);
		await fixture.db
			.update(vacationEarningYearLeave)
			.set({ expiredDays: "0", expiredAt: null, expiredBy: null })
			.where(eq(vacationEarningYearLeave.id, row.id));
		await fixture.db
			.update(vacationCarryoverTransfer)
			.set({ expiredAt: null, expiredBy: null })
			.where(eq(vacationCarryoverTransfer.id, transfer.id));
		await fixture.db
			.update(employeeVacationAllowance)
			.set({ customCarryoverDays: "7" })
			.where(eq(employeeVacationAllowance.employeeId, employeeId));
		reviewAt();
		const [capped] = await losses();
		expect(capped).toMatchObject({ reason: "carryover_capped", days: 17 });
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: capped.lossKey,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: true });
		expect(await balance2028()).toMatchObject({ totalDays: 54, carryoverDays: 24 });

		const next = await calculateAnnualCarryover(
			fixture.organizationId,
			2028,
			fixture.ownerUserId,
			BERLIN,
		);
		expect(next.results.find((result) => result.employeeId === employeeId)).toMatchObject({
			carryoverApplied: 54,
		});
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2029,
			timezone: BERLIN,
			currentDate: new Date("2029-08-01T00:00:00Z"),
		});
		expect(balances.balances.get(employeeId)?.earningYears).toEqual([
			expect.objectContaining({ earningYear: 2027, earningPolicyId: source.id, days: 24 }),
			expect.objectContaining({ earningYear: 2028, earningPolicyId: receiving.id, days: 30 }),
		]);
		// The stored 2027 row keeps its successor chain.
		const carried2029 = await fixture.db
			.select()
			.from(vacationEarningYearLeave)
			.where(eq(vacationEarningYearLeave.receivingYear, 2029));
		expect(carried2029.find((leave) => leave.earningYear === 2027)).toMatchObject({
			carriedFromId: row.id,
			days: "24",
		});
	});

	it("documents why an expiry stands without crediting days, and requires the reason", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: true });
		const { row } = await historicalCappedAndExpired(source.id, receiving.id);
		reviewAt();
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: `expired:${row.id}`,
				decision: "expiry_stands",
				reason: "  ",
			}),
		).toMatchObject({ success: false, refusal: "reason_required" });
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: `expired:${row.id}`,
				decision: "expiry_stands",
				reason: "Employee was asked in writing on 3 March 2028 and warned of the lapse",
			}),
		).toMatchObject({ success: true, data: { decision: "expiry_stands", restoredDays: 0 } });
		expect(await balance2028()).toMatchObject({ totalDays: 30 });
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: `expired:${row.id}`,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: false, refusal: "already_reviewed" });
		expect((await losses()).find((loss) => loss.lossKey === `expired:${row.id}`)).toMatchObject({
			review: {
				decision: "expiry_stands",
				reason: "Employee was asked in writing on 3 March 2028 and warned of the lapse",
				restoredDays: 0,
				restoredIntoYear: null,
			},
		});
	});

	it("does not flag leave its earning policy's designation made lapse, nor leave carried in full", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: true });
		await classifyVacationPolicyExpiryRules({
			policyId: source.id,
			expiryRules: "policy_terms",
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		await classifyVacationPolicyExpiryRules({
			policyId: receiving.id,
			expiryRules: "policy_terms",
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		await calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, BERLIN);
		expect(
			await expireCarryoverDays(
				fixture.organizationId,
				"system-automation",
				AFTER_DEADLINE,
				BERLIN,
			),
		).toMatchObject({ daysExpired: 7 });
		reviewAt();
		expect(await losses()).toEqual([]);
	});

	it("does not flag an unclassified year-end that carried every unused day", async () => {
		await seedPolicies({ allowCarryover: false });
		await calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, BERLIN);
		reviewAt();
		expect(await losses()).toEqual([]);
	});

	it("does not flag a planned year-end whose source year changed after it was committed", async () => {
		await seedPolicies({ allowCarryover: false });
		const absences = await fixture.db
			.insert(absenceEntry)
			.values([
				{
					organizationId: fixture.organizationId,
					employeeId,
					categoryId,
					startDate: "2027-03-01",
					endDate: "2027-03-26", // 20 working days
					status: "approved" as const,
				},
				{
					organizationId: fixture.organizationId,
					employeeId,
					categoryId,
					startDate: "2027-06-01",
					endDate: "2027-06-04", // 4 working days
					status: "approved" as const,
				},
			])
			.returning({ id: absenceEntry.id });
		await calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, BERLIN);
		// The June vacation disappears after the year-end committed: nothing was lost then.
		await fixture.pool.query("delete from absence_entry where id=$1", [absences[1].id]);
		reviewAt();
		expect(await losses()).toEqual([]);
	});

	it("refuses a decision on a loss whose days changed since HR saw them", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: false });
		await historicalDisallowedYearEnd(source.id, receiving.id);
		reviewAt();
		const [loss] = await losses();
		expect(loss).toMatchObject({ days: 24 });
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId,
			categoryId,
			startDate: "2027-03-01",
			endDate: "2027-03-03",
			status: "approved" as const,
		});
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: loss.lossKey,
				lostDays: loss.days,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: false, refusal: "loss_changed" });
		expect(await losses()).toEqual([expect.objectContaining({ days: 21, review: null })]);
	});

	it("keeps losses and decisions inside the organization and refuses members", async () => {
		const { source, receiving } = await seedPolicies({ allowCarryover: false });
		await historicalDisallowedYearEnd(source.id, receiving.id);
		reviewAt();
		const [loss] = await losses();

		session.userId = memberUserId;
		expect(await listHistoricalLeaveLosses()).toMatchObject({ success: false });
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: loss.lossKey,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: false });

		const otherOrganizationId = await fixture.createOrganization();
		const otherOwner = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherOwner.userId;
		session.organizationId = otherOrganizationId;
		expect(await losses()).toEqual([]);
		expect(
			await reviewHistoricalLeaveLoss({
				lossKey: loss.lossKey,
				decision: "restored",
				reason: null,
			}),
		).toMatchObject({ success: false, refusal: "loss_not_found" });

		session.userId = fixture.ownerUserId;
		session.organizationId = fixture.organizationId;
		expect(await losses()).toEqual([expect.objectContaining({ review: null })]);
		expect(await balance2028()).toMatchObject({ totalDays: 30 });
	});
});
