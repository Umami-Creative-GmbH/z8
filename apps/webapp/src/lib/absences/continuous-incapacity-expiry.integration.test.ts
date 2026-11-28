/**
 * #2085 (spec #2057): the German 15-month rule. Leave of a year in which the employee was
 * continuously unable to work lapses 15 months after that year ends, but only once HR confirms the
 * incapacity lasted throughout the leave year and through that deadline. A partly worked year, a
 * gap in the evidence or a missing confirmation keeps the days outstanding for individual review.
 * Driven through the real HR action, request, approval and expiry entry points against a disposable
 * PostgreSQL database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { absenceCategory, vacationAllowance } from "@/db/schema";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const session = vi.hoisted(() => ({ userId: "", organizationId: "" }));
// Submission and decision instants come from the app clock (`Temporal.Now`), so it follows the
// faked Date like in the unit project (`src/test/unit-setup.ts`).
const realDate = vi.hoisted(() => Date);
vi.mock("temporal-polyfill", async (importOriginal) => {
	const actual = await importOriginal<typeof import("temporal-polyfill")>();
	const { createTestTemporalNow } = await import("@/test/temporal-test-clock");
	const temporal = Object.create(Object.getPrototypeOf(actual.Temporal), {
		...Object.getOwnPropertyDescriptors(actual.Temporal),
		Now: {
			...Object.getOwnPropertyDescriptor(actual.Temporal, "Now"),
			value: createTestTemporalNow(actual.Temporal, () => vi.isFakeTimers() || Date !== realDate),
		},
	});
	return Object.create(Object.getPrototypeOf(actual), {
		...Object.getOwnPropertyDescriptors(actual),
		Temporal: { ...Object.getOwnPropertyDescriptor(actual, "Temporal"), value: temporal },
	});
});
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
				user: { id: session.userId, role: "user", email: "incapacity@test.invalid" },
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
vi.mock("@/lib/work-balance/service", async (original) => ({
	...(await original<typeof import("@/lib/work-balance/service")>()),
	markEmployeeWorkBalanceDirty: async () => undefined,
}));

const { calculateAnnualCarryover, expireCarryoverDays } = await import("./vacation.service");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { classifyVacationPolicyExpiryRules } =
	await import("@/app/[locale]/(app)/settings/vacation/expiry-classification-actions");
const { recordContinuousIncapacityReview, getEmployeeIncapacityReviews } =
	await import("@/app/[locale]/(app)/settings/vacation/incapacity-review-actions");
const { requestAbsenceEffect } =
	await import("@/app/[locale]/(app)/absences/request-absence-effect");
const { rejectAbsenceEffect } = await import("@/lib/approvals/server/absence-approvals");
const { getVacationLeaveReviews } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-review-actions");

const BERLIN = "Europe/Berlin";
/** 15 months after the end of leave year 2026: 31 March 2028, last valid instant in Berlin (CEST). */
const DEADLINE = new Date("2028-03-31T21:59:59.999Z");
const AFTER_DEADLINE = new Date("2028-03-31T22:00:00.000Z");

const CONFIRMED = {
	leaveYear: 2026,
	finding: "continuous" as const,
	incapableThroughoutLeaveYear: true,
	incapableThroughDeadline: true,
	basis: "Certificates of incapacity cover 1 January 2026 to 30 April 2028 without a gap.",
};

