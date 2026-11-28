/**
 * #2084 (spec #2057): once the organization-local deadline of a leave notice has passed and HR has
 * documented the employee's opportunity to take the covered days, the expiry job debits only the
 * eligible unused days of German-protected leave, once across retries and concurrent runs. Days
 * without that evidence, days a timely pending request protects and statutory days outside a
 * notice stay outstanding. Driven through the real HR actions, vacation request, balance reader and
 * expiry entry points against a disposable PostgreSQL database.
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
// Submission instants come from the app clock (`Temporal.Now`), so it follows the faked Date.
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
				user: { id: session.userId, role: "user", email: "notice-expiry@test.invalid" },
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
vi.mock("@/lib/email/email-service", async (original) =>
	(await import("@/test/integration-harness")).emailService(original),
);
vi.mock("@/lib/work-balance/service", async (original) => ({
	...(await original<typeof import("@/lib/work-balance/service")>()),
	markEmployeeWorkBalanceDirty: async () => undefined,
}));

const { calculateAnnualCarryover, expireCarryoverDays } = await import("./vacation.service");
const { loadVacationBalances } = await import("./vacation-balance-store");
const { classifyVacationPolicyExpiryRules } =
	await import("@/app/[locale]/(app)/settings/vacation/expiry-classification-actions");
const { recordExternalLeaveNotice, documentLeaveOpportunity, getEmployeeLeaveNotices } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-notice-actions");
const { requestAbsenceEffect } =
	await import("@/app/[locale]/(app)/absences/request-absence-effect");
const { rejectAbsenceEffect } = await import("@/lib/approvals/server/absence-approvals");
const { prepareZ8LeaveNotice, sendZ8LeaveNotice } =
	await import("@/app/[locale]/(app)/settings/vacation/z8-leave-notice-actions");
const { sendEmail } = await import("@/lib/email/email-service");
const { getVacationLeaveReviews } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-review-actions");

const BERLIN = "Europe/Berlin";
/** The notice's deadline, 30 June 2028: its last valid instant in Berlin. */
const LAST_VALID_INSTANT = new Date("2028-06-30T21:59:59.999Z");
const AFTER_DEADLINE = new Date("2028-06-30T22:00:00Z");

