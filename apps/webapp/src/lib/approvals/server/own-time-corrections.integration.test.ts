/**
 * The employee's own time corrections on PostgreSQL (#2237, spec #2233, Approvals ADR 0006): the
 * feed My Requests lists and the targeted read of pending corrections on given work periods, one
 * eligibility rule across the five lifecycle modes. Work and corrections are recorded through the
 * real actions; only the request/session, billing, notification fan-out, the delivery fast path,
 * the Next cache and the change policy verdict are replaced.
 *
 * Run: pnpm --filter webapp test:integration src/lib/approvals/server/own-time-corrections.integration.test.ts
 */

import { randomUUID } from "node:crypto";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () =>
				harness.userId
					? {
							user: {
								id: harness.userId,
								role: "user",
								name: harness.userId,
								email: `${harness.userId}@example.test`,
							},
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

vi.mock("@/lib/auth-helpers", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/auth-helpers")>()),
	isOrgAdminCasl: async () => false,
	canApproveFor: async () => false,
	// React `cache` would pin the first actor for the whole test process.
	getAuthContext: async () => {
		if (!harness.userId || !harness.organizationId) return null;
		const { db } = await import("@/db");
		const { employee } = await import("@/db/schema");
		const { and, eq } = await import("drizzle-orm");
		const [row] = await db
			.select()
			.from(employee)
			.where(
				and(
					eq(employee.userId, harness.userId),
					eq(employee.organizationId, harness.organizationId),
				),
			)
			.limit(1);
		return {
			user: { id: harness.userId, name: harness.userId, email: `${harness.userId}@example.test` },
			session: { activeOrganizationId: harness.organizationId },
			employee: row
				? { id: row.id, organizationId: row.organizationId, role: row.role, teamId: row.teamId }
				: null,
		};
	},
}));

vi.mock("@/lib/billing/guard", async () =>
	(await import("@/test/integration-harness")).billingGuard(),
);
vi.mock("@/lib/notifications/triggers", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	return Object.fromEntries(
		Object.entries(original).map(([name, value]) => [
			name,
			typeof value === "function" ? async () => undefined : value,
		]),
	);
});
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);
vi.mock("@/lib/time-tracking/change-policy/verdict", async (original) =>
	(
		await import("@/lib/time-tracking/change-policy/testing/verdict.test.fixture")
	).stubChangePolicyVerdict(original, () => ({ type: "approval_required" })),
);
vi.mock("@/app/[locale]/(app)/time-tracking/actions/shared", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/app/[locale]/(app)/time-tracking/actions/shared")>();
	return {
		...original,
		logger: {
			...original.logger,
			error: () => {},
			warn: () => {},
			info: () => {},
			debug: () => {},
		},
	};
});

const { clockIn, clockOut } = await import("@/app/[locale]/(app)/time-tracking/actions/clocking");
const { requestTimeCorrection } =
	await import("@/app/[locale]/(app)/time-tracking/actions/corrections");
const { cancelPendingTimeCorrection } = await import("./time-correction-cancellation");
const { decideTimeApproval } = await import("./time-approval-decision");
const { LEGACY_REJECTION_FALLBACK_REASON } =
	await import("@/lib/approvals/workflow/legacy-observation-planner");
const { findOwnPendingTimeCorrections, listOwnTimeCorrections } =
	await import("./own-time-corrections");

const LIFECYCLE_MODES = ["legacy", "shadow", "ready", "canonical", "complete"] as const;
type LifecycleMode = (typeof LIFECYCLE_MODES)[number];

const ids = {
	organization: "t2237-own-corrections-org",
	otherOrganization: "t2237-own-corrections-other",
	requesterUser: "t2237-requester-user",
	colleagueUser: "t2237-colleague-user",
	managerUser: "t2237-manager-user",
	requester: "e2237000-0000-4000-8000-000000000001",
	colleague: "e2237000-0000-4000-8000-000000000002",
	manager: "e2237000-0000-4000-8000-000000000003",
	requesterElsewhere: "e2237000-0000-4000-8000-000000000004",
} as const;
const USERS = [ids.requesterUser, ids.colleagueUser, ids.managerUser];
const NOW = parseInstant("2026-08-01T12:00:00Z");

