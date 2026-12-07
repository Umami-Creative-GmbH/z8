/**
 * #1992: who may read § 12 TzBfG on-call status and acknowledge short notice, and what each
 * audience sees. Real PostgreSQL; only the session provider is stubbed.
 */
import { Temporal } from "temporal-polyfill";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localInstant, onCallFixture } from "@/lib/statutory/on-call/__tests__/on-call-fixture";
import { reviewItemsWith } from "@/lib/statutory/review-items";
import { integrationAdminPool } from "@/test/integration-database";
import type { StubCaller } from "@/test/organization-action";
import { statutoryFixture } from "@/test/statutory-fixtures";

const harness = vi.hoisted(() => ({ caller: null as StubCaller | null }));

vi.mock("@/lib/effect/runtime", async () => {
	const { db } = await import("@/db");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		organizationActionStubLayer(() => harness.caller, { db }),
	);
});

const {
	acknowledgeOnCallOutsideFrameAction,
	acknowledgeOnCallShortNoticeAction,
	getEmployeeOnCallStatusAction,
	getOnCallReferencePeriodAction,
	listOnCallPayrollReferenceRowsAction,
} = await import("./on-call-actions");
const { listStatutoryReviewsAction } = await import("./statutory-review-actions");
const { commitEmployeeContractChangeAction } = await import("./actions");

/** The on-call findings Reviews & Conflicts lists, documented ones included. */
const listReviews = () =>
	listStatutoryReviewsAction({ domains: ["on_call"], includeResolved: true });

async function reviewOf(kind: string) {
	const listed = await listReviews();
	if (!listed.success) throw new Error(listed.error);
	return reviewItemsWith(listed.data.items, "on_call_finding").find((item) => item.kind === kind);
}