describe("notice-based expiry of German-protected leave (#2084)", () => {
	vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
	let managerUserId: string;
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
		session.userId = fixture.ownerUserId;
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	function at(instant: string | Date) {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(instant));
	}

	/**
	 * 2027 leave under a policy designated for German rules (24 days, 20 statutory). `taken` days of
	 * 2027 are approved; the rest carries into 2028. The receiving policy's own deadline (31 March)
	 * never establishes expiry of German-protected leave.
	 */
	async function carry2027Leave(input: { taken: boolean; separateTerms: boolean }) {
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
					name: "German 2027",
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
					carryoverExpiryMonths: 3,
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
		const classified = await classifyVacationPolicyExpiryRules({
			policyId: source.id,
			expiryRules: "german",
			extraDaysSeparateTerms: input.separateTerms,
			extraDaysTermsBasis: input.separateTerms ? "Employment contract § 9 (extra days)" : null,
		});
		if (!classified.success) throw new Error(classified.error);
		if (input.taken)
			await fixture.db.insert(absenceEntry).values({
				organizationId: fixture.organizationId,
				employeeId,
				categoryId,
				startDate: "2027-03-01",
				endDate: "2027-03-23", // 17 working days
				status: "approved" as const,
			});
		await calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, BERLIN);
	}

	async function recordNotice(input: { days: number; deadline?: string; deliveredOn?: string }) {
		session.userId = fixture.ownerUserId;
		const deliveredOn = input.deliveredOn ?? "2028-02-01";
		at(`${deliveredOn}T10:00:00Z`);
		const result = await recordExternalLeaveNotice({
			employeeId,
			leaveYear: 2027,
			days: input.days,
			deliveredOn,
			deliveryMethod: "letter",
			deliveryDetails: null,
			deadline: input.deadline ?? "2028-06-30",
			requestedToTakeLeave: true,
			warnedOfLapse: true,
			supportingDocuments: null,
		});
		if (!result.success) throw new Error(result.error);
		return result.data.id;
	}

	async function documentOpportunity(noticeId: string) {
		session.userId = fixture.ownerUserId;
		const result = await documentLeaveOpportunity({
			noticeId,
			basis: "No operational block; the employee's team plan left June free.",
		});
		if (!result.success) throw new Error(result.error);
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

	function outstanding2027(balance: Awaited<ReturnType<typeof balance2028>>) {
		return balance?.earningYears
			?.filter((row) => row.earningYear === 2027)
			.reduce((sum, row) => sum + row.remainingDays, 0);
	}

	it("keeps seven German-protected days outstanding without notice evidence, including after a retry", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		// A notice alone, without the documented opportunity, is not evidence either.
		await recordNotice({ days: 7 });

		for (const run of [AFTER_DEADLINE, new Date("2028-07-02T00:00:00Z")])
			expect(await expire(run)).toMatchObject({ employeesAffected: 0, daysExpired: 0 });
		expect(outstanding2027(await balance2028(new Date("2028-07-02T00:00:00Z")))).toBe(7);
		expect(await balance2028(new Date("2028-07-02T00:00:00Z"))).toMatchObject({
			totalDays: 37,
			remainingDays: 37,
		});
	});

	it("debits only the four unused days once when three are protected by a timely pending request", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		const noticeId = await recordNotice({ days: 7 });
		await documentOpportunity(noticeId);
		at("2028-05-02T08:00:00Z");
		await requestVacation("2028-06-26", "2028-06-28");

		// Valid through the deadline's final millisecond in Berlin.
		expect(await expire(LAST_VALID_INSTANT)).toMatchObject({ daysExpired: 0 });
		const runs = await Promise.all([expire(AFTER_DEADLINE), expire(AFTER_DEADLINE)]);
		expect(runs.reduce((sum, run) => sum + run.daysExpired, 0)).toBe(4);
		expect(await expire(new Date("2028-07-02T00:00:00Z"))).toMatchObject({ daysExpired: 0 });

		expect(await balance2028(new Date("2028-07-02T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			pendingDays: 3,
			remainingDays: 30,
			earningYears: [
				expect.objectContaining({
					earningYear: 2027,
					protection: "german_protection",
					days: 3,
					usedDays: 3,
					expired: true,
					expiryDate: LAST_VALID_INSTANT,
				}),
			],
		});
	});

	it("shows the noticed days with the notice's deadline before it passes", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await documentOpportunity(await recordNotice({ days: 5 }));
		expect((await balance2028(new Date("2028-03-01T00:00:00Z")))?.earningYears).toEqual([
			expect.objectContaining({
				earningYear: 2027,
				days: 5,
				remainingDays: 5,
				expiryDate: LAST_VALID_INSTANT,
				expired: false,
			}),
			expect.objectContaining({ earningYear: 2027, days: 2, remainingDays: 2, expiryDate: null }),
		]);
	});

	it("expires only the days a notice covers; added days need a new notice and opportunity", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await documentOpportunity(await recordNotice({ days: 5 }));
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 5 });
		expect(await expire(new Date("2028-07-03T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(outstanding2027(await balance2028(new Date("2028-07-03T00:00:00Z")))).toBe(2);

		const second = await recordNotice({
			days: 2,
			deliveredOn: "2028-07-10",
			deadline: "2028-09-30",
		});
		expect(await expire(new Date("2028-10-01T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		await documentOpportunity(second);
		expect(await expire(new Date("2028-09-30T21:59:59.999Z"))).toMatchObject({ daysExpired: 0 });
		expect(await expire(new Date("2028-10-01T00:00:00Z"))).toMatchObject({ daysExpired: 2 });
		expect(await expire(new Date("2028-10-02T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-10-02T00:00:00Z"))).toMatchObject({
			totalDays: 30,
			remainingDays: 30,
		});
	});

	it("applies separate terms only to the extra days and protects the statutory days independently", async () => {
		// Nothing taken in 2027: 20 statutory days carry without a deadline, the 4 extra days under
		// their separately recorded terms (cap 7, receiving deadline 31 March 2028).
		await carry2027Leave({ taken: false, separateTerms: true });
		expect((await balance2028(new Date("2028-02-01T00:00:00Z")))?.earningYears).toEqual([
			expect.objectContaining({ portion: "extra", protection: "separate_terms", days: 4 }),
			expect.objectContaining({ portion: "statutory", protection: "german_protection", days: 20 }),
		]);
		// The notice states 24 days, but only the 20 German-protected days need it.
		const noticeId = await recordNotice({ days: 24, deadline: "2028-06-30" });

		expect(await expire(new Date("2028-04-01T00:00:00Z"))).toMatchObject({ daysExpired: 4 });
		// Without the documented opportunity the statutory days stay after the notice's deadline.
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 0 });
		expect(outstanding2027(await balance2028(AFTER_DEADLINE))).toBe(20);

		await documentOpportunity(noticeId);
		expect(await expire(new Date("2028-07-02T00:00:00Z"))).toMatchObject({ daysExpired: 20 });
		expect(outstanding2027(await balance2028(new Date("2028-07-02T00:00:00Z")))).toBe(0);
	});

	it("returns protected days of a request denied after the notice's deadline to HR review", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await documentOpportunity(await recordNotice({ days: 7 }));
		at("2028-05-02T08:00:00Z");
		const absenceId = await requestVacation("2028-06-26", "2028-06-28");
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 4 });

		at("2028-07-03T08:00:00Z");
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
		if (!reviews.success) throw new Error(reviews.error);
		expect(reviews.data).toEqual([
			expect.objectContaining({ earningYear: 2027, days: 3, reason: "denied_after_deadline" }),
		]);
		expect(await expire(new Date("2028-07-04T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance2028(new Date("2028-07-04T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			remainingDays: 33,
		});
	});

	it("expires noticed days whose deadline is the year's last day after the year-end carried the rest", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await documentOpportunity(await recordNotice({ days: 5, deadline: "2028-12-31" }));
		// The job runs on 1 January: the year-end carryover first, then expiry.
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);
		expect(await expire(new Date("2029-01-01T00:00:00Z"))).toMatchObject({ daysExpired: 5 });
		expect(await expire(new Date("2029-01-02T00:00:00Z"))).toMatchObject({ daysExpired: 0 });

		// The two days no notice covered carry into 2029 as 2027 leave, still outstanding.
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2029,
			timezone: BERLIN,
			currentDate: new Date("2029-01-02T00:00:00Z"),
		});
		expect(
			balances.balances.get(employeeId)?.earningYears?.filter((row) => row.earningYear === 2027),
		).toEqual([expect.objectContaining({ days: 2, remainingDays: 2, expiryDate: null })]);
	});

	it("refuses to document an opportunity once the deadline's year has ended", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		const noticeId = await recordNotice({ days: 7 });
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);

		at("2029-01-02T09:00:00Z");
		session.userId = fixture.ownerUserId;
		expect(
			await documentLeaveOpportunity({ noticeId, basis: "June was free after all." }),
		).toMatchObject({ success: false, refusal: "deadline_year_ended" });
		expect(await expire(new Date("2029-01-03T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2029,
			timezone: BERLIN,
			currentDate: new Date("2029-01-03T00:00:00Z"),
		});
		expect(
			balances.balances
				.get(employeeId)
				?.earningYears?.filter((row) => row.earningYear === 2027)
				.reduce((sum, row) => sum + row.remainingDays, 0),
		).toBe(7);
	});

	async function takeApproved(startDate: string, endDate: string, submittedAt: string) {
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId,
			categoryId,
			startDate,
			endDate,
			status: "approved" as const,
			createdAt: new Date(submittedAt),
		});
	}

	it("dates exactly the outstanding days a notice states when days were taken before it was delivered", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		// Three of the seven 2027 days are taken in January, before the notice.
		await takeApproved("2028-01-10", "2028-01-12", "2028-01-03T08:00:00Z");
		await documentOpportunity(await recordNotice({ days: 4 }));

		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 4 });
		expect(outstanding2027(await balance2028(new Date("2028-07-02T00:00:00Z")))).toBe(0);
	});

	async function coverage2027(instant: string) {
		at(instant);
		session.userId = fixture.ownerUserId;
		const view = await getEmployeeLeaveNotices(employeeId);
		if (!view.success) throw new Error(view.error);
		return view.data.coverage?.find((row) => row.leaveYear === 2027);
	}

	it("shows HR as covered exactly the days the expiry job dates, and nothing under a spent notice", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await takeApproved("2028-01-10", "2028-01-12", "2028-01-03T08:00:00Z");
		await documentOpportunity(await recordNotice({ days: 2 }));
		expect(await coverage2027("2028-03-01T09:00:00Z")).toMatchObject({
			outstandingDays: 4,
			coveredDays: 2,
			uncoveredDays: 2,
		});
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 2 });
		// The spent notice covers nothing more: the two days left need a new notice.
		expect(await coverage2027("2028-07-02T09:00:00Z")).toMatchObject({
			outstandingDays: 2,
			coveredDays: 0,
			uncoveredDays: 2,
		});
	});

	it("never dates days added to a leave year after its notice was delivered", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		const { rows } = await fixture.pool.query<{ id: string }>(
			"select id from vacation_allowance where organization_id=$1 and name='Receiving 2028'",
			[fixture.organizationId],
		);
		session.userId = fixture.ownerUserId;
		const classified = await classifyVacationPolicyExpiryRules({
			policyId: rows[0].id,
			expiryRules: "german",
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		if (!classified.success) throw new Error(classified.error);
		// The seven 2027 days are used up in January; all 30 days of 2028 are outstanding.
		await takeApproved("2028-01-10", "2028-01-18", "2028-01-03T08:00:00Z");
		await documentOpportunity(
			await (async () => {
				at("2028-10-02T10:00:00Z");
				const result = await recordExternalLeaveNotice({
					employeeId,
					leaveYear: 2028,
					days: 30,
					deliveredOn: "2028-10-02",
					deliveryMethod: "letter",
					deliveryDetails: null,
					deadline: "2029-03-31",
					requestedToTakeLeave: true,
					warnedOfLapse: true,
					supportingDocuments: null,
				});
				if (!result.success) throw new Error(result.error);
				return result.data.id;
			})(),
		);
		// Two noticed days are taken; HR then grants two more days of 2028.
		await takeApproved("2028-11-06", "2028-11-07", "2028-10-20T08:00:00Z");
		await fixture.pool.query(
			`insert into vacation_adjustment (id, employee_id, year, days, kind, reason, accrual_month, created_at)
			 values (gen_random_uuid(), $1, 2028, 2, 'accrual', 'Granted after the notice', 11, now())`,
			[employeeId],
		);
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);

		// The notice now covers 28 days: 30 stated less the 2 taken since. The 2 added stay.
		expect(await expire(new Date("2029-04-01T00:00:00Z"))).toMatchObject({ daysExpired: 28 });
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2029,
			timezone: BERLIN,
			currentDate: new Date("2029-04-02T00:00:00Z"),
		});
		expect(
			balances.balances
				.get(employeeId)
				?.earningYears?.filter((row) => row.earningYear === 2028)
				.reduce((sum, row) => sum + row.remainingDays, 0),
		).toBe(2);
	});

	it("returns days of a request denied after a 31 December notice deadline to review in the open year", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		await documentOpportunity(await recordNotice({ days: 5, deadline: "2028-12-31" }));
		at("2028-11-02T08:00:00Z");
		const absenceId = await requestVacation("2028-12-27", "2028-12-29");
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);
		// The timely pending request protects three noticed days; the other two lapse.
		expect(await expire(new Date("2029-01-01T00:00:00Z"))).toMatchObject({ daysExpired: 2 });

		at("2029-01-03T08:00:00Z");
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
		if (!reviews.success) throw new Error(reviews.error);
		expect(reviews.data).toEqual([
			expect.objectContaining({ earningYear: 2027, days: 3, reason: "denied_after_deadline" }),
		]);
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year: 2029,
			timezone: BERLIN,
			currentDate: new Date("2029-01-03T08:00:00Z"),
		});
		// Two undated days carried on, and the three under review, all requestable in 2029.
		expect(
			balances.balances
				.get(employeeId)
				?.earningYears?.filter((row) => row.earningYear === 2027)
				.reduce((sum, row) => sum + row.remainingDays, 0),
		).toBe(5);
	});

	it("counts a Z8 leave notice as evidence only once its delivery is confirmed", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		session.userId = fixture.ownerUserId;
		at("2028-02-10T09:00:00Z");
		const prepareAndSend = async (delivery: { success: boolean; error?: string }) => {
			const prepared = await prepareZ8LeaveNotice({
				employeeId,
				leaveYear: 2027,
				deadline: "2028-06-30",
				deadlineBasis: "§ 7 Abs. 3 BUrlG; carryover agreed until 30 June",
			});
			if (!prepared.success) throw new Error(prepared.error);
			vi.mocked(sendEmail).mockResolvedValueOnce({ ...delivery, messageId: "msg-1" });
			const sent = await sendZ8LeaveNotice({ noticeId: prepared.data.id });
			if (!sent.success) throw new Error(sent.error);
			return sent.data;
		};

		const failed = await prepareAndSend({ success: false, error: "550 rejected" });
		expect(failed).toMatchObject({ deliveryState: "failed" });
		expect(
			await documentLeaveOpportunity({ noticeId: failed.id, basis: "June was free." }),
		).toMatchObject({ success: false });
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 0 });

		at("2028-02-11T09:00:00Z");
		const delivered = await prepareAndSend({ success: true });
		expect(delivered).toMatchObject({ deliveryState: "delivered" });
		await documentOpportunity(delivered.id);
		expect(await expire(LAST_VALID_INSTANT)).toMatchObject({ daysExpired: 0 });
		expect(await expire(new Date("2028-07-01T00:00:00Z"))).toMatchObject({ daysExpired: 7 });
		expect(await expire(new Date("2028-07-02T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(outstanding2027(await balance2028(new Date("2028-07-02T00:00:00Z")))).toBe(0);
	});

	it("never expires another organization's notice evidence for this employee", async () => {
		await carry2027Leave({ taken: true, separateTerms: false });
		const noticeId = await recordNotice({ days: 7 });
		const otherOrganizationId = await fixture.createOrganization();
		const otherAdmin = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherAdmin.userId;
		session.organizationId = otherOrganizationId;
		expect(
			await documentLeaveOpportunity({ noticeId, basis: "Planned leave was possible." }),
		).toMatchObject({ success: false, refusal: "notice_not_found" });
		session.organizationId = fixture.organizationId;
		const member = await fixture.seedEmployee({ role: "member" });
		session.userId = member.userId;
		expect(
			(await documentLeaveOpportunity({ noticeId, basis: "Planned leave was possible." })).success,
		).toBe(false);

		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 0 });
		expect(outstanding2027(await balance2028(AFTER_DEADLINE))).toBe(7);
	});
});
