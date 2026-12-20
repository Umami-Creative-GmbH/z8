/**
 * A decider of personal details change requests leaves (#2072, spec #2068):
 * the kind fixes its own route (org admins and covering payroll access holders
 * but the requester), so the leaver's assignment is never handed over to the
 * departure's replacement. The personal details module re-routes the request
 * to a current decider when the leaver was its last assignee, and an
 * offboarding review surfaces a request no one is left to decide.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/organization/personal-details
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalWorkflowDatabase } from "@/lib/approvals/workflow/repository";
import { AuditTrail } from "@/lib/audit-trail";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import {
	createApprovalHandoverHandler,
	createApprovalHandoverRuntime,
} from "@/lib/employee-lifecycle/approval-handover";
import { createApprovalReleaseHandler } from "@/lib/employee-lifecycle/approval-release";
import { createDepartureCommands } from "@/lib/employee-lifecycle/commands";
import {
	applyApprovalDuties,
	planApprovalDuties,
} from "@/lib/employee-lifecycle/deactivation/approval-duties";
import { runDepartureTaskDelivery } from "@/lib/employee-lifecycle/delivery";
import {
	createDepartureTaskOutbox,
	type DepartureTaskClaim,
} from "@/lib/employee-lifecycle/outbox";
import { insertDeactivation } from "@/lib/employee-lifecycle/receipts";
import {
	enableCanonicalAbsences,
	seedPendingAbsenceWorkflow,
} from "@/lib/employee-lifecycle/testing/approval-workflow.test.fixture";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { requestPersonalDetailsChange } from "./personal-details";
import { releaseLeavingPersonalDetailsDecider } from "./change-requests";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };
// 28 November 2026, 11:00 in Berlin.
const SUBMITTED_AT = parseInstant("2026-11-28T10:00:00Z");

describe("a personal details decider leaves", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let owner: SeededEmployee;
	let replacement: SeededEmployee;
	let now: Instant = SUBMITTED_AT;
	const clock = { nowInstant: () => now };

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture?.close();
	});
	beforeEach(async () => {
		now = SUBMITTED_AT;
		organizationId = await fixture.createOrganization();
		await fixture.pool.query("update organization set timezone = 'Europe/Berlin' where id = $1", [
			organizationId,
		]);
		owner = await fixture.seedEmployee({ organizationId, role: "owner" });
		// A manager of the organization: never a decider of personal details.
		replacement = await fixture.seedEmployee({ organizationId });
		await fixture.pool.query("update employee set role = 'manager' where id = $1", [
			replacement.employeeId,
		]);
	});

	function seed(role: "admin" | "member" = "member") {
		return fixture.seedEmployee({ organizationId, role });
	}

	async function request(requester: SeededEmployee) {
		const { requestId, status } = await requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "bank_account",
				validFrom: "2026-12-01",
				value: ERIKA,
			},
			{ clock },
		);
		expect(status).toBe("open");
		const result = await fixture.pool.query<{ approval_workflow_id: string }>(
			"select approval_workflow_id from personal_details_change_request where id = $1",
			[requestId],
		);
		return { requestId, workflowId: result.rows[0]?.approval_workflow_id ?? "" };
	}

	function commands() {
		return createDepartureCommands({
			db: fixture.db,
			clock,
			clockOut: { close: async () => ({ kind: "not_running" }) },
		});
	}

	async function offboard(leaving: SeededEmployee) {
		now = SUBMITTED_AT.add({ hours: 1 });
		const result = await commands().offboardNow(
			{ userId: owner.userId, organizationId },
			{
				employeeId: leaving.employeeId,
				requestId: randomUUID(),
				replacementEmployeeId: replacement.employeeId,
				acknowledgeUnassignedDuties: false,
			},
		);
		if (result.status !== "effective") throw new Error(`departure ${result.status}`);
		return result.departureId;
	}

	/** The handover and release tasks of a departure, or of a deactivation. */
	async function tasks(anchorId: string) {
		const result = await fixture.pool.query<{
			id: string;
			kind: string;
			status: string;
			payload: Record<string, unknown>;
		}>(
			`select id, kind, status, payload from employee_departure_task
			 where organization_id = $1 and (departure_id = $2 or deactivation_id = $2)
				and kind in ('approval_handover', 'approval_release')
			 order by kind, payload->>'assignmentId'`,
			[organizationId, anchorId],
		);
		return result.rows;
	}

	async function claim(taskId: string): Promise<DepartureTaskClaim> {
		const claimToken = randomUUID();
		const result = await fixture.pool.query(
			`update employee_departure_task
			 set status = 'processing', claim_token = $3, attempt_count = attempt_count + 1,
				available_at = $4, last_error = null
			 where organization_id = $1 and id = $2
			 returning id, employee_id, employment_period_id, departure_id, deactivation_id, kind,
				payload, attempt_count`,
			[organizationId, taskId, claimToken, new Date(now.add({ minutes: 5 }).epochMilliseconds)],
		);
		const row = result.rows[0];
		return {
			id: row.id,
			organizationId,
			employeeId: row.employee_id,
			employmentPeriodId: row.employment_period_id,
			departureId: row.departure_id,
			deactivationId: row.deactivation_id,
			kind: row.kind,
			payload: row.payload,
			claimToken,
			attemptCount: row.attempt_count,
		};
	}

	/** Delivers every task of the departure through the production delivery loop. */
	async function deliverAll(departureId: string) {
		for (const task of await tasks(departureId)) {
			const claimed = await claim(task.id);
			await runDepartureTaskDelivery({
				outbox: { ...createDepartureTaskOutbox(fixture.db), claimDue: async () => [claimed] },
				now,
				handlers: {
					approval_handover: createApprovalHandoverHandler({
						database: fixture.db,
						clock,
						runtime: createApprovalHandoverRuntime(
							fixture.db as unknown as ApprovalWorkflowDatabase,
							clock,
						),
					}),
					approval_release: createApprovalReleaseHandler({
						database: fixture.db,
						clock,
						releases: {
							personal_details_change: (input) =>
								releaseLeavingPersonalDetailsDecider(input, { clock }),
						},
					}),
				},
			});
		}
	}

	async function reviews(departureId: string) {
		const result = await fixture.pool.query<{
			status: string;
			metadata: Record<string, unknown>;
		}>(
			`select status, metadata from employee_departure_review
			 where organization_id = $1 and departure_id = $2 and kind = 'approval_handover'`,
			[organizationId, departureId],
		);
		return result.rows;
	}

	async function pendingApprovers(workflowId: string) {
		const result = await fixture.pool.query<{ approver_employee_id: string }>(
			`select approver_employee_id from approval_stage_assignment
			 where organization_id = $1 and workflow_id = $2 and status = 'pending'
			 order by approver_employee_id`,
			[organizationId, workflowId],
		);
		return result.rows.map((row) => row.approver_employee_id);
	}

	it("hands nothing over to the replacement while other deciders keep their assignments", async () => {
		const leaving = await seed("admin");
		const worker = await seed();
		const { workflowId } = await request(worker);
		expect(await pendingApprovers(workflowId)).toEqual(
			[owner.employeeId, leaving.employeeId].toSorted(),
		);

		const departureId = await offboard(leaving);
		expect((await tasks(departureId)).map((task) => task.kind)).not.toContain("approval_handover");
		await deliverAll(departureId);

		const pending = await pendingApprovers(workflowId);
		expect(pending).toContain(owner.employeeId);
		expect(pending).not.toContain(replacement.employeeId);
	});

	it("hands an absence duty over to the replacement as before while the personal details duty stays", async () => {
		const leaving = await seed("admin");
		const worker = await seed();
		await fixture.pool.query(
			`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values ($1, $2, $3, true, $4, $5, $5)`,
			[
				randomUUID(),
				worker.employeeId,
				replacement.employeeId,
				owner.userId,
				new Date(SUBMITTED_AT.epochMilliseconds),
			],
		);
		const tenant = { ...fixture, organizationId };
		await enableCanonicalAbsences(tenant, new Date(SUBMITTED_AT.epochMilliseconds));
		const absence = await seedPendingAbsenceWorkflow(tenant, {
			requester: worker,
			approverEmployeeIds: [leaving.employeeId],
			at: new Date(SUBMITTED_AT.epochMilliseconds),
		});
		const { workflowId } = await request(worker);

		const departureId = await offboard(leaving);
		expect((await tasks(departureId)).map((task) => [task.kind, task.payload.workflowId])).toEqual([
			["approval_handover", absence.workflow],
			["approval_release", workflowId],
		]);
		await deliverAll(departureId);

		expect(await pendingApprovers(absence.workflow)).toEqual([replacement.employeeId]);
		expect(await pendingApprovers(workflowId)).toContain(owner.employeeId);
		expect(await pendingApprovers(workflowId)).not.toContain(replacement.employeeId);
	});

	it("resolves a pending release cleanly once the requester's leaving cancelled the request", async () => {
		const leaving = await seed("admin");
		const worker = await seed();
		const { requestId, workflowId } = await request(worker);

		const departureId = await offboard(leaving);
		expect((await tasks(departureId)).map((task) => [task.kind, task.status])).toEqual([
			["approval_release", "pending"],
		]);
		// Before the release runs, the requester leaves too: Employment ending cancels the request.
		await offboard(worker);
		const cancelled = await fixture.pool.query<{ status: string }>(
			"select status from personal_details_change_request where id = $1",
			[requestId],
		);
		expect(cancelled.rows).toEqual([{ status: "cancelled" }]);
		expect(await pendingApprovers(workflowId)).toEqual([]);

		await deliverAll(departureId);

		expect(await tasks(departureId)).toEqual([
			expect.objectContaining({ kind: "approval_release", status: "completed" }),
		]);
		expect(await reviews(departureId)).toEqual([]);
		expect(await pendingApprovers(workflowId)).toEqual([]);
	});

	it("releases a deactivated decider the same way, without a handover", async () => {
		const leaving = await seed("admin");
		const { workflowId } = await request(owner);
		const laterAdmin = await seed("admin");

		now = SUBMITTED_AT.add({ hours: 1 });
		const context = {
			organizationId,
			employeeId: leaving.employeeId,
			at: now,
			organizationTimeZone: "Europe/Berlin",
			employmentPeriodId: leaving.employmentPeriodId,
			replacementManagers: {},
			replaceManagers: true,
		};
		const plan = await planApprovalDuties(fixture.db, context, {});
		expect(plan.handovers).toEqual([]);
		const { id: deactivationId } = await fixture.db.transaction((tx) =>
			insertDeactivation(tx, {
				organizationId,
				employeeId: leaving.employeeId,
				employmentPeriodId: leaving.employmentPeriodId,
				deactivatedAt: now,
				createdBy: owner.userId,
				reason: "employee_deactivated",
				requestId: randomUUID(),
				requestFingerprint: "fingerprint",
				replacementManagers: {},
			}),
		);
		await fixture.pool.query(
			"update employee set is_active = false, deactivated_at = $3 where organization_id = $1 and id = $2",
			[organizationId, leaving.employeeId, new Date(now.epochMilliseconds)],
		);
		await fixture.db.transaction((tx) =>
			applyApprovalDuties(
				tx,
				{
					...context,
					actorUserId: owner.userId,
					deactivationId,
					reason: "employee_deactivated",
					audit: new AuditTrail(),
				},
				plan,
			),
		);

		expect((await tasks(deactivationId)).map((task) => task.kind)).toEqual(["approval_release"]);
		await deliverAll(deactivationId);
		expect(await pendingApprovers(workflowId)).toEqual([laterAdmin.employeeId]);
	});

	it("re-routes a request whose last assignee left to a current decider, never the replacement", async () => {
		// The owner asks; the only other decider at the time is the leaving admin.
		const leaving = await seed("admin");
		const { requestId, workflowId } = await request(owner);
		expect(await pendingApprovers(workflowId)).toEqual([leaving.employeeId]);
		const laterAdmin = await seed("admin");

		const departureId = await offboard(leaving);
		await deliverAll(departureId);

		expect(await pendingApprovers(workflowId)).toEqual([laterAdmin.employeeId]);
		expect(await tasks(departureId)).toEqual([
			expect.objectContaining({ kind: "approval_release", status: "completed" }),
		]);
		const notified = await fixture.pool.query<{ user_id: string }>(
			`select user_id from notification
			 where organization_id = $1 and entity_id = $2 and type = 'approval_request_submitted'
			 order by user_id`,
			[organizationId, requestId],
		);
		expect(notified.rows.map((row) => row.user_id)).toEqual(
			[leaving.userId, laterAdmin.userId].toSorted(),
		);
	});

	it("surfaces the request when the last two deciders leave one after the other", async () => {
		// The owner asks; both admins are assigned. The first leaver's assignment stays
		// pending, which must not count as someone still able to decide.
		const first = await seed("admin");
		const second = await seed("admin");
		const { workflowId } = await request(owner);
		expect(await pendingApprovers(workflowId)).toEqual(
			[first.employeeId, second.employeeId].toSorted(),
		);

		const firstDeparture = await offboard(first);
		await deliverAll(firstDeparture);
		expect(await tasks(firstDeparture)).toEqual([
			expect.objectContaining({ kind: "approval_release", status: "completed" }),
		]);
		expect(await reviews(firstDeparture)).toEqual([]);

		const secondDeparture = await offboard(second);
		await deliverAll(secondDeparture);
		expect(await tasks(secondDeparture)).toEqual([
			expect.objectContaining({ kind: "approval_release", status: "failed" }),
		]);
		expect(await reviews(secondDeparture)).toEqual([
			expect.objectContaining({
				status: "open",
				metadata: expect.objectContaining({ reason: "no_reviewer", workflowId }),
			}),
		]);
	});

	it("surfaces a request no one is left to decide as an offboarding review until a retry re-routes it", async () => {
		const leaving = await seed("admin");
		const { workflowId } = await request(owner);

		const departureId = await offboard(leaving);
		await deliverAll(departureId);

		const [release] = await tasks(departureId);
		expect(release).toMatchObject({ kind: "approval_release", status: "failed" });
		expect(await reviews(departureId)).toEqual([
			expect.objectContaining({
				status: "open",
				metadata: expect.objectContaining({ reason: "no_reviewer", workflowId }),
			}),
		]);
		expect(await pendingApprovers(workflowId)).toEqual([leaving.employeeId]);

		// Someone may decide now; the admin retries the failed task.
		const laterAdmin = await seed("admin");
		await fixture.pool.query(
			"update employee_departure_task set status = 'pending' where organization_id = $1 and id = $2",
			[organizationId, release?.id],
		);
		await deliverAll(departureId);

		expect(await pendingApprovers(workflowId)).toEqual([laterAdmin.employeeId]);
		expect(await reviews(departureId)).toEqual([expect.objectContaining({ status: "resolved" })]);
	});
});
