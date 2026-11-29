/**
 * #2081 (spec #2057): vacation requests are charged to the earliest established expiry first, and a
 * request submitted by the deadline protects its days on or before it while pending. Days such a
 * request held return to HR review when it is denied, or its approved vacation cancelled, after the
 * deadline. Driven through the real request, approval, change-request, expiry and HR entry points
 * against a disposable PostgreSQL database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	absenceCategory,
	absenceEntry,
	vacationAllowance,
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
				user: { id: session.userId, role: "user", email: "allocation@test.invalid" },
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
vi.mock("@/lib/email/email-service", async () =>
	(await import("@/test/integration-harness")).emailService(),
);
vi.mock("@/lib/work-balance/service", async (original) =>
	(await import("@/test/integration-harness")).workBalance(original),
);

const { calculateAnnualCarryover, expireCarryoverDays } = await import("./vacation.service");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { classifyVacationPolicyExpiryRules } =
	await import("@/app/[locale]/(app)/settings/vacation/expiry-classification-actions");
const { requestAbsenceEffect } =
	await import("@/app/[locale]/(app)/absences/request-absence-effect");
const { approveAbsenceEffect, rejectAbsenceEffect } =
	await import("@/lib/approvals/server/absence-approvals");
const { submitAbsenceChangeAction } = await import("@/app/[locale]/(app)/absences/change-actions");
const { decideAbsenceChange } = await import("./change-request-service");
const { getVacationLeaveReviews, decideVacationLeaveReview } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-review-actions");

const BERLIN = "Europe/Berlin";
/** The 2027 leave's established deadline: 30 June 2028, last valid instant in Berlin. */
const DEADLINE = new Date("2028-06-30T21:59:59.999Z");
const AFTER_DEADLINE = new Date("2028-07-01T00:00:00Z");