describe("on-call actions (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t1992-actions");
	const onCall = onCallFixture(admin, fx);

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	async function scenario() {
		const org = await onCall.organization("a");
		const owner = await fx.user("owner");
		await fx.membership(org, owner, "owner");
		const worker = await fx.employee(org, "worker");
		await fx.membership(org, worker, "member");
		await onCall.onCallTerms(org, worker, { kind: "unspecified" });
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		const stranger = await fx.employee(org, "stranger", { role: "manager" });
		await fx.membership(org, stranger, "member");
		await admin.query(
			`INSERT INTO employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 VALUES ($1, $2, true, $3)`,
			[worker.employeeId, manager.employeeId, owner.userId],
		);
		// Real dates: these actions judge the window around today.
		const now = Temporal.Now.instant();
		const today = now.toZonedDateTimeISO(org.timezone).toPlainDate();
		const shiftId = await onCall.shift(org, {
			employeeId: worker.employeeId,
			date: today.add({ days: 2 }).toString(),
			startTime: "09:00",
			endTime: "13:00",
			publishedAt: localInstant(today.toString(), "00:00", org.timezone),
		});
		await onCall.absence(org, worker, {
			type: "sick",
			startDate: today.subtract({ days: 1 }).toString(),
			endDate: today.subtract({ days: 1 }).toString(),
		});
		const as = (
			who: { userId: string },
			membershipRole: string,
			employee: StubCaller["employee"],
		) => {
			harness.caller = {
				userId: who.userId,
				activeOrganizationId: org.id,
				membershipRole,
				employee,
			};
		};
		return { org, owner, worker, manager, stranger, shiftId, today, as };
	}

	it("lets an org admin list, acknowledge and see the documented reason", async () => {
		const { owner, worker, shiftId, as } = await scenario();
		as(owner, "owner", null);
		// The name comes from the user, not the deprecated employee name columns.
		await admin.query(
			`UPDATE "user" SET first_name = 'Ada', last_name = 'Lovelace' WHERE id = $1`,
			[worker.userId],
		);
		await admin.query(`UPDATE employee SET first_name = NULL, last_name = NULL WHERE id = $1`, [
			worker.employeeId,
		]);

		const notice = await reviewOf("on_call_short_notice");
		expect(notice).toMatchObject({
			employeeId: worker.employeeId,
			employeeName: "Ada Lovelace",
			subjectKey: `shift:${shiftId}`,
			acknowledgementStatus: "none",
		});

		expect(
			await acknowledgeOnCallShortNoticeAction({
				shiftId,
				expectedFingerprint: "v1:not-what-was-shown",
				reason: "Worker asked for the extra call",
			}),
		).toMatchObject({ success: false, code: "ValidationError" });

		const acknowledged = await acknowledgeOnCallShortNoticeAction({
			shiftId,
			expectedFingerprint: notice?.inputFingerprint ?? "",
			reason: "Worker asked for the extra call",
		});
		expect(acknowledged.success).toBe(true);
		expect(await reviewOf("on_call_short_notice")).toMatchObject({
			acknowledgementStatus: "current",
			detail: { documentedReason: "Worker asked for the extra call" },
		});
	});

	it("refuses each invalid frame with its own reason, and only oversized input outright", async () => {
		const { org, owner, worker, as } = await scenario();
		as(owner, "owner", null);
		const slot = (weekday: number, startMinute: number, endMinute: number) => ({
			weekday,
			startMinute,
			endMinute,
		});
		const many = (count: number) =>
			Array.from({ length: count }, (_, i) => slot((i % 7) + 1, i * 2, i * 2 + 1));
		const commit = (onCallFrame: ReturnType<typeof slot>[]) =>
			commitEmployeeContractChangeAction({
				employeeId: worker.employeeId,
				validFromDate: "2026-06-01",
				contractType: "hourly",
				hourlyRate: 15,
				scheduleSource: "on_call",
				onCallHoursKind: "unspecified",
				onCallFrame,
			});
		await onCall.employmentPeriod(org, worker, "2025-01-01T00:00:00Z");

		for (const [frame, refusal] of [
			[[slot(8, 0, 60)], "invalid_on_call_frame_slot"],
			[[slot(1, 0.5, 60)], "invalid_on_call_frame_slot"],
			[[slot(1, 600, 1441)], "invalid_on_call_frame_slot"],
			[[slot(1, 0, 60), slot(1, 30, 90)], "on_call_frame_slots_overlap"],
			[many(71), "too_many_on_call_frame_slots"],
		] as const) {
			expect(await commit([...frame])).toMatchObject({ success: false, refusal });
		}
		const oversized = await commit(many(501));
		expect(oversized).toMatchObject({ success: false });
		expect(oversized).not.toMatchObject({ refusal: "too_many_on_call_frame_slots" });
		expect(await commit([slot(1, 0, 1440)])).toMatchObject({ success: true });
	});

	it("lets only an org admin record the employee's agreement to a call outside the frame", async () => {
		const { owner, worker, manager, shiftId, as } = await scenario();
		// 08:00–11:00 every day: the 09:00–13:00 call runs two hours past it.
		await admin.query(
			`UPDATE employee_employment_history SET on_call_frame = $2 WHERE employee_id = $1`,
			[
				worker.employeeId,
				JSON.stringify(
					[1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
						weekday,
						startMinute: 480,
						endMinute: 660,
					})),
				),
			],
		);
		as(owner, "owner", null);
		const outsideFrame = () => reviewOf("on_call_outside_frame");
		const shown = await outsideFrame();
		expect(shown).toMatchObject({
			subjectKey: `shift:${shiftId}`,
			acknowledgementStatus: "none",
			detail: { figures: { used: { unit: "minutes", value: 120 } } },
		});
		const input = {
			shiftId,
			expectedFingerprint: shown?.inputFingerprint ?? "",
			reason: "Worker offered to stay longer",
		};

		for (const who of [manager, worker]) {
			as(who, "member", { id: who.employeeId, role: "employee", former: false });
			expect(await acknowledgeOnCallOutsideFrameAction(input)).toMatchObject({
				success: false,
				code: "AuthorizationError",
			});
		}

		as(owner, "owner", null);
		expect(await acknowledgeOnCallOutsideFrameAction({ ...input, reason: "  " })).toMatchObject({
			success: false,
			refusal: "statutory_reason_required",
		});
		expect((await outsideFrame())?.acknowledgementStatus).toBe("none");

		expect(await acknowledgeOnCallOutsideFrameAction(input)).toMatchObject({ success: true });
		expect(await outsideFrame()).toMatchObject({
			acknowledgementStatus: "current",
			detail: { documentedReason: "Worker offered to stay longer" },
		});
	});

	it("refuses review listing and acknowledgement below org admin", async () => {
		const { manager, shiftId, as } = await scenario();
		as(manager, "member", { id: manager.employeeId, role: "manager", former: false });

		expect(await listReviews()).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(
			await acknowledgeOnCallShortNoticeAction({
				shiftId,
				expectedFingerprint: "v1:x",
				reason: "x",
			}),
		).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(
			await listOnCallPayrollReferenceRowsAction({
				startDate: "2026-01-01",
				endDate: "2026-01-31",
				method: "three_months",
			}),
		).toMatchObject({ success: false, code: "AuthorizationError" });
	});

	it("shows a scoped manager and the employee the wage-free status, and nobody else", async () => {
		const { owner, worker, manager, stranger, today, as } = await scenario();

		as(manager, "member", { id: manager.employeeId, role: "manager", former: false });
		const managerView = await getEmployeeOnCallStatusAction({ employeeId: worker.employeeId });
		expect(managerView.success).toBe(true);
		if (!managerView.success) return;
		expect(managerView.data).toMatchObject({
			audience: "restricted",
			hasOnCallTerms: true,
			terms: { hoursKind: "unspecified", weeklyMinutes: null, dailyMinutes: null },
		});
		const restrictedNotice = managerView.data.findings.find(
			(f) => f.kind === "on_call_short_notice",
		);
		expect(restrictedNotice).toMatchObject({ adminDetail: null, inputFingerprint: null });
		expect(JSON.stringify(managerView.data)).not.toMatch(/hourly|wage|rate|cents/i);
		expect(managerView.data.referenceEvents.map((e) => [e.kind, e.eventDate])).toEqual([
			["sick_leave", today.subtract({ days: 1 }).toString()],
		]);

		as(worker, "member", { id: worker.employeeId, role: "employee", former: false });
		const selfView = await getEmployeeOnCallStatusAction({ employeeId: worker.employeeId });
		expect(selfView).toMatchObject({ success: true, data: { audience: "restricted" } });
		const selfReference = await getOnCallReferencePeriodAction({
			employeeId: worker.employeeId,
			eventDate: today.toString(),
			method: "thirteen_weeks",
		});
		expect(selfReference).toMatchObject({ success: true, data: { method: "thirteen_weeks" } });

		as(stranger, "member", { id: stranger.employeeId, role: "manager", former: false });
		expect(await getEmployeeOnCallStatusAction({ employeeId: worker.employeeId })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});

		as(owner, "owner", null);
		const adminView = await getEmployeeOnCallStatusAction({ employeeId: worker.employeeId });
		expect(adminView).toMatchObject({ success: true, data: { audience: "full" } });
		const adminNotice = adminView.success
			? adminView.data.findings.find((f) => f.kind === "on_call_short_notice")
			: undefined;
		expect(adminNotice?.inputFingerprint).toMatch(/^v1:/);
	});

	it("lists payroll reference rows for the period's sick leave", async () => {
		const { owner, worker, today, as } = await scenario();
		as(owner, "owner", null);

		const rows = await listOnCallPayrollReferenceRowsAction({
			startDate: today.subtract({ days: 3 }).toString(),
			endDate: today.toString(),
			method: "three_months",
		});

		expect(rows).toMatchObject({
			success: true,
			data: [
				{
					employeeId: worker.employeeId,
					// The user's name, not the employee columns ("worker Test").
					employeeName: "worker",
					kind: "sick_leave",
					eventDate: today.subtract({ days: 1 }).toString(),
				},
			],
		});
	});

	it("lists every on-call employee of the period in one pass, and nobody whose terms ended before it", async () => {
		const { org, owner, worker, today, as } = await scenario();
		const second = await fx.employee(org, "second");
		await onCall.onCallTerms(org, second, { kind: "exact", weeklyMinutes: 600 });
		await onCall.holiday(org, second, today.subtract({ days: 2 }).toString());
		const former = await fx.employee(org, "former");
		await onCall.onCallTerms(org, former, {
			kind: "unspecified",
			until: today.subtract({ days: 30 }).toString(),
		});
		await onCall.absence(org, former, {
			type: "sick",
			startDate: today.subtract({ days: 1 }).toString(),
			endDate: today.subtract({ days: 1 }).toString(),
		});
		as(owner, "owner", null);

		const rows = await listOnCallPayrollReferenceRowsAction({
			startDate: today.subtract({ days: 3 }).toString(),
			endDate: today.toString(),
			method: "three_months",
		});

		expect(
			rows.success ? rows.data.map((row) => [row.employeeId, row.kind, row.eventDate]) : rows,
		).toEqual([
			[second.employeeId, "public_holiday", today.subtract({ days: 2 }).toString()],
			[worker.employeeId, "sick_leave", today.subtract({ days: 1 }).toString()],
		]);
	});

	it("lists payroll reference rows to a payroll-grant holder for the employees the grant covers only", async () => {
		const { org, owner, worker, today, as } = await scenario();
		const second = await fx.employee(org, "second");
		await onCall.onCallTerms(org, second, { kind: "exact", weeklyMinutes: 600 });
		await onCall.holiday(org, second, today.subtract({ days: 2 }).toString());
		const officer = await fx.employee(org, "officer");
		await fx.membership(org, officer, "member");
		const grantId = crypto.randomUUID();
		await admin.query(
			`INSERT INTO payroll_access_grant
			 (id, organization_id, payroll_employee_id, scope, is_active, created_by, updated_at)
			 VALUES ($1, $2, $3, 'specific', true, $4, now())`,
			[grantId, org.id, officer.employeeId, owner.userId],
		);
		await admin.query(
			`INSERT INTO payroll_access_employee (organization_id, grant_id, employee_id, created_by)
			 VALUES ($1, $2, $3, $4)`,
			[org.id, grantId, worker.employeeId, owner.userId],
		);
		const period = {
			startDate: today.subtract({ days: 3 }).toString(),
			endDate: today.toString(),
			method: "three_months" as const,
		};
		const listed = (rows: Awaited<ReturnType<typeof listOnCallPayrollReferenceRowsAction>>) =>
			rows.success ? rows.data.map((row) => [row.employeeId, row.kind, row.eventDate]) : rows;

		as(officer, "member", { id: officer.employeeId, role: "employee", former: false });
		const rows = await listOnCallPayrollReferenceRowsAction(period);
		expect(listed(rows)).toEqual([
			[worker.employeeId, "sick_leave", today.subtract({ days: 1 }).toString()],
		]);
		// Hours only, never wages or amounts.
		expect(JSON.stringify(rows)).not.toMatch(/hourly|wage|rate|cents|€/i);

		// Without the grant (and not an org admin) the list is refused.
		await admin.query(`UPDATE payroll_access_grant SET is_active = false WHERE id = $1`, [grantId]);
		expect(await listOnCallPayrollReferenceRowsAction(period)).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});

		// An org admin still sees everyone.
		as(owner, "owner", null);
		expect(listed(await listOnCallPayrollReferenceRowsAction(period))).toEqual([
			[second.employeeId, "public_holiday", today.subtract({ days: 2 }).toString()],
			[worker.employeeId, "sick_leave", today.subtract({ days: 1 }).toString()],
		]);
	});

	/** An effective departure whose last working day is `lastWorkingDay` (Europe/Berlin, winter). */
	async function leftOn(
		org: { id: string },
		who: { employeeId: string },
		lastWorkingDay: string,
		recordedBy: { userId: string },
	) {
		const cutoff = `${lastWorkingDay}T23:00:00Z`;
		await admin.query("UPDATE employee SET is_active = false WHERE id = $1", [who.employeeId]);
		const { rows } = await admin.query<{ id: string }>(
			`INSERT INTO employee_employment_period
			   (organization_id, employee_id, status, started_at, ended_at, start_provenance)
			 VALUES ($1, $2, 'closed', '2025-01-01T00:00:00Z', $3, 'recorded') RETURNING id`,
			[org.id, who.employeeId, cutoff],
		);
		await admin.query(
			`INSERT INTO employee_departure
			   (organization_id, employee_id, employment_period_id, mode, last_working_day, timezone,
			    cutoff_at, created_by, request_id, request_fingerprint, revision, status, effective_at)
			 VALUES ($1, $2, $3, 'scheduled', $4, 'Europe/Berlin', $5, $6, gen_random_uuid(),
			         'test', 1, 'effective', $5)`,
			[org.id, who.employeeId, rows[0].id, lastWorkingDay, cutoff, recordedBy.userId],
		);
	}

	async function grantCovering(
		org: { id: string },
		officer: { employeeId: string },
		owner: { userId: string },
		covered: readonly { employeeId: string }[],
	) {
		const grantId = crypto.randomUUID();
		await admin.query(
			`INSERT INTO payroll_access_grant
			 (id, organization_id, payroll_employee_id, scope, is_active, created_by, updated_at)
			 VALUES ($1, $2, $3, 'specific', true, $4, now())`,
			[grantId, org.id, officer.employeeId, owner.userId],
		);
		for (const who of covered) {
			await admin.query(
				`INSERT INTO payroll_access_employee (organization_id, grant_id, employee_id, created_by)
				 VALUES ($1, $2, $3, $4)`,
				[org.id, grantId, who.employeeId, owner.userId],
			);
		}
		return grantId;
	}

	it("lists an on-call employee who left during the period to a grant holder covering them, as to an org admin", async () => {
		const { org, owner, worker, as } = await scenario();
		const leaver = await fx.employee(org, "leaver");
		await onCall.onCallTerms(org, leaver, { kind: "unspecified" });
		await onCall.absence(org, leaver, {
			type: "sick",
			startDate: "2026-03-03",
			endDate: "2026-03-10",
		});
		await leftOn(org, leaver, "2026-03-15", owner);
		const officer = await fx.employee(org, "officer");
		await fx.membership(org, officer, "member");
		await grantCovering(org, officer, owner, [worker, leaver]);
		const period = {
			startDate: "2026-03-01",
			endDate: "2026-03-31",
			method: "three_months" as const,
		};
		const listed = (rows: Awaited<ReturnType<typeof listOnCallPayrollReferenceRowsAction>>) =>
			rows.success ? rows.data.map((row) => [row.employeeId, row.kind, row.eventDate]) : rows;
		const expected = [[leaver.employeeId, "sick_leave", "2026-03-03"]];

		as(owner, "owner", null);
		expect(listed(await listOnCallPayrollReferenceRowsAction(period))).toEqual(expected);

		as(officer, "member", { id: officer.employeeId, role: "employee", former: false });
		expect(listed(await listOnCallPayrollReferenceRowsAction(period))).toEqual(expected);
	});

	it("lists only the workspace's selected employees, within the reader's payroll access", async () => {
		const { org, owner, worker, today, as } = await scenario();
		const second = await fx.employee(org, "second");
		await onCall.onCallTerms(org, second, { kind: "exact", weeklyMinutes: 600 });
		await onCall.holiday(org, second, today.subtract({ days: 2 }).toString());
		const officer = await fx.employee(org, "officer");
		await fx.membership(org, officer, "member");
		await grantCovering(org, officer, owner, [worker]);
		const period = {
			startDate: today.subtract({ days: 3 }).toString(),
			endDate: today.toString(),
			method: "three_months" as const,
		};
		const listed = (rows: Awaited<ReturnType<typeof listOnCallPayrollReferenceRowsAction>>) =>
			rows.success ? rows.data.map((row) => [row.employeeId, row.kind, row.eventDate]) : rows;

		as(owner, "owner", null);
		expect(
			listed(
				await listOnCallPayrollReferenceRowsAction({ ...period, employeeIds: [second.employeeId] }),
			),
		).toEqual([[second.employeeId, "public_holiday", today.subtract({ days: 2 }).toString()]]);

		// A selection never widens the grant: the uncovered employee stays out.
		as(officer, "member", { id: officer.employeeId, role: "employee", former: false });
		expect(
			listed(
				await listOnCallPayrollReferenceRowsAction({
					...period,
					employeeIds: [second.employeeId, worker.employeeId],
				}),
			),
		).toEqual([[worker.employeeId, "sick_leave", today.subtract({ days: 1 }).toString()]]);
		expect(
			listed(
				await listOnCallPayrollReferenceRowsAction({ ...period, employeeIds: [second.employeeId] }),
			),
		).toEqual([]);
	});

	it("refuses a payroll range longer than three months", async () => {
		const { owner, as } = await scenario();
		as(owner, "owner", null);

		expect(
			await listOnCallPayrollReferenceRowsAction({
				startDate: "2026-01-01",
				endDate: "2026-04-01",
				method: "three_months",
			}),
		).toMatchObject({ success: false, code: "ValidationError" });
		expect(
			await listOnCallPayrollReferenceRowsAction({
				startDate: "2026-01-01",
				endDate: "2026-03-31",
				method: "three_months",
			}),
		).toMatchObject({ success: true });
	});
});
