import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	absenceCategory,
	absenceEntry,
	vacationAllowance,
	vacationPolicyAssignment,
	vacationZ8LeaveNotice,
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
				user: { id: session.userId, role: "user", email: "notice@test.invalid" },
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

const { sendEmail } = await import("@/lib/email/email-service");
const { calculateAnnualCarryover } = await import("./vacation.service");
const { classifyVacationPolicyExpiryRules } =
	await import("@/app/[locale]/(app)/settings/vacation/expiry-classification-actions");
const { documentLeaveOpportunity, getEmployeeLeaveNotices } =
	await import("@/app/[locale]/(app)/settings/vacation/leave-notice-actions");
const {
	prepareZ8LeaveNotice,
	sendZ8LeaveNotice,
	discardZ8LeaveNotice,
	getMyLeaveNotices,
	acknowledgeLeaveNotice,
} = await import("@/app/[locale]/(app)/settings/vacation/z8-leave-notice-actions");

const BERLIN = "Europe/Berlin";
const TODAY = new Date("2028-02-10T09:00:00Z");
const mockedSendEmail = vi.mocked(sendEmail);

describe("Z8 leave notice: prepare, review and deliver (#2083)", () => {
	vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 });
	let fixture: LifecycleDatabaseFixture;
	let employeeId: string;
	let employeeUserId: string;
	let memberUserId: string;

	beforeEach(async () => {
		mockedSendEmail.mockReset();
		mockedSendEmail.mockResolvedValue({ success: true, messageId: "msg-1" });
		fixture = await createLifecycleDatabaseFixture();
		await fixture.pool.query("update organization set timezone=$2, name=$3 where id=$1", [
			fixture.organizationId,
			BERLIN,
			"Umami Test GmbH",
		]);
		await fixture.pool.query(
			"update vacation_policy_rollout set baseline_date=DATE '2026-01-01', calculations_enabled=true where organization_id=$1",
			[fixture.organizationId],
		);
		const seeded = await fixture.seedEmployee({
			role: "member",
			startDate: new Date("2020-01-01T00:00:00Z"),
			withPeriod: false,
		});
		employeeId = seeded.employeeId;
		employeeUserId = seeded.userId;
		// The user's name is the employee's name (the employee name columns are deprecated).
		await fixture.pool.query(`update "user" set name='Mara Schulz' where id=$1`, [employeeUserId]);
		memberUserId = (await fixture.seedEmployee({ role: "member" })).userId;
		session.userId = fixture.ownerUserId;
		session.organizationId = fixture.organizationId;
		await seedSevenOutstandingDaysOf2027();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(TODAY);
	});
	afterEach(async () => {
		vi.useRealTimers();
		await fixture?.close();
	});

	/**
	 * A 24-day 2027 policy designated for German rules; the employee took 17 days in 2027, so 7 days
	 * of leave year 2027 are carried into 2028, where the receiving policy's deadline is 31 March.
	 */
	async function seedSevenOutstandingDaysOf2027() {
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
					allowCarryover: false,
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
		const classified = await classifyVacationPolicyExpiryRules({
			policyId: source.id,
			expiryRules: "german",
			extraDaysSeparateTerms: false,
			extraDaysTermsBasis: null,
		});
		if (!classified.success) throw new Error(classified.error);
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
		// 2027-08-02 (Mon) .. 2027-08-24 (Tue): 17 working days.
		await fixture.db.insert(absenceEntry).values({
			organizationId: fixture.organizationId,
			employeeId,
			categoryId: category.id,
			startDate: "2027-08-02",
			endDate: "2027-08-24",
			status: "approved" as const,
		});
		await calculateAnnualCarryover(fixture.organizationId, 2027, fixture.ownerUserId, BERLIN);
	}

	function prepareInput(overrides: Record<string, unknown> = {}) {
		return {
			employeeId,
			leaveYear: 2027,
			deadline: "2028-03-31",
			deadlineBasis: "§ 7 Abs. 3 BUrlG carryover period, receiving policy deadline 31 March",
			...overrides,
		};
	}

	async function prepare(overrides: Record<string, unknown> = {}) {
		const result = await prepareZ8LeaveNotice(prepareInput(overrides));
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	async function send(noticeId: string) {
		return sendZ8LeaveNotice({ noticeId });
	}

	async function noticesView() {
		const result = await getEmployeeLeaveNotices(employeeId);
		if (!result.success) throw new Error(result.error);
		return result.data;
	}

	it("proposes a notice per leave year with its outstanding days and deadline", async () => {
		expect((await noticesView()).proposals).toEqual([
			{ leaveYear: 2027, outstandingDays: 7, proposedDeadline: "2028-03-31" },
			// This year's own leave lapses only through a notice dated after the year (ADR 0010).
			{ leaveYear: 2028, outstandingDays: 30, proposedDeadline: "2029-03-31" },
		]);
	});

	it("prepares an employee-specific notice for HR's review without sending it", async () => {
		const notice = await prepare();
		expect(notice).toMatchObject({
			employeeId,
			leaveYear: 2027,
			days: 7,
			deadlineDate: "2028-03-31",
			proposedDeadline: "2028-03-31",
			deadlineBasis: "§ 7 Abs. 3 BUrlG carryover period, receiving policy deadline 31 March",
			deliveryState: "prepared",
			deliveredAt: null,
			locale: "en",
			recipientEmail: `${employeeUserId}@lifecycle.test`,
		});
		// The deadline is valid through the final millisecond of 31 March in Berlin.
		expect(new Date(notice.deadline).toISOString()).toBe("2028-03-31T21:59:59.999Z");
		// The notice states the leave year, the outstanding days and the deadline, asks the employee
		// to take the days and warns that they can lapse.
		expect(notice.subject).toBe("Please take your outstanding vacation from 2027");
		expect(notice.bodyText).toContain("Hello Mara Schulz,");
		expect(notice.bodyText).toContain(
			"You still have 7 days of vacation from leave year 2027. Umami Test GmbH asks you to request and take these days by Friday, March 31, 2028.",
		);
		expect(notice.bodyText).toContain(
			"Vacation from leave year 2027 that you have not taken by the end of Friday, March 31, 2028 can lapse.",
		);
		expect(mockedSendEmail).not.toHaveBeenCalled();
		expect((await noticesView()).z8Notices).toEqual([
			expect.objectContaining({ id: notice.id, deliveryState: "prepared" }),
		]);
	});

	it("sends when HR chooses and keeps the exact notice and the confirmed delivery time", async () => {
		const notice = await prepare();
		vi.setSystemTime(new Date("2028-02-12T08:30:00Z"));
		const sent = await send(notice.id);
		expect(sent).toMatchObject({
			success: true,
			data: { deliveryState: "delivered", deliveredAt: new Date("2028-02-12T08:30:00Z") },
		});
		expect(mockedSendEmail).toHaveBeenCalledTimes(1);
		const [message, options] = mockedSendEmail.mock.calls[0];
		const [stored] = await fixture.db
			.select()
			.from(vacationZ8LeaveNotice)
			.where(eq(vacationZ8LeaveNotice.id, notice.id));
		expect(message).toMatchObject({
			to: `${employeeUserId}@lifecycle.test`,
			subject: stored.subject,
			html: stored.bodyHtml,
			organizationId: fixture.organizationId,
			idempotencyKey: `vacation-z8-leave-notice:${notice.id}`,
		});
		expect(options).toEqual({ durable: true });
		expect(stored).toMatchObject({
			deliveryState: "delivered",
			sentBy: fixture.ownerUserId,
			messageId: "msg-1",
			bodyText: notice.bodyText,
		});
		expect(stored.bodyHtml).toContain("2027");

		// Sending again neither re-sends nor changes the delivery.
		expect(await send(notice.id)).toMatchObject({
			success: false,
			refusal: "notice_not_prepared",
		});
		expect(mockedSendEmail).toHaveBeenCalledTimes(1);
		await expect(
			fixture.pool.query("update vacation_z8_leave_notice set body_text='changed' where id=$1", [
				notice.id,
			]),
		).rejects.toThrow(/final/);

		// The delivered notice covers the days, which stay outstanding until the opportunity is documented.
		expect((await noticesView()).coverage?.[0]).toMatchObject({
			leaveYear: 2027,
			outstandingDays: 7,
			coveredDays: 0,
			awaitingOpportunityDays: 7,
			uncoveredDays: 0,
		});
	});

	it("never establishes notice through a failed, unavailable or unknown delivery", async () => {
		const failed = await prepare();
		mockedSendEmail.mockResolvedValueOnce({ success: false, error: "550 rejected" });
		expect(await send(failed.id)).toMatchObject({
			success: true,
			data: { deliveryState: "failed", deliveryFailure: "transport_rejected", deliveredAt: null },
		});

		const unavailable = await prepare();
		mockedSendEmail.mockResolvedValueOnce({ success: false, unavailable: true });
		expect(await send(unavailable.id)).toMatchObject({
			success: true,
			data: { deliveryState: "failed", deliveryFailure: "email_unavailable" },
		});

		const unknown = await prepare();
		mockedSendEmail.mockRejectedValueOnce(new Error("connection reset"));
		expect(await send(unknown.id)).toMatchObject({
			success: true,
			data: { deliveryState: "unknown", deliveredAt: null },
		});

		// A notice claimed for sending but never answered stays queued and is never sent again.
		const queued = await prepare();
		await fixture.pool.query(
			"update vacation_z8_leave_notice set delivery_state='queued', queued_at=now() where id=$1",
			[queued.id],
		);
		expect(await send(queued.id)).toMatchObject({ success: false, refusal: "notice_not_prepared" });
		expect(mockedSendEmail).toHaveBeenCalledTimes(3);

		const view = await noticesView();
		expect(view.coverage?.[0]).toMatchObject({
			leaveYear: 2027,
			coveredDays: 0,
			awaitingOpportunityDays: 0,
			uncoveredDays: 7,
		});
		for (const notice of [failed, unavailable, unknown, queued])
			expect(
				await documentLeaveOpportunity({ noticeId: notice.id, basis: "Quiet season" }),
			).toMatchObject({ success: false, refusal: "notice_not_delivered" });
	});

	it("supports the same separate opportunity assessment as an external notice once delivered", async () => {
		const notice = await prepare();
		expect(
			await documentLeaveOpportunity({ noticeId: notice.id, basis: "Quiet season" }),
		).toMatchObject({ success: false, refusal: "notice_not_delivered" });
		await send(notice.id);
		expect(
			await documentLeaveOpportunity({ noticeId: notice.id, basis: "Quiet season in March" }),
		).toMatchObject({ success: true, data: { noticeId: notice.id, employeeId } });
		expect(
			await documentLeaveOpportunity({ noticeId: notice.id, basis: "Another basis" }),
		).toMatchObject({ success: false, refusal: "already_assessed" });
		const view = await noticesView();
		expect(view.coverage?.[0]).toMatchObject({ coveredDays: 7, uncoveredDays: 0 });
		expect(view.z8Notices[0].opportunity).toMatchObject({ basis: "Quiet season in March" });
	});

	it("lets HR confirm a different deadline but refuses a notice that cannot be given", async () => {
		const changed = await prepare({ deadline: "2028-04-30", deadlineBasis: "Agreed extension" });
		expect(changed).toMatchObject({ deadlineDate: "2028-04-30", proposedDeadline: "2028-03-31" });

		const refusal = async (overrides: Record<string, unknown>) => {
			const result = await prepareZ8LeaveNotice(prepareInput(overrides));
			return result.success ? "prepared" : result.refusal;
		};
		expect(await refusal({ deadlineBasis: "  " })).toBe("deadline_basis_required");
		expect(await refusal({ deadline: "2028-02-10" })).toBe("deadline_not_after_today");
		expect(await refusal({ leaveYear: 2026 })).toBe("no_outstanding_days");
		expect(await refusal({ leaveYear: 2029, deadline: "2030-03-31" })).toBe("no_outstanding_days");
		expect(await refusal({ leaveYear: 2028, deadline: "2028-12-31" })).toBe(
			"deadline_in_leave_year",
		);
	});

	it("refuses to send a notice once its deadline is no longer ahead", async () => {
		const notice = await prepare();
		vi.setSystemTime(new Date("2028-03-31T10:00:00Z"));
		expect(await send(notice.id)).toMatchObject({
			success: false,
			refusal: "deadline_not_after_today",
		});
		expect((await noticesView()).z8Notices[0]).toMatchObject({ deliveryState: "prepared" });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it("discards a prepared notice without sending it", async () => {
		const notice = await prepare();
		expect(await discardZ8LeaveNotice({ noticeId: notice.id })).toMatchObject({
			success: true,
			data: { deliveryState: "discarded" },
		});
		expect(await send(notice.id)).toMatchObject({ success: false, refusal: "notice_not_prepared" });
		expect(mockedSendEmail).not.toHaveBeenCalled();
	});

	it("shows the employee their delivered notice and takes an optional acknowledgement", async () => {
		const delivered = await prepare();
		await send(delivered.id);
		await prepare();

		session.userId = employeeUserId;
		const mine = await getMyLeaveNotices();
		expect(mine).toMatchObject({
			success: true,
			data: [
				{
					id: delivered.id,
					leaveYear: 2027,
					days: 7,
					subject: delivered.subject,
					bodyText: delivered.bodyText,
					acknowledgedAt: null,
				},
			],
		});
		vi.setSystemTime(new Date("2028-02-15T10:00:00Z"));
		expect(await acknowledgeLeaveNotice({ noticeId: delivered.id })).toMatchObject({
			success: true,
			data: { acknowledgedAt: new Date("2028-02-15T10:00:00Z") },
		});
		expect(await acknowledgeLeaveNotice({ noticeId: delivered.id })).toMatchObject({
			success: false,
			refusal: "already_acknowledged",
		});

		// Another employee cannot see or acknowledge it.
		session.userId = memberUserId;
		expect(await getMyLeaveNotices()).toMatchObject({ success: true, data: [] });
		expect(await acknowledgeLeaveNotice({ noticeId: delivered.id })).toMatchObject({
			success: false,
			refusal: "notice_not_found",
		});
	});

	it("is scoped to the organization and to org admins", async () => {
		const notice = await prepare();
		session.userId = memberUserId;
		expect(await prepareZ8LeaveNotice(prepareInput())).toMatchObject({ success: false });
		expect(await send(notice.id)).toMatchObject({ success: false });
		expect(await discardZ8LeaveNotice({ noticeId: notice.id })).toMatchObject({ success: false });

		session.userId = fixture.ownerUserId;
		const otherOrganizationId = await fixture.createOrganization();
		const foreign = await fixture.seedEmployee({ organizationId: otherOrganizationId });
		expect(
			await prepareZ8LeaveNotice(prepareInput({ employeeId: foreign.employeeId })),
		).toMatchObject({ success: false, code: "NotFoundError" });

		const otherAdmin = await fixture.seedEmployee({
			organizationId: otherOrganizationId,
			role: "owner",
		});
		session.userId = otherAdmin.userId;
		session.organizationId = otherOrganizationId;
		expect(await send(notice.id)).toMatchObject({ success: false, refusal: "notice_not_found" });
		expect(await discardZ8LeaveNotice({ noticeId: notice.id })).toMatchObject({
			success: false,
			refusal: "notice_not_found",
		});
		expect(mockedSendEmail).not.toHaveBeenCalled();
	});
});