describe("continuous incapacity and the 15-month rule (#2085)", () => {
	vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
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
		managerUserId = manager.userId;
		await fixture.pool.query("update employee set role='manager' where id=$1", [
			manager.employeeId,
		]);
		await fixture.pool.query(
			`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values (gen_random_uuid(), $1, $2, true, $3, now(), now())`,
			[employeeId, manager.employeeId, fixture.ownerUserId],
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
		await carryTwoUntakenYears();
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	/**
	 * A German-rules policy grants 20 days a year. The employee takes no vacation in 2026 or 2027,
	 * so 2028 holds 20 days earned in 2026 and 20 earned in 2027, both without a deadline.
	 */
	async function carryTwoUntakenYears() {
		const [policy] = await fixture.db
			.insert(vacationAllowance)
			.values({
				organizationId: fixture.organizationId,
				name: "German rules",
				startDate: "2026-01-01",
				isCompanyDefault: true,
				defaultAnnualDays: "20",
				statutoryMinimumDays: "20",
				accrualType: "annual" as const,
				allowCarryover: true,
				maxCarryoverDays: "5",
				carryoverExpiryMonths: 3,
				createdBy: fixture.ownerUserId,
			})
			.returning();
		session.userId = fixture.ownerUserId;
		const classified = await classifyVacationPolicyExpiryRules({
			policyId: policy.id,
			expiryRules: "german",
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		if (!classified.success) throw new Error(classified.error);
		for (const year of [2026, 2027])
			await calculateAnnualCarryover(fixture.organizationId, year, fixture.ownerUserId, BERLIN);
	}

	function at(instant: string | Date) {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(instant));
	}

	async function review(input: Partial<typeof CONFIRMED> = {}) {
		session.userId = fixture.ownerUserId;
		session.organizationId = fixture.organizationId;
		return recordContinuousIncapacityReview({ employeeId, ...CONFIRMED, ...input });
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

	async function leaveYears() {
		session.userId = fixture.ownerUserId;
		session.organizationId = fixture.organizationId;
		const result = await getEmployeeIncapacityReviews(employeeId);
		if (!result.success) throw new Error(result.error);
		return result.data.leaveYears;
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

	it("keeps leave outstanding after its 15-month deadline while HR has not confirmed continuous incapacity", async () => {
		at("2028-04-02T08:00:00Z");
		expect(await expire(new Date("2028-04-02T08:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-04-02T08:00:00Z"))).toMatchObject({
			totalDays: 60,
			remainingDays: 60,
			earningYears: [
				expect.objectContaining({ earningYear: 2026, remainingDays: 20, expiryDate: null }),
				expect.objectContaining({ earningYear: 2027, remainingDays: 20, expiryDate: null }),
			],
		});
		expect(await leaveYears()).toEqual([
			expect.objectContaining({
				leaveYear: 2026,
				deadline: DEADLINE,
				deadlineDate: "2028-03-31",
				deadlinePassed: true,
				outstandingDays: 20,
				status: "awaiting_review",
				reviews: [],
			}),
			expect.objectContaining({
				leaveYear: 2027,
				deadlineDate: "2029-03-31",
				deadlinePassed: false,
				outstandingDays: 20,
				status: "awaiting_review",
			}),
		]);
	});

	it("keeps the days outstanding for individual review after a partly worked year or a gap in the evidence", async () => {
		at("2028-04-02T08:00:00Z");
		expect(
			await review({
				finding: "partly_worked",
				incapableThroughoutLeaveYear: false,
				incapableThroughDeadline: true,
				basis: "Worked until 15 March 2026, then continuously ill.",
			}),
		).toMatchObject({ success: true, data: { leaveYear: 2026, finding: "partly_worked" } });
		expect(
			await review({
				finding: "evidence_gap",
				incapableThroughoutLeaveYear: false,
				incapableThroughDeadline: false,
				basis: "No certificate covers 1 to 14 June 2027.",
			}),
		).toMatchObject({ success: true, data: { finding: "evidence_gap" } });

		expect(await expire(new Date("2028-04-02T09:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-04-02T09:00:00Z"))).toMatchObject({
			totalDays: 60,
			remainingDays: 60,
		});
		const [year2026] = await leaveYears();
		expect(year2026).toMatchObject({
			leaveYear: 2026,
			status: "individual_review",
			reviews: [
				expect.objectContaining({ finding: "partly_worked" }),
				expect.objectContaining({ finding: "evidence_gap" }),
			],
		});
	});

	it("requires both confirmations, a basis and a passed deadline, and lets only org admins of the organization confirm", async () => {
		at("2028-03-31T21:00:00Z");
		expect(await review()).toMatchObject({ success: false, refusal: "deadline_not_passed" });

		at("2028-04-01T08:00:00Z");
		expect(await review({ incapableThroughoutLeaveYear: false })).toMatchObject({
			success: false,
			refusal: "confirmation_incomplete",
		});
		expect(await review({ incapableThroughDeadline: false })).toMatchObject({
			success: false,
			refusal: "confirmation_incomplete",
		});
		expect(await review({ basis: "  " })).toMatchObject({
			success: false,
			refusal: "basis_required",
		});
		expect(await review({ leaveYear: 2028, finding: "evidence_gap" })).toMatchObject({
			success: false,
			refusal: "leave_year_not_ended",
		});

		session.userId = memberUserId;
		expect((await recordContinuousIncapacityReview({ employeeId, ...CONFIRMED })).success).toBe(
			false,
		);

		const otherOrganizationId = await fixture.createOrganization();
		const otherAdmin = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherAdmin.userId;
		session.organizationId = otherOrganizationId;
		expect(await recordContinuousIncapacityReview({ employeeId, ...CONFIRMED })).toMatchObject({
			success: false,
			code: "NotFoundError",
		});
		expect(await getEmployeeIncapacityReviews(employeeId)).toMatchObject({
			success: false,
			code: "NotFoundError",
		});

		expect(await review()).toMatchObject({
			success: true,
			data: { leaveYear: 2026, finding: "continuous", deadline: DEADLINE },
		});
		expect(await review()).toMatchObject({ success: false, refusal: "already_confirmed" });
		expect(
			await review({
				finding: "evidence_gap",
				incapableThroughoutLeaveYear: false,
				incapableThroughDeadline: false,
			}),
		).toMatchObject({ success: false, refusal: "already_confirmed" });
	});

	it("expires only the unprotected days of the confirmed year after the local deadline, once", async () => {
		// Submitted before the deadline for days on or before it: pending, so protected.
		at("2028-02-01T08:00:00Z");
		const absenceId = await requestVacation("2028-03-27", "2028-03-29");

		at("2028-04-01T08:00:00Z");
		expect(await review()).toMatchObject({ success: true });

		// Valid through the deadline's final millisecond.
		expect(await expire(DEADLINE)).toMatchObject({ daysExpired: 0 });
		const runs = await Promise.all([expire(AFTER_DEADLINE), expire(AFTER_DEADLINE)]);
		expect(runs.reduce((sum, run) => sum + run.daysExpired, 0)).toBe(17);
		expect(await expire(new Date("2028-04-02T00:00:00Z"))).toMatchObject({ daysExpired: 0 });

		expect(await balance2028(new Date("2028-04-02T00:00:00Z"))).toMatchObject({
			totalDays: 43,
			pendingDays: 3,
			remainingDays: 40,
			earningYears: [
				expect.objectContaining({
					earningYear: 2026,
					days: 3,
					usedDays: 3,
					expired: true,
					expiryDate: DEADLINE,
				}),
				expect.objectContaining({ earningYear: 2027, remainingDays: 20, expiryDate: null }),
			],
		});
		expect(await leaveYears()).toEqual([
			expect.objectContaining({ leaveYear: 2026, status: "confirmed", outstandingDays: 0 }),
			expect.objectContaining({ leaveYear: 2027, status: "awaiting_review" }),
		]);

		// A denial after the deadline returns the protected days to HR review instead of lapsing.
		at("2028-04-03T08:00:00Z");
		const { rows } = await fixture.pool.query<{ id: string }>(
			"select id from approval_request where organization_id=$1 and entity_id=$2 and status='pending'",
			[fixture.organizationId, absenceId],
		);
		session.userId = managerUserId;
		const rejected = await rejectAbsenceEffect(absenceId, "Team is short-staffed", {
			approvalRequestId: rows[0]?.id,
		});
		if (!rejected.success) throw new Error(rejected.error);
		session.userId = fixture.ownerUserId;
		const reviews = await getVacationLeaveReviews({ employeeId });
		expect(reviews).toMatchObject({
			success: true,
			data: [
				expect.objectContaining({
					earningYear: 2026,
					days: 3,
					reason: "denied_after_deadline",
				}),
			],
		});
	});

	it("returns days denied after the 15-month deadline to review even before HR confirms incapacity", async () => {
		at("2028-02-01T08:00:00Z");
		const absenceId = await requestVacation("2028-03-27", "2028-03-29");

		// Denied after the deadline, while HR has not reviewed the year yet.
		at("2028-04-03T08:00:00Z");
		const { rows } = await fixture.pool.query<{ id: string }>(
			"select id from approval_request where organization_id=$1 and entity_id=$2 and status='pending'",
			[fixture.organizationId, absenceId],
		);
		session.userId = managerUserId;
		const rejected = await rejectAbsenceEffect(absenceId, "Team is short-staffed", {
			approvalRequestId: rows[0]?.id,
		});
		if (!rejected.success) throw new Error(rejected.error);

		at("2028-04-05T08:00:00Z");
		expect(await review()).toMatchObject({ success: true });
		// The three released days stay for HR's review; only the 17 unused ones lapse.
		expect(await expire(new Date("2028-04-05T09:00:00Z"))).toMatchObject({ daysExpired: 17 });
		session.userId = fixture.ownerUserId;
		expect(await getVacationLeaveReviews({ employeeId })).toMatchObject({
			success: true,
			data: [
				expect.objectContaining({ earningYear: 2026, days: 3, reason: "denied_after_deadline" }),
			],
		});
		expect(await balance2028(new Date("2028-04-05T09:00:00Z"))).toMatchObject({
			totalDays: 43,
			remainingDays: 43,
		});
	});

	it("refuses to confirm continuous incapacity once the deadline's year has ended", async () => {
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);
		at("2029-01-02T08:00:00Z");
		expect(await review()).toMatchObject({ success: false, refusal: "deadline_year_ended" });
		expect(await expire(new Date("2029-01-03T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
	});

	it("expires only the confirmed year's leave, and only through its own organization's run", async () => {
		at("2028-04-01T08:00:00Z");
		expect(await review()).toMatchObject({ success: true });
		const otherOrganizationId = await fixture.createOrganization();
		expect(
			await expireCarryoverDays(otherOrganizationId, "system-automation", AFTER_DEADLINE, BERLIN),
		).toMatchObject({ daysExpired: 0 });
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 20 });
		expect(await balance2028(AFTER_DEADLINE)).toMatchObject({
			totalDays: 40,
			remainingDays: 40,
			earningYears: [
				expect.objectContaining({ earningYear: 2026, days: 0, expired: true }),
				expect.objectContaining({ earningYear: 2027, remainingDays: 20, expiryDate: null }),
			],
		});
	});
});