function only<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (rows.length !== 1 || row === undefined) {
		throw new Error(`Expected exactly one row, received ${rows.length}`);
	}
	return row;
}

describe("the employee's own time corrections (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();

	function actAs(userId: string | null) {
		harness.userId = userId;
		harness.organizationId = userId ? ids.organization : null;
	}

	async function cleanup() {
		await admin.query("delete from organization where id = any($1::text[])", [
			[ids.organization, ids.otherOrganization],
		]);
		await admin.query('delete from "user" where id = any($1::text[])', [USERS]);
	}

	async function seed(mode: LifecycleMode) {
		await cleanup();
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into organization (id, name, slug, timezone, created_at)
			 values ($1, 'T2237 own corrections', $1, 'UTC', $3), ($2, 'T2237 other', $2, 'UTC', $3)`,
			[ids.organization, ids.otherOrganization, timestamp],
		);
		await admin.query(
			`insert into approval_workflow_rollout
			 (organization_id, workflow_type, lifecycle_mode, side_effect_mode, created_at, updated_at)
			 values ($1, 'time_correction', $2, $3, $4, $4)`,
			[
				ids.organization,
				mode,
				mode === "canonical" || mode === "complete" ? "canonical" : "legacy",
				timestamp,
			],
		);
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 select user_id, user_id, user_id || '@example.test', $2, $2 from unnest($1::text[]) as user_id`,
			[USERS, timestamp],
		);
		await admin.query(
			`insert into user_settings (user_id, locale, timezone, time_format, updated_at)
			 select user_id, 'en', 'UTC', '24h', $2 from unnest($1::text[]) as user_id`,
			[USERS, timestamp],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 select 't2237-member-' || user_id, $1, user_id, 'member', 'approved', $2
			 from unnest($3::text[]) as user_id`,
			[ids.organization, timestamp, USERS],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at) values
			 ($1, $2, $7, 'employee', $9), ($3, $4, $7, 'employee', $9), ($5, $6, $7, 'manager', $9),
			 ($10, $2, $8, 'employee', $9)`,
			[
				ids.requester,
				ids.requesterUser,
				ids.colleague,
				ids.colleagueUser,
				ids.manager,
				ids.managerUser,
				ids.organization,
				ids.otherOrganization,
				timestamp,
				ids.requesterElsewhere,
			],
		);
		await admin.query(
			`insert into employee_managers
			 (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 select gen_random_uuid(), employee_id, $2, true, $3, $4, $4
			 from unnest($1::uuid[]) as employee_id`,
			[[ids.requester, ids.colleague], ids.manager, ids.managerUser, timestamp],
		);
		await admin.query(
			`insert into time_entry_append_control (organization_id, mode) values ($1, 'active')`,
			[ids.organization],
		);
	}

	async function setMode(mode: LifecycleMode) {
		await admin.query(
			`update approval_workflow_rollout set lifecycle_mode = $2, side_effect_mode = $3
			 where organization_id = $1 and workflow_type = 'time_correction'`,
			[
				ids.organization,
				mode,
				mode === "canonical" || mode === "complete" ? "canonical" : "legacy",
			],
		);
	}

	const people = {
		requester: { employeeId: ids.requester, userId: ids.requesterUser },
		colleague: { employeeId: ids.colleague, userId: ids.colleagueUser },
	} as const;
	type Person = (typeof people)[keyof typeof people];

	/** Real clock-in and clock-out on `day`, 08:00–16:00 UTC; returns the work period. */
	async function recordWork(person: Person, day: string): Promise<string> {
		const start: Instant = parseInstant(`${day}T08:00:00Z`);
		actAs(person.userId);
		await expect(
			clockIn("office", { instant: start, browserTimezone: "UTC" }),
		).resolves.toMatchObject({ success: true });
		await expect(
			clockOut(undefined, undefined, {
				submissionId: randomUUID(),
				instant: parseInstant(`${day}T16:00:00Z`),
				browserTimezone: "UTC",
			}),
		).resolves.toMatchObject({ success: true });
		actAs(null);
		const { rows } = await admin.query<{ id: string }>(
			`select id from work_period
			 where employee_id = $1 and start_time = $2 and deleted_at is null`,
			[person.employeeId, new Date(start.epochMilliseconds)],
		);
		return only(rows).id;
	}

	async function requestEdit(person: Person, workPeriodId: string, day: string) {
		actAs(person.userId);
		await expect(
			requestTimeCorrection({
				workPeriodId,
				submissionId: randomUUID(),
				newClockInDate: day,
				newClockInTime: "07:30",
				newClockOutDate: day,
				newClockOutTime: "15:30",
				reason: "Started earlier",
				workLocationType: "office",
				workCategoryId: null,
			}),
		).resolves.toMatchObject({ success: true });
		actAs(null);
	}

	/** Recorded work on `day` with a pending correction the person requested; returns the work period. */
	async function correctedWork(person: Person = people.requester, day = "2026-07-22") {
		const workPeriodId = await recordWork(person, day);
		await requestEdit(person, workPeriodId, day);
		return workPeriodId;
	}

	function cancel(workPeriodId: string) {
		return cancelPendingTimeCorrection({
			organizationId: ids.organization,
			requesterEmployeeId: ids.requester,
			requesterUserId: ids.requesterUser,
			workPeriodId,
		});
	}

	function feed(employeeId: string = ids.requester, organizationId: string = ids.organization) {
		return listOwnTimeCorrections({ organizationId, employeeId, now: NOW });
	}

	function pending(
		workPeriodIds: readonly string[],
		employeeId: string = ids.requester,
		organizationId: string = ids.organization,
	) {
		return findOwnPendingTimeCorrections(db, { organizationId, employeeId, workPeriodIds });
	}

	beforeEach(() => {
		actAs(null);
	});

	afterAll(async () => {
		await cleanup();
	});

	describe.each(LIFECYCLE_MODES)("in %s mode", (mode) => {
		it("lists a pending correction by its work period, and its cancellation", async () => {
			await seed(mode);
			const workPeriodId = await correctedWork();

			const [listed] = await feed();
			expect(await feed()).toEqual([
				{
					sourceType: "time_correction",
					id: expect.any(String),
					status: "pending",
					submittedAt: expect.stringMatching(/Z$/),
					resolvedAt: null,
					decisionReason: null,
					actions: ["cancel", "view"],
					href: "/time-tracking",
					facts: { workPeriodId },
				},
			]);
			// The targeted read gives the same item the feed lists.
			expect(await pending([workPeriodId])).toEqual([listed]);

			await expect(cancel(workPeriodId)).resolves.toEqual({ replayed: false });

			expect(await feed()).toEqual([
				expect.objectContaining({
					status: "cancelled",
					resolvedAt: expect.stringMatching(/Z$/),
					// The cancellation wrote its own reason; it is no person's words.
					decisionReason: null,
					actions: ["view"],
					facts: { workPeriodId },
				}),
			]);
			expect(await pending([workPeriodId])).toEqual([]);
		});
	});

	it.each(["legacy", "complete"] as const)(
		"lists two requests on one work period as two (%s mode)",
		async (mode) => {
			await seed(mode);
			const workPeriodId = await correctedWork();
			await cancel(workPeriodId);
			await requestEdit(people.requester, workPeriodId, "2026-07-22");

			const items = await feed();

			expect(items.map((item) => [item.status, item.facts.workPeriodId]).sort()).toEqual([
				["cancelled", workPeriodId],
				["pending", workPeriodId],
			]);
			expect(new Set(items.map((item) => item.id)).size).toBe(2);
			expect(await pending([workPeriodId])).toEqual([
				items.find((item) => item.status === "pending"),
			]);
		},
	);

	it("lists a compatibility request and the workflow it links to once, as the request", async () => {
		await seed("canonical");
		const workPeriodId = await correctedWork();
		const { rows } = await admin.query<{ request_id: string; workflow_id: string }>(
			`select r.id as request_id, w.id as workflow_id
			 from approval_request r
			 join approval_workflow w on w.id::text = r.metadata -> 'workflow' ->> 'id'
			 where r.organization_id = $1 and r.entity_id = $2 and w.status = 'pending'`,
			[ids.organization, workPeriodId],
		);
		const link = only(rows);
		// Every canonical workflow is listed from here on, the linked one too.
		await setMode("complete");

		expect((await feed()).map((item) => item.id)).toEqual([link.request_id]);
		expect((await pending([workPeriodId])).map((item) => item.id)).toEqual([link.request_id]);
	});

	describe("leaves out a correction whose snapshot cannot be read", () => {
		it("a canonical workflow's display snapshot", async () => {
			await seed("complete");
			const workPeriodId = await correctedWork();
			await admin.query(
				`update approval_workflow
				 set display_snapshot = jsonb_set(display_snapshot, '{displayPayload,privateField}', '"x"')
				 where organization_id = $1 and source_id = $2`,
				[ids.organization, workPeriodId],
			);

			expect(await feed()).toEqual([]);
			expect(await pending([workPeriodId])).toEqual([]);
		});

		it("a legacy request's metadata", async () => {
			await seed("legacy");
			const workPeriodId = await correctedWork();
			await admin.query(
				`update approval_request set metadata = '{"timeCorrection":{"action":"unknown"}}'::jsonb
				 where organization_id = $1 and entity_id = $2`,
				[ids.organization, workPeriodId],
			);

			expect(await feed()).toEqual([]);
			expect(await pending([workPeriodId])).toEqual([]);
		});
	});

	it("shows an approver's reason, but none the legacy mirror wrote itself", async () => {
		await seed("complete");
		const workPeriodId = await correctedWork();
		const { rows } = await admin.query<{ id: string }>(
			`select a.id from approval_stage_assignment a
			 join approval_workflow w on w.id = a.workflow_id
			 where w.organization_id = $1 and w.source_id = $2 and a.status = 'pending'`,
			[ids.organization, workPeriodId],
		);
		await decideTimeApproval({
			organizationId: ids.organization,
			approvalId: only(rows).id,
			actor: { employeeId: ids.manager, userId: ids.managerUser },
			right: { as: "approver" },
			decision: { kind: "reject", reason: "Not this week" },
		});

		expect(await feed()).toEqual([
			expect.objectContaining({
				status: "rejected",
				decisionReason: "Not this week",
				actions: ["fix", "view"],
				facts: { workPeriodId },
			}),
		]);

		await admin.query(
			"update approval_workflow set decision_reason = $3 where organization_id = $1 and source_id = $2",
			[ids.organization, workPeriodId, LEGACY_REJECTION_FALLBACK_REASON],
		);
		expect(await feed()).toEqual([
			expect.objectContaining({ status: "rejected", decisionReason: null }),
		]);
	});

	it("shows an approver's reason that reads like the requester's cancellation marker", async () => {
		await seed("complete");
		const workPeriodId = await correctedWork();
		const { rows } = await admin.query<{ id: string }>(
			`select a.id from approval_stage_assignment a
			 join approval_workflow w on w.id = a.workflow_id
			 where w.organization_id = $1 and w.source_id = $2 and a.status = 'pending'`,
			[ids.organization, workPeriodId],
		);
		await decideTimeApproval({
			organizationId: ids.organization,
			approvalId: only(rows).id,
			actor: { employeeId: ids.manager, userId: ids.managerUser },
			right: { as: "approver" },
			decision: { kind: "reject", reason: "requester_cancelled" },
		});

		expect(await feed()).toEqual([
			expect.objectContaining({
				status: "rejected",
				decisionReason: "requester_cancelled",
				facts: { workPeriodId },
			}),
		]);
	});

	it("finds a pending correction the feed no longer reaches, as the feed lists it", async () => {
		await seed("legacy");
		const workPeriodId = await correctedWork();
		const [asListed] = await feed();
		// 100 newer decided copies of the request push it past the feed's limit.
		await admin.query(
			`insert into approval_request
			 (organization_id, entity_type, entity_id, requested_by, approver_id, status, reason,
			  metadata, approved_at, created_at, updated_at)
			 select organization_id, entity_type, entity_id, requested_by, approver_id, 'approved', reason,
			   metadata, created_at + make_interval(mins => n + 1), created_at + make_interval(mins => n),
			   now()
			 from approval_request cross join generate_series(1, 100) as n
			 where organization_id = $1 and entity_id = $2`,
			[ids.organization, workPeriodId],
		);

		const listed = await feed();
		expect(listed).toHaveLength(100);
		expect(listed.every((item) => item.status === "approved")).toBe(true);
		expect(listed.map((item) => item.id)).not.toContain(asListed?.id);
		expect(await pending([workPeriodId])).toEqual([asListed]);
	});

	it.each(["legacy", "complete"] as const)(
		"never lists another employee's corrections, or the employee's in another organization (%s mode)",
		async (mode) => {
			await seed(mode);
			const own = await correctedWork();
			const colleagues = await correctedWork(people.colleague, "2026-07-23");

			expect((await feed()).map((item) => item.facts.workPeriodId)).toEqual([own]);
			expect(await pending([own, colleagues])).toEqual([
				expect.objectContaining({ facts: { workPeriodId: own } }),
			]);
			expect((await feed(ids.colleague)).map((item) => item.facts.workPeriodId)).toEqual([
				colleagues,
			]);
			// The requester's corrections, read in another organization or as their employee there.
			expect(await feed(ids.requester, ids.otherOrganization)).toEqual([]);
			expect(await feed(ids.requesterElsewhere, ids.otherOrganization)).toEqual([]);
			expect(await pending([own], ids.requester, ids.otherOrganization)).toEqual([]);
			expect(await pending([own], ids.requesterElsewhere, ids.otherOrganization)).toEqual([]);
		},
	);

	it("never lists a request someone else raised on the employee's work", async () => {
		await seed("legacy");
		const workPeriodId = await correctedWork();
		await admin.query(
			"update approval_request set requested_by = $3 where organization_id = $1 and entity_id = $2",
			[ids.organization, workPeriodId, ids.colleague],
		);

		expect(await feed()).toEqual([]);
		expect(await pending([workPeriodId])).toEqual([]);
	});
	it("finds pending corrections on the caller's transaction", async () => {
		await seed("legacy");
		const workPeriodId = await correctedWork();

		let inTransaction: unknown;
		await db
			.transaction(async (tx) => {
				await tx.execute(
					sql`update approval_request set status = 'approved', approved_at = now()
					    where organization_id = ${ids.organization} and entity_id = ${workPeriodId}`,
				);
				inTransaction = await findOwnPendingTimeCorrections(tx, {
					organizationId: ids.organization,
					employeeId: ids.requester,
					workPeriodIds: [workPeriodId],
				});
				tx.rollback();
			})
			.catch((error: unknown) => {
				if (!(error instanceof TransactionRollbackError)) throw error;
			});

		// The transaction saw its own uncommitted decision; the rollback undid it.
		expect(inTransaction).toEqual([]);
		expect(await pending([workPeriodId])).toHaveLength(1);
	});

	it("finds nothing among no work periods", async () => {
		await seed("legacy");
		await correctedWork();

		expect(await pending([])).toEqual([]);
	});
});
