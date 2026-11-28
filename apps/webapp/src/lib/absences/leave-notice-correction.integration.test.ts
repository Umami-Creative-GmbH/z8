/**
 * #2086 (spec #2057): HR corrects a delivered leave notice that stated the wrong deadline. The
 * original notice is kept and expiry under it is suspended; only a corrected notice with the
 * confirmed corrected deadline and a fresh opportunity assessment lets the days lapse again. If the
 * notice already expired days, confirming the error restores exactly those days to their original
 * leave year at once, once. Driven through the real HR actions, vacation request, year-end, expiry
 * and balance entry points against a disposable PostgreSQL database.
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
				user: { id: session.userId, role: "user", email: "notice-correction@test.invalid" },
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
const { correctLeaveNoticeDeadline } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-notice-correction-actions");
const { requestAbsenceEffect } =
	await import("@/app/[locale]/(app)/absences/request-absence-effect");
const { prepareZ8LeaveNotice, sendZ8LeaveNotice } =
	await import("@/app/[locale]/(app)/settings/vacation/z8-leave-notice-actions");
const { sendEmail } = await import("@/lib/email/email-service");

const BERLIN = "Europe/Berlin";
const AFTER_DEADLINE = new Date("2028-06-30T22:00:00Z");
const ERROR_BASIS = "The employment contract (§ 9) carries leave until 30 September, not 30 June.";

describe("correcting a leave notice's deadline (#2086)", () => {
	vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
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

	/** Seven days of 2027 leave under a German policy carry into 2028 without a deadline. */
	async function carry2027Leave() {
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
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		if (!classified.success) throw new Error(classified.error);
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

	async function recordNotice(input: {
		days: number;
		deadline: string;
		deliveredOn?: string;
		correctionId?: string;
	}) {
		session.userId = fixture.ownerUserId;
		const deliveredOn = input.deliveredOn ?? "2028-02-01";
		at(`${deliveredOn}T10:00:00Z`);
		return recordExternalLeaveNotice({
			employeeId,
			leaveYear: 2027,
			days: input.days,
			deliveredOn,
			deliveryMethod: "letter",
			deliveryDetails: null,
			deadline: input.deadline,
			requestedToTakeLeave: true,
			warnedOfLapse: true,
			supportingDocuments: null,
			correctionId: input.correctionId ?? null,
		});
	}

	async function noticeWithOpportunity(input: {
		days: number;
		deadline: string;
		deliveredOn?: string;
		correctionId?: string;
	}) {
		const recorded = await recordNotice(input);
		if (!recorded.success) throw new Error(recorded.error);
		await documentOpportunity(recorded.data.id);
		return recorded.data.id;
	}

	async function documentOpportunity(noticeId: string) {
		session.userId = fixture.ownerUserId;
		const result = await documentLeaveOpportunity({
			noticeId,
			basis: "No operational block; the team plan left the period free.",
		});
		if (!result.success) throw new Error(result.error);
	}

	async function correct(noticeId: string, correctedDeadline: string, when: string) {
		session.userId = fixture.ownerUserId;
		at(when);
		return correctLeaveNoticeDeadline({ noticeId, correctedDeadline, basis: ERROR_BASIS });
	}

	async function expire(currentDate: Date) {
		return expireCarryoverDays(fixture.organizationId, "system-automation", currentDate, BERLIN);
	}

	async function balance(year: number, currentDate: Date) {
		const balances = await loadVacationBalances(fixture.db, {
			organizationId: fixture.organizationId,
			employeeIds: [employeeId],
			year,
			timezone: BERLIN,
			currentDate,
		});
		return balances.balances.get(employeeId);
	}

	function outstanding2027(value: Awaited<ReturnType<typeof balance>>) {
		return value?.earningYears
			?.filter((row) => row.earningYear === 2027)
			.reduce((sum, row) => sum + row.remainingDays, 0);
	}

	async function leaveNotices() {
		session.userId = fixture.ownerUserId;
		const result = await getEmployeeLeaveNotices(employeeId);
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	it("suspends expiry under the incorrect notice until a corrected notice and fresh opportunity cover the days", async () => {
		await carry2027Leave();
		const original = await noticeWithOpportunity({ days: 7, deadline: "2028-06-30" });

		const corrected = await correct(original, "2028-09-30", "2028-05-10T08:00:00Z");
		expect(corrected).toMatchObject({ success: true, data: { restoredDays: 0 } });

		// Expiry under the incorrect deadline is suspended; the days stay outstanding and undated.
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 0 });
		const afterDeadline = await balance(2028, new Date("2028-07-02T00:00:00Z"));
		expect(outstanding2027(afterDeadline)).toBe(7);
		expect(afterDeadline?.earningYears).toEqual([
			expect.objectContaining({ earningYear: 2027, expiryDate: null }),
		]);

		// The original notice is retained exactly as given, next to the correction.
		const view = await leaveNotices();
		expect(view.notices).toEqual([
			expect.objectContaining({ id: original, deadlineDate: "2028-06-30", days: 7 }),
		]);
		const correctionId = view.corrections[0]?.id as string;
		expect(view.corrections).toEqual([
			expect.objectContaining({
				noticeId: original,
				originalDeadlineDate: "2028-06-30",
				correctedDeadlineDate: "2028-09-30",
				basis: ERROR_BASIS,
				status: "awaiting_corrected_notice",
			}),
		]);

		// The corrected notice must state the confirmed corrected deadline.
		expect(
			await recordNotice({
				days: 7,
				deadline: "2028-08-31",
				deliveredOn: "2028-07-05",
				correctionId,
			}),
		).toMatchObject({ success: false, refusal: "correction_mismatch" });
		const correctedNotice = await recordNotice({
			days: 7,
			deadline: "2028-09-30",
			deliveredOn: "2028-07-05",
			correctionId,
		});
		if (!correctedNotice.success) throw new Error(correctedNotice.error);
		expect((await leaveNotices()).corrections).toEqual([
			expect.objectContaining({ status: "awaiting_opportunity" }),
		]);
		// Without a fresh opportunity assessment the corrected notice dates nothing.
		expect(await expire(new Date("2028-10-01T00:00:00Z"))).toMatchObject({ daysExpired: 0 });

		await documentOpportunity(correctedNotice.data.id);
		expect((await leaveNotices()).corrections).toEqual([
			expect.objectContaining({ status: "resolved" }),
		]);
		expect(await expire(new Date("2028-09-30T21:59:59.999Z"))).toMatchObject({ daysExpired: 0 });
		expect(await expire(new Date("2028-10-01T00:00:00Z"))).toMatchObject({ daysExpired: 7 });
		expect(outstanding2027(await balance(2028, new Date("2028-10-02T00:00:00Z")))).toBe(0);
	});

	it("restores exactly the days the incorrect notice expired, once, and they are requestable again", async () => {
		await carry2027Leave();
		const original = await noticeWithOpportunity({ days: 7, deadline: "2028-06-30" });
		// Three days of a timely pending request stay protected; four expire.
		session.userId = employeeUserId;
		at("2028-05-02T08:00:00Z");
		const pending = await requestAbsenceEffect({
			categoryId,
			startDate: "2028-06-26",
			endDate: "2028-06-28",
			startPeriod: "full_day",
			endPeriod: "full_day",
		});
		if (!pending.success) throw new Error(pending.error);
		expect(await expire(AFTER_DEADLINE)).toMatchObject({ daysExpired: 4 });
		expect(await balance(2028, new Date("2028-07-09T00:00:00Z"))).toMatchObject({
			totalDays: 33,
			remainingDays: 30,
		});

		expect(await correct(original, "2028-09-30", "2028-07-10T08:00:00Z")).toMatchObject({
			success: true,
			data: { restoredDays: 4 },
		});
		// Restored at once to 2027 leave, without the incorrect deadline.
		const restored = await balance(2028, new Date("2028-07-10T09:00:00Z"));
		expect(restored).toMatchObject({ totalDays: 37, pendingDays: 3, remainingDays: 34 });
		expect(outstanding2027(restored)).toBe(4);
		expect(restored?.earningYears?.every((row) => row.expiryDate === null)).toBe(true);

		// Repeating the correction never restores the same days twice, nor does the expiry job re-run.
		expect(await correct(original, "2028-10-31", "2028-07-11T08:00:00Z")).toMatchObject({
			success: false,
			refusal: "already_corrected",
		});
		expect(await expire(new Date("2028-07-12T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect(await balance(2028, new Date("2028-07-12T09:00:00Z"))).toMatchObject({
			totalDays: 37,
			remainingDays: 34,
		});

		// The restored 2027 days are requestable: the older leave year is charged first.
		session.userId = employeeUserId;
		at("2028-07-12T09:00:00Z");
		const request = await requestAbsenceEffect({
			categoryId,
			startDate: "2028-07-17",
			endDate: "2028-07-20",
			startPeriod: "full_day",
			endPeriod: "full_day",
		});
		if (!request.success) throw new Error(request.error);
		expect(outstanding2027(await balance(2028, new Date("2028-07-12T10:00:00Z")))).toBe(0);

		// The balance history shows the expiry and its reversal.
		const history = (await leaveNotices()).expiryHistory;
		expect(history).toEqual([
			expect.objectContaining({
				kind: "notice_expiry",
				earningYear: 2027,
				days: 4,
				deadlineDate: "2028-06-30",
				reversed: true,
			}),
			expect.objectContaining({
				kind: "notice_expiry_reversal",
				earningYear: 2027,
				days: 4,
				restoredIntoYear: 2028,
				correctedDeadlineDate: "2028-09-30",
				basis: ERROR_BASIS,
			}),
		]);
		expect((await leaveNotices()).corrections).toEqual([
			expect.objectContaining({ noticeId: original, restoredDays: 4 }),
		]);
	});

	it("keeps every day when the correction races the expiry job and a repeated correction", async () => {
		await carry2027Leave();
		const original = await noticeWithOpportunity({ days: 7, deadline: "2028-06-30" });
		session.userId = fixture.ownerUserId;
		at("2028-07-01T08:00:00Z");
		const correction = () =>
			correctLeaveNoticeDeadline({
				noticeId: original,
				correctedDeadline: "2028-09-30",
				basis: ERROR_BASIS,
			});
		const [expired, first, second] = await Promise.all([
			expire(new Date("2028-07-01T08:00:00Z")),
			correction(),
			correction(),
		]);
		const succeeded = [first, second].filter((result) => result.success);
		expect(succeeded).toHaveLength(1);
		expect([first, second].find((result) => !result.success)).toMatchObject({
			refusal: "already_corrected",
		});
		// Whichever ran first, the days the job expired (if any) came back exactly once.
		expect(succeeded[0]).toMatchObject({ data: { restoredDays: expired.daysExpired } });
		expect(outstanding2027(await balance(2028, new Date("2028-07-02T00:00:00Z")))).toBe(7);
		expect(await expire(new Date("2028-07-03T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
	});

	it("restores days expired after the year-end carried the rest onto the carried-on 2027 leave", async () => {
		await carry2027Leave();
		const original = await noticeWithOpportunity({ days: 5, deadline: "2028-12-31" });
		at("2029-01-01T00:00:00Z");
		await calculateAnnualCarryover(fixture.organizationId, 2028, "system-automation", BERLIN);
		expect(await expire(new Date("2029-01-01T00:00:00Z"))).toMatchObject({ daysExpired: 5 });
		expect(outstanding2027(await balance(2029, new Date("2029-01-02T00:00:00Z")))).toBe(2);

		expect(await correct(original, "2029-03-31", "2029-01-15T08:00:00Z")).toMatchObject({
			success: true,
			data: { restoredDays: 5 },
		});
		const restored = await balance(2029, new Date("2029-01-15T09:00:00Z"));
		expect(outstanding2027(restored)).toBe(7);
		expect(
			restored?.earningYears
				?.filter((row) => row.earningYear === 2027)
				.map((row) => row.expiryDate),
		).toEqual([null]);
		expect(await expire(new Date("2029-01-16T00:00:00Z"))).toMatchObject({ daysExpired: 0 });
		expect((await leaveNotices()).expiryHistory).toEqual([
			expect.objectContaining({ kind: "notice_expiry", days: 5 }),
			expect.objectContaining({ kind: "notice_expiry_reversal", days: 5, restoredIntoYear: 2029 }),
		]);

		// The corrected notice can date all seven days the employee still holds.
		const correctionId = (await leaveNotices()).corrections[0]?.id as string;
		const corrected = await recordNotice({
			days: 7,
			deadline: "2029-03-31",
			deliveredOn: "2029-01-16",
			correctionId,
		});
		if (!corrected.success) throw new Error(corrected.error);
		await documentOpportunity(corrected.data.id);
		expect(await expire(new Date("2029-04-01T00:00:00Z"))).toMatchObject({ daysExpired: 7 });
		expect(outstanding2027(await balance(2029, new Date("2029-04-02T00:00:00Z")))).toBe(0);
	});

	it("lets only the organization's admins correct a delivered notice with a new, future deadline", async () => {
		await carry2027Leave();
		const unassessed = await recordNotice({ days: 7, deadline: "2028-06-30" });
		if (!unassessed.success) throw new Error(unassessed.error);
		const noticeId = unassessed.data.id;

		const otherOrganizationId = await fixture.createOrganization();
		const otherAdmin = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherAdmin.userId;
		session.organizationId = otherOrganizationId;
		at("2028-05-10T08:00:00Z");
		expect(
			await correctLeaveNoticeDeadline({
				noticeId,
				correctedDeadline: "2028-09-30",
				basis: ERROR_BASIS,
			}),
		).toMatchObject({ success: false, refusal: "notice_not_found" });
		session.organizationId = fixture.organizationId;
		session.userId = employeeUserId;
		expect(
			(
				await correctLeaveNoticeDeadline({
					noticeId,
					correctedDeadline: "2028-09-30",
					basis: ERROR_BASIS,
				})
			).success,
		).toBe(false);

		session.userId = fixture.ownerUserId;
		for (const [deadline, basis, refusal] of [
			["2028-09-30", "  ", "correction_basis_required"],
			["2028-05-10", ERROR_BASIS, "deadline_not_after_today"],
			["2028-06-30", ERROR_BASIS, "deadline_unchanged"],
		] as const)
			expect(
				await correctLeaveNoticeDeadline({ noticeId, correctedDeadline: deadline, basis }),
			).toMatchObject({ success: false, refusal });

		// Not yet corrected by any of the refused attempts above.
		expect((await leaveNotices()).corrections).toEqual([]);
	});

	it("refuses an opportunity assessment on a suspended notice and a prepared Z8 notice as the corrected one", async () => {
		await carry2027Leave();
		const recorded = await recordNotice({ days: 7, deadline: "2028-06-30" });
		if (!recorded.success) throw new Error(recorded.error);
		expect(await correct(recorded.data.id, "2028-09-30", "2028-05-10T08:00:00Z")).toMatchObject({
			success: true,
		});
		session.userId = fixture.ownerUserId;
		expect(
			await documentLeaveOpportunity({ noticeId: recorded.data.id, basis: "June was free." }),
		).toMatchObject({ success: false, refusal: "notice_suspended" });

		// A Z8 notice that was never delivered gave no deadline to correct.
		at("2028-05-11T08:00:00Z");
		const prepared = await prepareZ8LeaveNotice({
			employeeId,
			leaveYear: 2027,
			deadline: "2028-09-30",
			deadlineBasis: ERROR_BASIS,
		});
		if (!prepared.success) throw new Error(prepared.error);
		expect(
			await correctLeaveNoticeDeadline({
				noticeId: prepared.data.id,
				correctedDeadline: "2028-10-31",
				basis: ERROR_BASIS,
			}),
		).toMatchObject({ success: false, refusal: "notice_not_delivered" });
	});

	it("gives the corrected notice through Z8: it states the corrected deadline and names the wrong one", async () => {
		await carry2027Leave();
		const original = await noticeWithOpportunity({ days: 7, deadline: "2028-06-30" });
		const corrected = await correct(original, "2028-09-30", "2028-05-10T08:00:00Z");
		if (!corrected.success) throw new Error(corrected.error);
		const correctionId = corrected.data.correction.id;

		session.userId = fixture.ownerUserId;
		at("2028-05-11T08:00:00Z");
		expect(
			await prepareZ8LeaveNotice({
				employeeId,
				leaveYear: 2027,
				deadline: "2028-10-31",
				deadlineBasis: ERROR_BASIS,
				correctionId,
			}),
		).toMatchObject({ success: false, refusal: "correction_mismatch" });
		const prepared = await prepareZ8LeaveNotice({
			employeeId,
			leaveYear: 2027,
			deadline: "2028-09-30",
			deadlineBasis: ERROR_BASIS,
			correctionId,
		});
		if (!prepared.success) throw new Error(prepared.error);
		expect(prepared.data).toMatchObject({ correctionId, days: 7, deadlineDate: "2028-09-30" });
		expect(prepared.data.bodyText).toContain("corrects an earlier notice");
		expect((await leaveNotices()).corrections).toEqual([
			expect.objectContaining({ status: "awaiting_corrected_notice" }),
		]);

		vi.mocked(sendEmail).mockResolvedValueOnce({ success: true, messageId: "msg-1" });
		const sent = await sendZ8LeaveNotice({ noticeId: prepared.data.id });
		if (!sent.success) throw new Error(sent.error);
		expect((await leaveNotices()).corrections).toEqual([
			expect.objectContaining({ status: "awaiting_opportunity" }),
		]);
		await documentOpportunity(prepared.data.id);
		expect(await expire(new Date("2028-10-01T00:00:00Z"))).toMatchObject({ daysExpired: 7 });
	});
});