describe("vacation requests are allocated and protect pending days (#2081)", () => {
	vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
	let managerEmployeeId: string;
	let managerUserId: string;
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
		const manager = await fixture.seedEmployee({ role: "member" });
		managerEmployeeId = manager.employeeId;
		managerUserId = manager.userId;
		await fixture.pool.query("update employee set role='manager' where id=$1", [managerEmployeeId]);
		await fixture.pool.query(
			`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values (gen_random_uuid(), $1, $2, true, $3, now(), now())`,
			[employeeId, managerEmployeeId, fixture.ownerUserId],
		);
		memberUserId = (await fixture.seedEmployee({ role: "member" })).userId;
		const [category] = await fixture.db
			.insert(absenceCategory)
			.values({
				organizationId: fixture.organizationId,
				name: "Vacation",
				type: "vacation",
				countsAgainstVacation: true,
				requiresApproval: true,
			})
			.returning();
		categoryId = category.id;
		session.organizationId = fixture.organizationId;
		await carrySevenDatedDays();
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	/**
	 * 2027 leave under a policy-terms policy: 24 days, 17 taken, so 7 carry into 2028 with the
	 * receiving policy's deadline of 30 June 2028 (Berlin). The 2028 policy grants 30 days.
	 */
	async function carrySevenDatedDays() {
		const [, source, receiving] = await fixture.db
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
					allowCarryover: true,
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
					carryoverExpiryMonths: 6,
					createdBy: fixture.ownerUserId,
				},
			])
			.returning();
		await fixture.db.insert(vacationPolicyAssignment).values([
			{
				organizationId: fixture.organizationId,
				policyId: source.id,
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
		session.userId = fixture.ownerUserId;
		for (const policyId of [source.id, receiving.id]) {
			const result = await classifyVacationPolicyExpiryRules({
				policyId,
				expiryRules: "policy_terms",
				extraDaysSeparateTerms: false,
				extraDaysTermsBasis: null,
			});
			if (!result.success) throw new Error(result.error);
		}
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId,
			categoryId,
			startDate: "2027-03-01",
			endDate: "2027-03-23", // 17 working days
			status: "approved" as const,
		});
		const run = await calculateAnnualCarryover(
			fixture.organizationId,
			2027,
			fixture.ownerUserId,
			BERLIN,
		);
		expect(run.results.find((row) => row.employeeId === employeeId)).toMatchObject({
			carryoverApplied: 7,
			expiryDate: DEADLINE,
		});
	}

	function at(instant: string) {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(instant));
	}

	async function requestVacation(startDate: string, endDate: string) {
		session.userId = employeeUserId;
		const result = await requestAbsenceEffect({
			categoryId,
			startDate,
			endDate,
			startPeriod: "full_day",
			endPeriod: "full_day",
		});
		if (!result.success) throw new Error(result.error);
		return result.data.absenceId as string;
	}

	async function pendingRequestId(absenceId: string) {
		const { rows } = await fixture.pool.query<{ id: string }>(
			"select id from approval_request where organization_id=$1 and entity_id=$2 and status='pending'",
			[fixture.organizationId, absenceId],
		);
		return rows[0]?.id;
	}

	async function approve(absenceId: string) {
		const approvalRequestId = await pendingRequestId(absenceId);
		session.userId = managerUserId;
		const result = await approveAbsenceEffect(absenceId, { approvalRequestId });
		if (!result.success) throw new Error(result.error);
	}

	async function reject(absenceId: string) {
		const approvalRequestId = await pendingRequestId(absenceId);
		session.userId = managerUserId;
		const result = await rejectAbsenceEffect(absenceId, "Team is short-staffed", {
			approvalRequestId,
		});
		if (!result.success) throw new Error(result.error);
	}

	async function expire(currentDate: Date) {
		return expireCarryoverDays(fixture.organizationId, "system-automation", currentDate, BERLIN);
	}

	async function balance2028(currentDate: Date) {
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2028,
			timezone: BERLIN,
			currentDate,
		});
		return balances.balances.get(employeeId);
	}

	it("charges a request to the dated 2027 leave before the undated 2028 allowance", async () => {
		at("2028-05-02T08:00:00Z");
		await requestVacation("2028-05-08", "2028-05-10");
		expect(await balance2028(new Date("2028-05-02T08:00:00Z"))).toMatchObject({
			totalDays: 37,
			pendingDays: 3,
			remainingDays: 34,
			earningYears: [expect.objectContaining({ earningYear: 2027, usedDays: 3, remainingDays: 4 })],
		});
	});

	it("protects the days of a timely pending request through expiry and charges them once on approval", async () => {
		at("2028-05-02T08:00:00Z");
		const absenceId = await requestVacation("2028-06-26", "2028-06-28");

		const runs = await Promise.all([expire(AFTER_DEADLINE), expire(AFTER_DEADLINE)]);
		expect(runs.reduce((sum, run) => sum + run.daysExpired, 0)).toBe(4);
		expect(await balance2028(AFTER_DEADLINE)).toMatchObject({
			totalDays: 33,
			pendingDays: 3,
			remainingDays: 30,
			earningYears: [
				expect.objectContaining({ earningYear: 2027, days: 3, usedDays: 3, expired: true }),
			],
		});

		at("2028-07-03T08:00:00Z");
		await approve(absenceId);
		expect(await expire(new Date("2028-07-04T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-07-04T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			usedDays: 3,
			pendingDays: 0,
			remainingDays: 30,
			earningYears: [expect.objectContaining({ earningYear: 2027, days: 3, usedDays: 3 })],
		});
	});

	it("charges vacation a manager records after the deadline for days on or before it to the dated leave", async () => {
		const { recordAbsenceForEmployee } = await import("@/app/[locale]/(app)/team/absences/actions");
		// Recorded after the fact: the employee was on vacation on 26-28 June.
		at("2028-07-03T08:00:00Z");
		session.userId = managerUserId;
		const recorded = await recordAbsenceForEmployee({
			employeeId,
			categoryId,
			startDate: "2028-06-26",
			endDate: "2028-06-28",
			startPeriod: "full_day",
			endPeriod: "full_day",
		});
		if (!recorded.success) throw new Error(recorded.error);
		// The row's database default timestamp is the real clock; give it the recording time.
		await fixture.pool.query(
			"update absence_entry set created_at=$3 where organization_id=$1 and employee_id=$2",
			[fixture.organizationId, employeeId, new Date("2028-07-03T08:00:00Z")],
		);
		expect(await expire(new Date("2028-07-03T09:00:00Z"))).toMatchObject({ daysExpired: 4 });
		expect(await balance2028(new Date("2028-07-03T09:00:00Z"))).toMatchObject({
			totalDays: 33,
			usedDays: 3,
			remainingDays: 30,
		});
	});

	it("does not protect days of a request submitted after the deadline", async () => {
		at("2028-07-01T06:00:00Z");
		await requestVacation("2028-06-26", "2028-06-28");
		expect(await expire(new Date("2028-07-01T07:00:00Z"))).toMatchObject({ daysExpired: 7 });
		expect(await balance2028(new Date("2028-07-01T07:00:00Z"))).toMatchObject({
			totalDays: 30,
			pendingDays: 3,
			remainingDays: 27,
		});
	});

	async function reviews() {
		session.userId = fixture.ownerUserId;
		const result = await getVacationLeaveReviews({ employeeId });
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	/** A pending request for 26–28 June protects three days; the job expires the other four. */
	async function protectThreeDaysThroughExpiry() {
		at("2028-05-02T08:00:00Z");
		const absenceId = await requestVacation("2028-06-26", "2028-06-28");
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 4 });
		return absenceId;
	}

	it("returns the protected days of a request denied after the deadline to HR review, requestable meanwhile", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2028-07-03T08:00:00Z");
		await reject(absenceId);

		expect(await reviews()).toEqual([
			expect.objectContaining({
				earningYear: 2027,
				days: 3,
				reason: "denied_after_deadline",
				decision: null,
			}),
		]);
		// Retries of the job never expire days under review.
		expect(await expire(new Date("2028-07-04T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-07-04T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			remainingDays: 33,
			earningYears: expect.arrayContaining([
				expect.objectContaining({ earningYear: 2027, underReview: true, remainingDays: 3 }),
			]),
		});

		// The days under review are requestable after the deadline, before the 2028 allowance.
		at("2028-07-04T08:00:00Z");
		await requestVacation("2028-08-07", "2028-08-08");
		expect(await balance2028(new Date("2028-07-04T08:00:00Z"))).toMatchObject({
			totalDays: 33,
			pendingDays: 2,
			remainingDays: 31,
			earningYears: expect.arrayContaining([
				expect.objectContaining({
					earningYear: 2027,
					underReview: true,
					usedDays: 2,
					remainingDays: 1,
				}),
			]),
		});
	});

	it("returns nothing to review when a request is denied before the deadline", async () => {
		at("2028-05-02T08:00:00Z");
		const absenceId = await requestVacation("2028-06-26", "2028-06-28");
		await reject(absenceId);
		expect(await reviews()).toEqual([]);
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 7 });
	});

	it("restores the days of approved vacation cancelled after the deadline to their original year for review", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2028-07-03T08:00:00Z");
		await approve(absenceId);

		at("2028-07-05T08:00:00Z");
		session.userId = employeeUserId;
		const submitted = await submitAbsenceChangeAction({
			absenceId,
			kind: "cancel",
			reason: "I worked those days after all",
		});
		if (!submitted.success) throw new Error(submitted.error);
		const { rows } = await fixture.pool.query<{ id: string }>(
			"select id from approval_stage_assignment where organization_id=$1 and workflow_id=$2 and status='pending'",
			[fixture.organizationId, submitted.data.workflowId],
		);
		await decideAbsenceChange({
			organizationId: fixture.organizationId,
			actorEmployeeId: managerEmployeeId,
			assignmentId: rows[0]?.id as string,
			action: "approve",
		});

		expect(await reviews()).toEqual([
			expect.objectContaining({ earningYear: 2027, days: 3, reason: "cancelled_after_deadline" }),
		]);
		expect(await balance2028(new Date("2028-07-05T08:00:00Z"))).toMatchObject({
			totalDays: 33,
			usedDays: 0,
			remainingDays: 33,
		});
	});

	it("lets an org admin decide a review once: expire only its unused days, or keep them", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2028-07-03T08:00:00Z");
		await reject(absenceId);
		at("2028-07-04T08:00:00Z");
		await requestVacation("2028-08-07", "2028-08-07"); // uses one day under review
		const [review] = await reviews();

		session.userId = memberUserId;
		const refused = await decideVacationLeaveReview({
			reviewId: review.id,
			decision: "expire",
			basis: "Notice given",
		});
		expect(refused.success).toBe(false);

		session.userId = fixture.ownerUserId;
		const withoutBasis = await decideVacationLeaveReview({
			reviewId: review.id,
			decision: "expire",
			basis: " ",
		});
		expect(withoutBasis).toMatchObject({ success: false, refusal: "basis_required" });

		const decided = await decideVacationLeaveReview({
			reviewId: review.id,
			decision: "expire",
			basis: "Employee was notified on 2 May and chose not to reschedule.",
		});
		expect(decided).toMatchObject({
			success: true,
			data: { decision: "expired", expiredDays: 2 },
		});
		expect(
			await decideVacationLeaveReview({ reviewId: review.id, decision: "keep", basis: null }),
		).toMatchObject({ success: false, refusal: "already_decided" });
		expect(await balance2028(new Date("2028-07-04T08:00:00Z"))).toMatchObject({
			totalDays: 31,
			pendingDays: 1,
			remainingDays: 30,
		});

		// Another organization's admin can neither see nor decide it.
		const otherOrganizationId = await fixture.createOrganization();
		const otherAdmin = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherAdmin.userId;
		session.organizationId = otherOrganizationId;
		expect(
			await decideVacationLeaveReview({ reviewId: review.id, decision: "keep", basis: null }),
		).toMatchObject({ success: false, refusal: "review_not_found" });
		expect((await getVacationLeaveReviews({ employeeId })).success).toBe(false);
	});

	async function earningYears(year: number, currentDate: Date) {
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year,
			timezone: BERLIN,
			currentDate,
		});
		return balances.balances.get(employeeId)?.earningYears ?? [];
	}

	it("carries days under review in full at year-end, even where the policy disallows carryover", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2028-07-03T08:00:00Z");
		await reject(absenceId);

		at("2029-01-01T00:00:00Z");
		const run = await calculateAnnualCarryover(
			fixture.organizationId,
			2028,
			"system-automation",
			BERLIN,
		);
		expect(run.errors).toEqual([]);
		// The 2028 policy disallows carryover, so only the undecided review days carry, undated.
		expect(await earningYears(2029, new Date("2029-08-01T00:00:00Z"))).toEqual([
			expect.objectContaining({ earningYear: 2027, days: 3, remainingDays: 3, expiryDate: null }),
		]);
		// They are never debited by a later expiry run.
		expect(await expire(new Date("2029-08-01T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
	});

	it("returns days released after the year-end closed their year to review in the open year", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);

		at("2029-01-03T08:00:00Z");
		await reject(absenceId);
		const [review] = await reviews();
		expect(review).toMatchObject({ earningYear: 2027, days: 3, reason: "denied_after_deadline" });
		// The review days are requestable in 2029, the year still open.
		expect(await earningYears(2029, new Date("2029-01-03T08:00:00Z"))).toEqual([
			expect.objectContaining({ earningYear: 2027, underReview: true, remainingDays: 3 }),
		]);
		at("2029-01-04T08:00:00Z");
		await requestVacation("2029-02-05", "2029-02-05");
		session.userId = fixture.ownerUserId;
		expect(
			await decideVacationLeaveReview({
				reviewId: review.id,
				decision: "expire",
				basis: "The employee was told on 2 May 2028 and did not reschedule.",
			}),
		).toMatchObject({ success: true, data: { decision: "expired", expiredDays: 2 } });
		expect(await earningYears(2029, new Date("2029-01-04T08:00:00Z"))).toEqual([
			expect.objectContaining({ earningYear: 2027, usedDays: 1, remainingDays: 0 }),
		]);
	});

	it("returns approved dated days a sickness overrides after the deadline to review, keeping the rest charged", async () => {
		at("2028-05-02T08:00:00Z");
		const absenceId = await requestVacation("2028-06-26", "2028-06-28");
		at("2028-05-03T08:00:00Z");
		await approve(absenceId);
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 4 });

		// After the deadline, the employee reports the middle day as sick.
		const [sick] = await fixture.db
			.insert(absenceCategory)
			.values({
				organizationId: fixture.organizationId,
				name: "Sick",
				type: "sick",
				countsAgainstVacation: false,
				requiresApproval: false,
			})
			.returning();
		at("2028-07-03T08:00:00Z");
		session.userId = employeeUserId;
		const reported = await requestAbsenceEffect({
			categoryId: sick.id,
			startDate: "2028-06-27",
			endDate: "2028-06-27",
			startPeriod: "full_day",
			endPeriod: "full_day",
			sickDetail: "without_certificate",
		});
		if (!reported.success) throw new Error(reported.error);

		expect(await reviews()).toEqual([
			expect.objectContaining({ earningYear: 2027, days: 1, reason: "cancelled_after_deadline" }),
		]);
		// The split-off 28 June keeps its timely submission, so it still uses the 2027 days.
		expect(await balance2028(new Date("2028-07-03T09:00:00Z"))).toMatchObject({
			usedDays: 2,
			earningYears: expect.arrayContaining([
				expect.objectContaining({ earningYear: 2027, usedDays: 2, expired: true }),
				expect.objectContaining({ earningYear: 2027, underReview: true, remainingDays: 1 }),
			]),
		});
	});

	it("keeps the days outstanding when HR keeps them", async () => {
		const absenceId = await protectThreeDaysThroughExpiry();
		at("2028-07-03T08:00:00Z");
		await reject(absenceId);
		const [review] = await reviews();
		expect(
			await decideVacationLeaveReview({ reviewId: review.id, decision: "keep", basis: null }),
		).toMatchObject({ success: true, data: { decision: "kept", expiredDays: 0 } });
		expect(await reviews()).toEqual([expect.objectContaining({ decision: "kept" })]);
		expect(await balance2028(new Date("2028-07-04T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			remainingDays: 33,
		});
	});
});
