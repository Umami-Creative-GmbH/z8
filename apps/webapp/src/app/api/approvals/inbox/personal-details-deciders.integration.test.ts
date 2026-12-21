/**
 * The approval inbox routes for personal details change requests (#2072): whoever the personal
 * details rule makes a decider now opens the inbox and decides there, though they may hold no
 * approval role and no assignment of the request; that opens nothing else of the inbox.
 *
 * Local contract: bun run --filter webapp test:integration src/app/api/approvals/inbox
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { releaseLeavingPersonalDetailsDecider } from "@/lib/organization/personal-details/change-requests";
import {
	listOwnPersonalDetailsRequests,
	requestPersonalDetailsChange,
} from "@/lib/organization/personal-details/personal-details";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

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
			getSession: async () =>
				harness.userId
					? {
							user: { id: harness.userId, role: "user" },
							session: {
								id: `session-${harness.userId}`,
								userId: harness.userId,
								activeOrganizationId: harness.organizationId,
							},
						}
					: null,
		},
	},
}));
vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);
vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

const { GET: listRoute } = await import("@/app/api/approvals/inbox/route");
const { GET: countsRoute } = await import("@/app/api/approvals/inbox/counts/route");
const { GET: detailRoute } = await import("@/app/api/approvals/inbox/[id]/route");
const { POST: approveRoute } = await import("@/app/api/approvals/inbox/[id]/approve/route");
const { POST: rejectRoute } = await import("@/app/api/approvals/inbox/[id]/reject/route");
const { POST: bulkRejectRoute } = await import("@/app/api/approvals/inbox/bulk-reject/route");
const { resolveApprovalInboxAccess } = await import("@/lib/approvals/inbox/inbox-access");
await import("@/lib/approvals/init");

const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };
// 28 November 2026, 11:00 in Berlin; requests are valid from a day no decision reaches.
const clock = { nowInstant: () => parseInstant("2026-11-28T10:00:00Z") };
const VALID_FROM = "2030-01-01";

describe("personal details deciders in the approval inbox routes", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		await fixture.pool.query("update organization set timezone = 'Europe/Berlin' where id = $1", [
			organizationId,
		]);
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	function signIn(person: { userId: string } | null) {
		harness.userId = person?.userId ?? null;
		harness.organizationId = organizationId;
	}

	async function as<T>(person: { userId: string }, call: () => Promise<T>): Promise<T> {
		signIn(person);
		try {
			return await call();
		} finally {
			signIn(null);
		}
	}

	async function setEmployeeRole(person: SeededEmployee, role: "employee" | "manager") {
		await fixture.pool.query("update employee set role = $1 where id = $2", [
			role,
			person.employeeId,
		]);
	}

	/** A payroll access holder whose grant covers the given employees (after any submission). */
	async function payrollHolder(covered: SeededEmployee[], role: "employee" | "manager") {
		const holder = await fixture.seedEmployee({ organizationId });
		await setEmployeeRole(holder, role);
		const grantId = randomUUID();
		await fixture.pool.query(
			`insert into payroll_access_grant (id, organization_id, payroll_employee_id, scope, created_by, updated_at)
			 values ($1, $2, $3, 'specific', $4, now())`,
			[grantId, organizationId, holder.employeeId, admin.userId],
		);
		for (const employee of covered) {
			await fixture.pool.query(
				"insert into payroll_access_employee (organization_id, grant_id, employee_id, created_by) values ($1, $2, $3, $4)",
				[organizationId, grantId, employee.employeeId, admin.userId],
			);
		}
		return holder;
	}

	async function submit(requester: SeededEmployee = worker) {
		const { requestId } = await requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "bank_account",
				validFrom: VALID_FROM,
				value: ERIKA,
			},
			{ clock },
		);
		return requestId;
	}

	/** The request's one pending assignment, as the inbox lists it to its assignee. */
	async function assignmentOf(requestId: string): Promise<string> {
		const { rows } = await fixture.pool.query<{ id: string }>(
			`select assignment.id from approval_stage_assignment assignment
			 join approval_workflow workflow on workflow.id = assignment.workflow_id
			 where workflow.source_id = $1 and assignment.status = 'pending'
			 order by assignment.id limit 1`,
			[requestId],
		);
		const id = rows[0]?.id;
		if (!id) throw new Error("Missing pending assignment");
		return id;
	}

	async function statusOf(requester: SeededEmployee, requestId: string) {
		const own = await listOwnPersonalDetailsRequests(
			{ organizationId, actorUserId: requester.userId },
			{ clock },
		);
		return own.find((candidate) => candidate.id === requestId)?.status;
	}

	function approve(id: string) {
		return approveRoute(
			new Request(`http://localhost/api/approvals/inbox/${id}/approve`, {
				method: "POST",
			}) as unknown as NextRequest,
			{ params: Promise.resolve({ id }) },
		);
	}

	function reject(id: string, reason = "Not your account") {
		return rejectRoute(
			new Request(`http://localhost/api/approvals/inbox/${id}/reject`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ reason }),
			}) as unknown as NextRequest,
			{ params: Promise.resolve({ id }) },
		);
	}

	function list() {
		return listRoute(new Request("http://localhost/api/approvals/inbox") as unknown as NextRequest);
	}

	function detail(id: string) {
		return detailRoute(
			new Request(`http://localhost/api/approvals/inbox/${id}`) as unknown as NextRequest,
			{ params: Promise.resolve({ id }) },
		);
	}

	describe("deciding a request through the single-item routes", () => {
		it("lets a manager-role payroll holder without an assignment approve it", async () => {
			const requestId = await submit();
			const holder = await payrollHolder([worker], "manager");
			const assignmentId = await assignmentOf(requestId);

			const response = await as(holder, () => approve(assignmentId));

			expect(response.status).toBe(200);
			expect(await statusOf(worker, requestId)).toBe("approved");
		});

		it("lets a manager-role payroll holder without an assignment reject it", async () => {
			const requestId = await submit();
			const holder = await payrollHolder([worker], "manager");

			const response = await as(holder, async () => reject(await assignmentOf(requestId)));

			expect(response.status).toBe(200);
			expect(await statusOf(worker, requestId)).toBe("rejected");
		});

		it("lets an employee-role payroll holder without an assignment approve and reject", async () => {
			const first = await submit();
			const holder = await payrollHolder([worker], "employee");

			expect((await as(holder, async () => approve(await assignmentOf(first)))).status).toBe(200);
			expect(await statusOf(worker, first)).toBe("approved");

			const second = await submit();
			expect((await as(holder, async () => reject(await assignmentOf(second)))).status).toBe(200);
			expect(await statusOf(worker, second)).toBe("rejected");
		});

		it("lets an org admin whose employee role is employee decide", async () => {
			const requestId = await submit();
			const orgAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			await setEmployeeRole(orgAdmin, "employee");

			const response = await as(orgAdmin, async () => approve(await assignmentOf(requestId)));

			expect(response.status).toBe(200);
			expect(await statusOf(worker, requestId)).toBe("approved");
		});

		it("still refuses the requester and anyone the rule does not cover, deciding nothing", async () => {
			const requestId = await submit();
			const assignmentId = await assignmentOf(requestId);
			const uncoveredHolder = await payrollHolder([admin], "employee");
			const uncoveredManager = await payrollHolder([admin], "manager");
			const colleague = await fixture.seedEmployee({ organizationId });

			// Deciding for no one opens no inbox.
			for (const person of [worker, colleague]) {
				expect((await as(person, () => approve(assignmentId))).status).toBe(403);
				expect((await as(person, () => reject(assignmentId))).status).toBe(403);
			}
			// Deciding for someone else opens the inbox, not this request.
			for (const person of [uncoveredHolder, uncoveredManager]) {
				expect((await as(person, () => approve(assignmentId))).status).toBe(404);
				expect((await as(person, () => reject(assignmentId))).status).toBe(404);
			}
			expect(await statusOf(worker, requestId)).toBe("open");
		});

		it("never lets the requester decide their own, though they decide for others", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const requestId = await submit(admin);
			const assignmentId = await assignmentOf(requestId);

			expect((await as(admin, () => approve(assignmentId))).status).not.toBe(200);
			expect(await statusOf(admin, requestId)).toBe("open");
			expect((await as(otherAdmin, () => approve(assignmentId))).status).toBe(200);
		});
	});

	it("keeps a leaver's request for an employee-role holder still assigned, who then decides it", async () => {
		const holder = await payrollHolder([worker], "employee");
		const requestId = await submit();
		const { rows } = await fixture.pool.query<{
			id: string;
			workflow_id: string;
			stage_id: string;
			approver_employee_id: string;
		}>(
			`select assignment.id, assignment.workflow_id, assignment.stage_id, assignment.approver_employee_id
			 from approval_stage_assignment assignment
			 join approval_workflow workflow on workflow.id = assignment.workflow_id
			 where workflow.source_id = $1 and assignment.status = 'pending'`,
			[requestId],
		);
		expect(rows.map((row) => row.approver_employee_id).toSorted()).toEqual(
			[admin.employeeId, holder.employeeId].toSorted(),
		);
		const leaving = rows.find((row) => row.approver_employee_id === admin.employeeId);
		const kept = rows.find((row) => row.approver_employee_id === holder.employeeId);
		if (!leaving || !kept) throw new Error("Missing assignments");
		// The org admin leaves the deciders; the holder is the only one left, already assigned.
		await fixture.pool.query(
			"update member set role = 'member' where organization_id = $1 and user_id = $2",
			[organizationId, admin.userId],
		);

		await expect(
			releaseLeavingPersonalDetailsDecider(
				{
					organizationId,
					workflowId: leaving.workflow_id,
					stageId: leaving.stage_id,
					assignmentId: leaving.id,
				},
				{ clock },
			),
		).resolves.toBe("kept_by_others");

		// Kept for someone who can act on it: the holder opens the inbox and decides there.
		const listed = (await (await as(holder, list)).json()) as { items: { id: string }[] };
		expect(listed.items.map((item) => item.id)).toEqual([kept.id]);
		expect((await as(holder, () => approve(kept.id))).status).toBe(200);
		expect(await statusOf(worker, requestId)).toBe("approved");
	});

	describe("another kind's approval", () => {
		async function legacyAbsenceApproval(approver: SeededEmployee) {
			const id = randomUUID();
			await fixture.pool.query(
				`insert into approval_request (id, organization_id, entity_type, entity_id, requested_by, approver_id, status, created_at, updated_at)
				 values ($1, $2, 'absence_entry', $3, $4, $5, 'pending', now(), now())`,
				[id, organizationId, randomUUID(), worker.employeeId, approver.employeeId],
			);
			return id;
		}

		it("stays closed to an employee-role decider, even one it names as approver", async () => {
			const holder = await payrollHolder([worker], "employee");
			const approvalId = await legacyAbsenceApproval(holder);

			expect((await as(holder, () => approve(approvalId))).status).toBe(404);
			expect((await as(holder, () => reject(approvalId))).status).toBe(404);
			expect((await as(holder, () => detail(approvalId))).status).toBe(404);
			const { rows } = await fixture.pool.query<{ status: string }>(
				"select status from approval_request where id = $1",
				[approvalId],
			);
			expect(rows[0]?.status).toBe("pending");
		});

		it("still refuses a manager-role decider who is not its approver", async () => {
			const holder = await payrollHolder([worker], "manager");
			const approvalId = await legacyAbsenceApproval(admin);

			expect((await as(holder, () => approve(approvalId))).status).toBe(404);
			expect((await as(holder, () => reject(approvalId))).status).toBe(404);
		});
	});

	describe("opening the inbox", () => {
		it("lists, counts and opens only personal details requests for an employee-role decider", async () => {
			const requestId = await submit();
			const holder = await payrollHolder([worker], "employee");

			const listed = await as(holder, list);
			expect(listed.status).toBe(200);
			const body = (await listed.json()) as {
				items: { id: string; type: string; entityId: string }[];
				counts: Record<string, number>;
				supportedTypes: string[];
				covering?: unknown;
			};
			expect(body.items.map((item) => [item.type, item.entityId])).toEqual([
				["personal_details_change_request", requestId],
			]);
			expect(body.supportedTypes).toEqual(["personal_details_change_request"]);
			// No other kind is counted; compliance exceptions stay zero without managing Compliance.
			expect(body.counts).toEqual({ personal_details_change_request: 1, compliance_exception: 0 });
			expect(body.covering).toBeUndefined();

			const counts = await as(holder, countsRoute);
			expect(counts.status).toBe(200);
			expect(await counts.json()).toMatchObject({ personal_details_change_request: 1 });

			const [item] = body.items;
			if (!item) throw new Error("Missing inbox item");
			const opened = await as(holder, () => detail(item.id));
			expect(opened.status).toBe(200);
			expect(JSON.stringify(await opened.json())).toContain("•••• 3000");
		});

		it("rejects in bulk for an employee-role decider, refusing another kind's approval", async () => {
			const requestId = await submit();
			const holder = await payrollHolder([worker], "employee");
			const assignmentId = await assignmentOf(requestId);
			const absence = randomUUID();
			await fixture.pool.query(
				`insert into approval_request (id, organization_id, entity_type, entity_id, requested_by, approver_id, status, created_at, updated_at)
				 values ($1, $2, 'absence_entry', $3, $4, $5, 'pending', now(), now())`,
				[absence, organizationId, randomUUID(), worker.employeeId, holder.employeeId],
			);

			const response = await as(holder, () =>
				bulkRejectRoute(
					new Request("http://localhost/api/approvals/inbox/bulk-reject", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ approvalIds: [assignmentId, absence], reason: "Wrong" }),
					}) as unknown as NextRequest,
				),
			);

			expect(response.status).toBe(200);
			const result = (await response.json()) as {
				succeeded: { id: string }[];
				failed: { id: string }[];
			};
			expect(result.succeeded.map((entry) => entry.id)).toEqual([assignmentId]);
			expect(result.failed.map((entry) => entry.id)).toEqual([absence]);
			expect(await statusOf(worker, requestId)).toBe("rejected");
		});

		it("opens for the decider rule's people only, with only that kind", async () => {
			const holder = await payrollHolder([worker], "employee");
			const uncovered = await payrollHolder([], "employee");
			const orgAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			await setEmployeeRole(orgAdmin, "employee");
			const colleague = await fixture.seedEmployee({ organizationId });

			const accessOf = (person: SeededEmployee) =>
				as(person, async () => {
					const { getAbility } = await import("@/lib/auth-helpers");
					const ability = await getAbility();
					if (!ability) throw new Error("Missing ability");
					return resolveApprovalInboxAccess({
						ability,
						employee: {
							id: person.employeeId,
							userId: person.userId,
							organizationId,
							role: "employee",
						},
					});
				});

			expect(await accessOf(holder)).toEqual({
				approver: false,
				complianceExceptions: false,
				personalDetails: true,
			});
			// An org admin manages Compliance too, whatever their employee role.
			expect(await accessOf(orgAdmin)).toEqual({
				approver: false,
				complianceExceptions: true,
				personalDetails: true,
			});
			for (const outsider of [uncovered, colleague]) {
				expect(await accessOf(outsider)).toBeNull();
				expect((await as(outsider, list)).status).toBe(403);
			}
		});
	});
});
