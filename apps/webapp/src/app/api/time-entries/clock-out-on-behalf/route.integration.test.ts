/**
 * #276 / T12 runtime evidence: manager on-behalf clock-out through the
 * completed-work operation.
 *
 * Local contract: bun run --filter webapp test:approval-workflow-repository:integration
 * The runner creates, migrates, verifies, and removes a label-owned PostgreSQL 16 database.
 *
 * The real `POST /api/time-entries/clock-out-on-behalf` handler runs against that
 * database through the real target authorization, coordinator, completed-work
 * operation, append collaborator and post-commit follow-ups. The target's running
 * work is started by the real web `clockIn` action. Only the session, external
 * billing provisioning, the authoritative server clock, the compliance follow-up
 * (to inject a post-commit failure) and the Next cache are replaced. Adoption is
 * enabled per test organization by inserting its append control row directly:
 * production has no activation setter.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dateFromInstant, type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { withCanonicalRecords } from "@/lib/time-tracking/work-records/__tests__/historical-work";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
	now: null as Instant | null,
	failCompliance: false,
}));

vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);

vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () =>
				harness.userId
					? {
							user: { id: harness.userId, role: "user" },
							session: {
								id: `t276-session-${harness.userId}`,
								userId: harness.userId,
								activeOrganizationId: harness.organizationId,
							},
						}
					: null,
		},
	},
}));

vi.mock("@/lib/billing/guard", async (importOriginal) =>
	(await import("@/test/integration-harness")).billingGuard(importOriginal),
);

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () => harness.now ?? original.systemClock.nowInstant(),
		}),
	};
});

vi.mock("@/lib/time-tracking/clock-out-effects", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/time-tracking/clock-out-effects")>();
	return {
		...original,
		checkComplianceAfterClockOut: async (
			...args: Parameters<typeof original.checkComplianceAfterClockOut>
		) => {
			if (harness.failCompliance) throw new Error("t276 injected post-commit failure");
			return original.checkComplianceAfterClockOut(...args);
		},
	};
});

const route = await import("./route");
const { clockIn, clockOutAs } = await import("@/app/[locale]/(app)/time-tracking/actions/clocking");
const { db } = await import("@/db");
const { clearOrganizationTimeData } = await import("@/lib/demo/demo-data.service");

const ids = {
	organization: "t276-on-behalf-org",
	otherOrganization: "t276-on-behalf-other-org",
	managerUser: "t276-manager-user",
	targetUser: "t276-target-user",
	outsiderUser: "t276-outsider-user",
	peerUser: "t276-peer-user",
	ownerUser: "t276-owner-user",
	foreignUser: "t276-foreign-user",
	manager: "f2760000-0000-4000-8000-000000000001",
	target: "f2760000-0000-4000-8000-000000000002",
	outsider: "f2760000-0000-4000-8000-000000000003",
	peer: "f2760000-0000-4000-8000-000000000004",
	owner: "f2760000-0000-4000-8000-000000000005",
	foreign: "f2760000-0000-4000-8000-000000000006",
	managerLink: "f2760000-0000-4000-8000-000000000010",
	projectA: "f2761000-0000-4000-8000-000000000001",
	projectB: "f2761000-0000-4000-8000-000000000002",
	assignmentA: "f2761000-0000-4000-8000-000000000003",
	categoryA: "f2761000-0000-4000-8000-000000000004",
	categoryB: "f2761000-0000-4000-8000-000000000005",
	policy: "f2762000-0000-4000-8000-000000000001",
	regulation: "f2762000-0000-4000-8000-000000000002",
	policyAssignment: "f2762000-0000-4000-8000-000000000003",
	laterPolicy: "f2762000-0000-4000-8000-000000000004",
	laterRegulation: "f2762000-0000-4000-8000-000000000005",
	laterPolicyAssignment: "f2762000-0000-4000-8000-000000000006",
} as const;
const clockInAt = parseInstant("2026-09-20T08:00:00Z");
// 8h0m40s after the clock-in: the operation rounds half up to 481 minutes.
const clockOutAt = parseInstant("2026-09-20T16:00:40Z");
const baseUrl = "https://app.t276.test";

function only<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (rows.length !== 1 || row === undefined) {
		throw new Error(`Expected exactly one row, received ${rows.length}`);
	}
	return row;
}

async function post(body: unknown) {
	const response = await route.POST(
		new Request(`${baseUrl}/api/time-entries/clock-out-on-behalf`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}) as never,
	);
	return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("manager on-behalf clock-out on PostgreSQL", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();

	function actAs(userId: string | null, organizationId: string = ids.organization) {
		harness.userId = userId;
		harness.organizationId = organizationId;
	}

	async function setAdmission(
		mode: "active" | "inactive",
		organizationId: string = ids.organization,
	) {
		await admin.query(
			`insert into time_entry_append_control (organization_id, mode) values ($1, $2)
			 on conflict (organization_id) do update set mode = excluded.mode, updated_at = now()`,
			[organizationId, mode],
		);
	}

	/** Every row an on-behalf closure can write, to prove "no writes" by equality. */
	async function snapshot() {
		const { rows } = await admin.query(
			`select
			   (select json_agg(row_to_json(t) order by t.id) from work_period t where organization_id = any($1)) as periods,
			   (select json_agg(row_to_json(t) order by t.id) from time_entry t where organization_id = any($1)) as entries,
			   (select json_agg(row_to_json(t) order by t.id) from time_record t where organization_id = any($1)) as records,
			   (select json_agg(row_to_json(t) order by t.record_id) from time_record_work t where organization_id = any($1)) as details,
			   (select json_agg(row_to_json(t) order by t.id) from time_record_allocation t where organization_id = any($1)) as allocations,
			   (select json_agg(row_to_json(t) order by t.employee_id) from time_entry_append_position t where organization_id = any($1)) as positions,
			   (select json_agg(row_to_json(t) order by t.employee_id) from employee_work_balance t where organization_id = any($1)) as balances,
			   (select json_agg(row_to_json(t) order by t.id) from completed_work_operation t where organization_id = any($1)) as receipts`,
			[[ids.organization, ids.otherOrganization]],
		);
		return only(rows);
	}

	/** Closure receipts; an adopted clock-in keeps its own start receipt (#479). */
	async function receipts() {
		const { rows } = await admin.query(
			`select * from completed_work_operation
			 where organization_id = any($1) and kind = 'close_active_work' order by created_at`,
			[[ids.organization, ids.otherOrganization]],
		);
		return rows;
	}

	async function graph(periodId: string) {
		const { rows } = await admin.query(
			`select wp.is_active, wp.end_time, wp.duration_minutes, wp.clock_out_id, wp.project_id,
			        wp.work_category_id, wp.approval_status, wp.graph_revision, wp.canonical_record_id,
			        tr.created_by as record_created_by, tr.duration_minutes as record_minutes,
			        tr.approval_state as record_state, trw.work_category_id as record_category,
			        (select json_agg(tra.project_id) from time_record_allocation tra where tra.record_id = tr.id) as record_projects,
			        cin.created_by as clock_in_created_by, cout.created_by as clock_out_created_by,
			        cout.device_info as clock_out_device, cout.timezone as clock_out_timezone,
			        cout.timezone_source as clock_out_timezone_source,
			        cout.utc_offset_minutes as clock_out_offset, cout.previous_entry_id as clock_out_previous
			 from work_period wp
			 join time_entry cin on cin.id = wp.clock_in_id
			 left join time_entry cout on cout.id = wp.clock_out_id
			 left join time_record tr on tr.id = wp.canonical_record_id
			 left join time_record_work trw on trw.record_id = tr.id
			 where wp.id = $1`,
			[periodId],
		);
		return only(rows);
	}

	/** Starts the employee's running work through the real web clock-in action. */
	async function clockInAs(
		userId: string,
		organizationId: string = ids.organization,
		instant: Instant = clockInAt,
	) {
		actAs(userId, organizationId);
		await expect(
			clockIn("office", { instant, browserTimezone: "America/New_York" }),
		).resolves.toMatchObject({ success: true });
		const { rows } = await admin.query<{ id: string; clock_in_id: string }>(
			`select wp.id, wp.clock_in_id from work_period wp join employee e on e.id = wp.employee_id
			 where e.user_id = $1 and wp.organization_id = $2 and wp.end_time is null`,
			[userId, organizationId],
		);
		return only(rows);
	}

	function closeAs(userId: string, body: Record<string, unknown>) {
		actAs(userId);
		return post(body);
	}

	async function cleanup() {
		await admin.query("delete from organization where id in ($1, $2)", [
			ids.organization,
			ids.otherOrganization,
		]);
		await admin.query('delete from "user" where id = any($1)', [
			[
				ids.managerUser,
				ids.targetUser,
				ids.outsiderUser,
				ids.peerUser,
				ids.ownerUser,
				ids.foreignUser,
			],
		]);
	}

	async function seed() {
		await cleanup();
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into organization (id, name, slug, timezone, created_at) values
			 ($1, 'T276 on-behalf', $1, 'Europe/Berlin', $3), ($2, 'T276 other', $2, 'UTC', $3)`,
			[ids.organization, ids.otherOrganization, timestamp],
		);
		await admin.query(
			`insert into approval_workflow_rollout
			 (organization_id, workflow_type, lifecycle_mode, side_effect_mode, created_at, updated_at)
			 select organization_id, 'policy_clock_out', 'legacy', 'legacy', $2, $2
			 from unnest($1::text[]) as organization_id`,
			[[ids.organization, ids.otherOrganization], timestamp],
		);
		const users = [
			[ids.managerUser, "Manager"],
			[ids.targetUser, "Target"],
			[ids.outsiderUser, "Outsider"],
			[ids.peerUser, "Peer"],
			[ids.ownerUser, "Owner"],
			[ids.foreignUser, "Foreign"],
		] as const;
		for (const [id, name] of users) {
			await admin.query(
				`insert into "user" (id, name, email, created_at, updated_at) values ($1, $2, $3, $4, $4)`,
				[id, name, `${id}@example.test`, timestamp],
			);
		}
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 select 't276-member-' || user_id, $1, user_id,
			        case when user_id = $4 then 'owner' else 'member' end, 'approved', $2
			 from unnest($3::text[]) as user_id`,
			[
				ids.organization,
				timestamp,
				[ids.managerUser, ids.targetUser, ids.outsiderUser, ids.peerUser, ids.ownerUser],
				ids.ownerUser,
			],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at) values
			 ('t276-member-foreign', $1, $2, 'member', 'approved', $3),
			 ('t276-member-manager-other', $1, $4, 'member', 'approved', $3)`,
			[ids.otherOrganization, ids.foreignUser, timestamp, ids.managerUser],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at) values
			 ($1, $2, $13, 'manager', $14), ($3, $4, $13, 'employee', $14),
			 ($5, $6, $13, 'employee', $14), ($7, $8, $13, 'employee', $14),
			 ($9, $10, $13, 'employee', $14), ($11, $12, $15, 'employee', $14)`,
			[
				ids.manager,
				ids.managerUser,
				ids.target,
				ids.targetUser,
				ids.outsider,
				ids.outsiderUser,
				ids.peer,
				ids.peerUser,
				ids.owner,
				ids.ownerUser,
				ids.foreign,
				ids.foreignUser,
				ids.organization,
				timestamp,
				ids.otherOrganization,
			],
		);
		await admin.query(
			`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values ($1, $2, $3, true, $4, $5, $5)`,
			[ids.managerLink, ids.target, ids.manager, ids.ownerUser, timestamp],
		);
		// The manager's saved zone differs from the target's: only the target's counts.
		await admin.query(
			`insert into user_settings (user_id, timezone, updated_at) values
			 ($1, 'Asia/Tokyo', $3), ($2, 'America/New_York', $3)`,
			[ids.managerUser, ids.targetUser, timestamp],
		);
		await admin.query(
			`insert into project (id, organization_id, name, status, is_active, created_by, updated_at) values
			 ($1, $3, 'Project A', 'active', true, $4, $5), ($2, $3, 'Project B', 'active', true, $4, $5)`,
			[ids.projectA, ids.projectB, ids.organization, ids.ownerUser, timestamp],
		);
		// Project A is the target's; project B is assigned to nobody.
		await admin.query(
			`insert into project_assignment (id, project_id, organization_id, assignment_type, employee_id, created_by)
			 values ($1, $2, $3, 'employee', $4, $5)`,
			[ids.assignmentA, ids.projectA, ids.organization, ids.target, ids.ownerUser],
		);
		await admin.query(
			`insert into work_category (id, organization_id, name, created_by, updated_at) values
			 ($1, $3, 'Category A', $4, $5), ($2, $3, 'Category B', $4, $5)`,
			[ids.categoryA, ids.categoryB, ids.organization, ids.ownerUser, timestamp],
		);
		await setAdmission("active");
	}

	beforeEach(async () => {
		harness.now = clockOutAt;
		harness.failCompliance = false;
		await seed();
	});

	afterAll(async () => {
		await cleanup();
	});

	it("closes the target's running work as one graph owned by the target and completed by the manager", async () => {
		const running = await clockInAs(ids.targetUser);
		const operationId = randomUUID();

		const executed = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });

		expect(executed.status).toBe(201);
		expect(executed.body).toMatchObject({
			outcome: "executed",
			operationId,
			entry: { id: operationId, type: "clock_out", employeeId: ids.target },
			receipt: {
				version: 1,
				operationId,
				owner: { employeeId: ids.target },
				// The target's clock-in keeps its own actor; the manager completes.
				actors: {
					clockIn: { kind: "human", userId: ids.targetUser },
					completing: { kind: "human", userId: ids.managerUser },
				},
				workPeriodId: running.id,
				clockInEntryId: running.clock_in_id,
				clockOutEntryId: operationId,
				segment: {
					startAt: "2026-09-20T08:00:00Z",
					endAt: "2026-09-20T16:00:40Z",
					durationMinutes: 481,
					startUtcOffsetMinutes: -240,
					// The target's saved zone, never the manager's zone or browser.
					endUtcOffsetMinutes: -240,
					endTimezone: "America/New_York",
					endTimezoneSource: "manager_target_user_setting",
				},
				attribution: { projectId: null, workCategoryId: null, workLocationType: "office" },
				revisions: { workPeriod: { source: 0, result: 1 } },
				append: { admission: "append", previousEntryId: running.clock_in_id },
				approvalState: "approved",
				approval: { participation: "none" },
			},
		});
		expect(await graph(running.id)).toMatchObject({
			is_active: false,
			end_time: new Date("2026-09-20T16:00:40Z"),
			duration_minutes: 481,
			clock_out_id: operationId,
			approval_status: "approved",
			graph_revision: 1,
			record_created_by: ids.managerUser,
			record_minutes: 481,
			record_state: "approved",
			clock_in_created_by: ids.targetUser,
			clock_out_created_by: ids.managerUser,
			clock_out_device: "web-on-behalf",
			clock_out_timezone: "America/New_York",
			clock_out_timezone_source: "manager_target_user_setting",
			clock_out_offset: -240,
			clock_out_previous: running.clock_in_id,
		});
		expect(only(await receipts())).toMatchObject({
			id: operationId,
			organization_id: ids.organization,
			employee_id: ids.target,
			kind: "close_active_work",
			writer: "manager_on_behalf",
			writer_version: 1,
			command_version: 1,
			command: {
				version: 1,
				operationId,
				identity: "client",
				workPeriodId: running.id,
				project: { kind: "preserve" },
				workCategory: { kind: "preserve" },
			},
			append_admission: "append",
			actor_kind: "human",
			actor_user_id: ids.managerUser,
			work_period_id: running.id,
		});
		const { rows: positions } = await admin.query(
			"select tip_entry_id, version, last_operation from time_entry_append_position where employee_id = $1",
			[ids.target],
		);
		expect(only(positions)).toEqual({
			tip_entry_id: operationId,
			version: 2,
			last_operation: "live_clock_out",
		});
		const { rows: balances } = await admin.query(
			"select is_dirty, dirty_from_date from employee_work_balance where employee_id = $1",
			[ids.target],
		);
		expect(only(balances)).toMatchObject({ is_dirty: true });
	});

	/** A daily and weekly limit for the target, as an employee-level work policy. */
	async function seedWorkingTimeLimits(
		limits: { daily: number; weekly: number },
		policy: {
			id: string;
			regulationId: string;
			assignmentId: string;
			effectiveFrom?: Instant;
			effectiveUntil?: Instant;
		} = { id: ids.policy, regulationId: ids.regulation, assignmentId: ids.policyAssignment },
	) {
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into work_policy
			 (id, organization_id, name, schedule_enabled, regulation_enabled, is_active, created_by, updated_at)
			 values ($1, $2, $3, false, true, true, $4, $5)`,
			[policy.id, ids.organization, `T524 limits ${policy.id}`, ids.ownerUser, timestamp],
		);
		const {
			rows: [policyVersion],
		} = await admin.query<{ id: string }>(
			`insert into work_policy_version
			 (policy_id, organization_id, version_number, effective_from_date, schedule_enabled, regulation_enabled, presence_enabled, is_legacy_baseline, created_by)
			 values ($1, $2, 1, '1970-01-01', false, true, false, true, $3)
			 returning id`,
			[policy.id, ids.organization, ids.ownerUser],
		);
		await admin.query(
			`insert into work_policy_regulation (id, policy_id, policy_version_id, max_daily_minutes, max_weekly_minutes, updated_at)
			 values ($1, $2, $3, $4, $5, $6)`,
			[policy.regulationId, policy.id, policyVersion.id, limits.daily, limits.weekly, timestamp],
		);
		const effectiveFromDate = policy.effectiveFrom
			? dateFromInstant(policy.effectiveFrom).toISOString().slice(0, 10)
			: "1970-01-01";
		const effectiveUntilDate = policy.effectiveUntil
			? dateFromInstant(policy.effectiveUntil).toISOString().slice(0, 10)
			: null;
		await admin.query(
			`insert into work_policy_assignment
			 (id, policy_id, organization_id, assignment_type, employee_id, priority, is_active,
			  effective_from, effective_until, effective_from_date, effective_until_date, created_by, updated_at)
			 values ($1, $2, $3, 'employee', $4, 2, true, $5, $6, $7, $8, $9, $10)`,
			[
				policy.assignmentId,
				policy.id,
				ids.organization,
				ids.target,
				policy.effectiveFrom ? dateFromInstant(policy.effectiveFrom) : null,
				policy.effectiveUntil ? dateFromInstant(policy.effectiveUntil) : null,
				effectiveFromDate,
				effectiveUntilDate,
				ids.ownerUser,
				timestamp,
			],
		);
	}

	/** Closes the target's work on behalf while the follow-ups' own clock reads `checkedAt`. */
	async function closeCheckedAt(workPeriodId: string, checkedAt: Instant) {
		vi.useFakeTimers({ toFake: ["Date"], now: dateFromInstant(checkedAt) });
		try {
			return await closeAs(ids.managerUser, { workPeriodId, operationId: randomUUID() });
		} finally {
			vi.useRealTimers();
		}
	}

	async function violations() {
		const { rows } = await admin.query(
			`select policy_id, violation_type, violation_date, details
			 from work_policy_violation where organization_id = $1`,
			[ids.organization],
		);
		return rows;
	}

	/** Earlier closed work for the target, hung off the running period's clock-in. */
	async function seedEarlierWork(start: string, minutes: number, deleted = false) {
		const startAt = parseInstant(start);
		const startTime = dateFromInstant(startAt);
		await withCanonicalRecords(admin, (client) =>
			client.query(
				`insert into work_period (organization_id, employee_id, clock_in_id, start_time, end_time,
				  duration_minutes, is_active, approval_status, deleted_at, updated_at)
				 select organization_id, employee_id, clock_in_id, $2, $3, $4, false, 'approved', $5, now()
				 from work_period where employee_id = $1 and end_time is null`,
				[
					ids.target,
					startTime,
					dateFromInstant(startAt.add({ minutes })),
					minutes,
					deleted ? startTime : null,
				],
			),
		);
	}

	it("checks the target's compliance on the closed work's own day in the target's zone (#524)", async () => {
		// The running work starts at 04:00 on Monday 2026-09-21 in New York, the
		// first day of a compliance week (Monday weeks, ADR 0012).
		const start = parseInstant("2026-09-21T08:00:00Z");
		harness.now = start.add({ hours: 8, seconds: 40 });
		const running = await clockInAs(ids.targetUser, ids.organization, start);
		await seedWorkingTimeLimits({ daily: 500, weekly: 600 });
		// Same New York day: counts toward both totals.
		await seedEarlierWork("2026-09-21T05:00:00Z", 60);
		// Same UTC day but Sunday evening in New York: the previous day and week.
		await seedEarlierWork("2026-09-21T01:00:00Z", 120);
		// Deleted work never counts.
		await seedEarlierWork("2026-09-21T06:30:00Z", 300, true);

		// The manager's session is not the target's: totals must not depend on it.
		const executed = await closeAs(ids.managerUser, {
			workPeriodId: running.id,
			operationId: randomUUID(),
		});

		expect(executed.status).toBe(201);
		const { rows } = await admin.query(
			`select employee_id, work_period_id, policy_id, violation_type, details
			 from work_policy_violation where organization_id = $1`,
			[ids.organization],
		);
		// 60 + 481 minutes that day exceed the daily limit; the week (541) stays
		// within its limit, which the Sunday work would have broken.
		expect(rows).toHaveLength(1);
		expect(only(rows)).toMatchObject({
			employee_id: ids.target,
			work_period_id: running.id,
			policy_id: ids.policy,
			violation_type: "max_daily",
		});
		expect(JSON.parse(only(rows).details)).toMatchObject({
			actualMinutes: 541,
			limitMinutes: 500,
		});
	});

	it("dates the violation at the closed work's start, on its own local day (#548)", async () => {
		// Saturday 2026-09-19 18:00 to Sunday 02:00:40 in New York. The manager
		// closes it after local midnight, so the check runs on the next local day.
		const start = parseInstant("2026-09-19T22:00:00Z");
		const end = parseInstant("2026-09-20T06:00:40Z");
		const running = await clockInAs(ids.targetUser, ids.organization, start);
		await seedWorkingTimeLimits({ daily: 400, weekly: 3000 });
		harness.now = end;

		const executed = await closeCheckedAt(running.id, end);

		expect(executed.status).toBe(201);
		// 481 minutes on Saturday exceed the daily limit. The violation falls on
		// Saturday, the day whose total broke it, not on the Sunday of the check.
		expect(only(await violations())).toMatchObject({
			policy_id: ids.policy,
			violation_type: "max_daily",
			violation_date: dateFromInstant(start),
		});
	});

	it("judges the work by the policy in force when it ended, and records that policy (#548)", async () => {
		const running = await clockInAs(ids.targetUser);
		// The target's assignment changes an hour after the work ends; the check
		// runs an hour after that.
		const changedAt = clockOutAt.add({ hours: 1 });
		await seedWorkingTimeLimits(
			{ daily: 400, weekly: 3000 },
			{
				id: ids.policy,
				regulationId: ids.regulation,
				assignmentId: ids.policyAssignment,
				effectiveUntil: changedAt,
			},
		);
		await seedWorkingTimeLimits(
			{ daily: 300, weekly: 3000 },
			{
				id: ids.laterPolicy,
				regulationId: ids.laterRegulation,
				assignmentId: ids.laterPolicyAssignment,
				effectiveFrom: changedAt,
			},
		);

		const executed = await closeCheckedAt(running.id, changedAt.add({ hours: 1 }));

		expect(executed.status).toBe(201);
		const violation = only(await violations());
		expect(violation).toMatchObject({
			policy_id: ids.policy,
			violation_type: "max_daily",
			violation_date: dateFromInstant(clockInAt),
		});
		expect(JSON.parse(violation.details)).toMatchObject({
			actualMinutes: 481,
			limitMinutes: 400,
		});
	});

	it("preserves omitted attribution and validates explicit changes against the target", async () => {
		const running = await clockInAs(ids.targetUser);
		await admin.query(
			"update work_period set project_id = $2, work_category_id = $3 where id = $1",
			[running.id, ids.projectA, ids.categoryA],
		);
		const before = await snapshot();

		// Project B is not assigned to the target; category B is outside their set.
		expect(
			await closeAs(ids.managerUser, {
				workPeriodId: running.id,
				operationId: randomUUID(),
				projectId: ids.projectB,
			}),
		).toMatchObject({ status: 422, body: { code: "attribution_not_allowed", field: "projectId" } });
		expect(
			await closeAs(ids.managerUser, {
				workPeriodId: running.id,
				operationId: randomUUID(),
				workCategoryId: ids.categoryB,
			}),
		).toMatchObject({
			status: 422,
			body: { code: "attribution_not_allowed", field: "workCategoryId" },
		});
		expect(await snapshot()).toEqual(before);

		const preserved = await closeAs(ids.managerUser, {
			workPeriodId: running.id,
			operationId: randomUUID(),
		});

		expect(preserved.status).toBe(201);
		expect(preserved.body.receipt.attribution).toEqual({
			projectId: ids.projectA,
			// The kept project keeps the work's billability (#900).
			isBillable: false,
			workCategoryId: ids.categoryA,
			workLocationType: "office",
		});
		expect(await graph(running.id)).toMatchObject({
			project_id: ids.projectA,
			work_category_id: ids.categoryA,
			record_category: ids.categoryA,
			record_projects: [ids.projectA],
		});
	});

	it("clears attribution only on an explicit clear", async () => {
		const running = await clockInAs(ids.targetUser);
		await admin.query("update work_period set project_id = $2 where id = $1", [
			running.id,
			ids.projectA,
		]);

		const cleared = await closeAs(ids.managerUser, {
			workPeriodId: running.id,
			operationId: randomUUID(),
			projectId: null,
		});

		expect(cleared.status).toBe(201);
		expect(await graph(running.id)).toMatchObject({ project_id: null, record_projects: null });
		expect(only(await receipts()).command.project).toEqual({ kind: "clear" });
	});

	it("refuses unauthorized, own and cross-organization targets without writes", async () => {
		const target = await clockInAs(ids.targetUser);
		const outsider = await clockInAs(ids.outsiderUser);
		const own = await clockInAs(ids.managerUser);
		await setAdmission("active", ids.otherOrganization);
		const foreign = await clockInAs(ids.foreignUser, ids.otherOrganization);
		const before = await snapshot();
		const attempt = (userId: string, workPeriodId: string) =>
			closeAs(userId, { workPeriodId, operationId: randomUUID() });

		// Read or self-service access alone never authorizes closing another's work.
		expect(await attempt(ids.peerUser, target.id)).toMatchObject({
			status: 403,
			body: { code: "access_denied" },
		});
		// A manager only closes work of their direct reports.
		expect(await attempt(ids.managerUser, outsider.id)).toMatchObject({
			status: 403,
			body: { code: "access_denied" },
		});
		expect(await attempt(ids.managerUser, own.id)).toMatchObject({
			status: 403,
			body: { code: "access_denied" },
		});
		// Another organization's period does not exist in the active organization.
		expect(await attempt(ids.managerUser, foreign.id)).toMatchObject({
			status: 404,
			body: { code: "target_unknown" },
		});
		actAs(null);
		expect(await post({ workPeriodId: target.id, operationId: randomUUID() })).toMatchObject({
			status: 401,
		});
		expect(await snapshot()).toEqual(before);

		// Organization owners may close work for any active employee.
		expect(await attempt(ids.ownerUser, outsider.id)).toMatchObject({
			status: 201,
			body: { receipt: { actors: { completing: { userId: ids.ownerUser } } } },
		});
	});

	it("replays the exact committed closure and treats a changed command as a collision", async () => {
		const running = await clockInAs(ids.targetUser);
		const operationId = randomUUID();
		const first = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });
		expect(first.status).toBe(201);
		const committed = await snapshot();
		harness.now = clockOutAt.add({ hours: 30 });

		const replayed = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });

		expect(replayed).toEqual({
			status: 200,
			body: { ...first.body, outcome: "replayed" },
		});
		expect(
			await closeAs(ids.managerUser, {
				workPeriodId: running.id,
				operationId,
				projectId: ids.projectA,
			}),
		).toMatchObject({ status: 409, body: { code: "collision" } });
		// The same identity from another authorized actor is not this command.
		expect(await closeAs(ids.ownerUser, { workPeriodId: running.id, operationId })).toMatchObject({
			status: 409,
			body: { code: "collision" },
		});
		expect(await snapshot()).toEqual(committed);

		// A committed receipt keeps replaying after the organization returns to legacy.
		await setAdmission("inactive");
		expect(await closeAs(ids.managerUser, { workPeriodId: running.id, operationId })).toEqual(
			replayed,
		);
	});

	it("keeps committed work saved when a post-commit follow-up fails and recovers the lost status by replay", async () => {
		const running = await clockInAs(ids.targetUser);
		const operationId = randomUUID();
		harness.failCompliance = true;

		const executed = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });

		expect(executed).toMatchObject({ status: 201, body: { outcome: "executed", operationId } });
		const committed = await snapshot();
		// The caller never saw that status: resending the same identity returns the
		// original committed outcome and writes nothing.
		harness.failCompliance = false;
		expect(await closeAs(ids.managerUser, { workPeriodId: running.id, operationId })).toEqual({
			status: 200,
			body: { ...executed.body, outcome: "replayed" },
		});
		expect(await snapshot()).toEqual(committed);
	});

	it("serializes competing closures of the same work into one closure", async () => {
		const running = await clockInAs(ids.targetUser);
		const operationIds = [randomUUID(), randomUUID()];

		const results = await Promise.all(
			operationIds.map((operationId) =>
				closeAs(ids.managerUser, { workPeriodId: running.id, operationId }),
			),
		);

		expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
		expect(results.find((result) => result.status === 409)?.body).toMatchObject({
			code: "target_not_active",
		});
		expect(await receipts()).toHaveLength(1);
		const { rows } = await admin.query(
			"select count(*)::int as count from time_entry where employee_id = $1 and type = 'clock_out'",
			[ids.target],
		);
		expect(only(rows).count).toBe(1);
	});

	/**
	 * The target's own web clock-out, through the shared live closer. It takes its
	 * actor explicitly, so it can race the manager's request without sharing the
	 * mocked session.
	 */
	async function selfClockOut() {
		const owner = await db.query.employee.findFirst({
			where: (row, { eq }) => eq(row.id, ids.target),
		});
		if (!owner) throw new Error("Target employee missing");
		return clockOutAs(
			{
				userId: ids.targetUser,
				employee: owner,
				resolveTimezone: async () => "America/New_York",
			},
			undefined,
			undefined,
			{ submissionId: randomUUID(), instant: clockOutAt },
		);
	}

	async function closures() {
		const { rows } = await admin.query<{ clock_outs: number; writers: string[] | null }>(
			`select (select count(*)::int from time_entry where employee_id = $1 and type = 'clock_out') as clock_outs,
			        (select array_agg(writer order by writer) from completed_work_operation
			         where employee_id = $1 and kind = 'close_active_work') as writers`,
			[ids.target],
		);
		return only(rows);
	}

	it("refuses the manager's closure after the employee's own clock-out committed first", async () => {
		const running = await clockInAs(ids.targetUser);

		await expect(selfClockOut()).resolves.toMatchObject({ success: true });
		expect(
			await closeAs(ids.managerUser, { workPeriodId: running.id, operationId: randomUUID() }),
		).toMatchObject({ status: 409, body: { code: "target_not_active" } });

		expect(await closures()).toEqual({ clock_outs: 1, writers: ["web_clock_out"] });
	});

	it("refuses the employee's own clock-out after the manager's closure committed first", async () => {
		const running = await clockInAs(ids.targetUser);

		expect(
			await closeAs(ids.managerUser, { workPeriodId: running.id, operationId: randomUUID() }),
		).toMatchObject({ status: 201 });
		await expect(selfClockOut()).resolves.toMatchObject({
			success: false,
			failure: "not_clocked_in",
		});

		expect(await closures()).toEqual({ clock_outs: 1, writers: ["manager_on_behalf"] });
	});

	it("serializes a concurrent on-behalf closure and the employee's own clock-out into one closure", async () => {
		const running = await clockInAs(ids.targetUser);

		const [self, onBehalf] = await Promise.all([
			selfClockOut(),
			closeAs(ids.managerUser, { workPeriodId: running.id, operationId: randomUUID() }),
		]);

		// Exactly one writer wins; the other is refused without writing.
		expect([self.success, onBehalf.status === 201].filter(Boolean)).toHaveLength(1);
		if (self.success) {
			expect(onBehalf).toMatchObject({ status: 409, body: { code: "target_not_active" } });
		} else {
			expect(self).toMatchObject({ failure: "not_clocked_in" });
		}
		const committed = await closures();
		expect(committed.clock_outs).toBe(1);
		expect(committed.writers).toHaveLength(1);
		expect(await graph(running.id)).toMatchObject({ is_active: false, graph_revision: 1 });
	});

	it("returns one committed outcome for concurrent identical submissions", async () => {
		const running = await clockInAs(ids.targetUser);
		const operationId = randomUUID();

		const results = await Promise.all(
			[0, 1, 2].map(() => closeAs(ids.managerUser, { workPeriodId: running.id, operationId })),
		);

		expect(results.map((result) => result.status).sort()).toEqual([200, 200, 201]);
		for (const result of results) {
			expect(result.body.receipt).toEqual(results[0]?.body.receipt);
		}
		expect(await receipts()).toHaveLength(1);
	});

	it.each([
		["time_record", "insert"],
		["time_record_work", "insert"],
		["time_record_allocation", "insert"],
		["time_entry", "insert"],
		["time_entry_append_position", "update"],
		["work_period", "update"],
		["employee_work_balance", "insert"],
		["completed_work_operation", "insert"],
	])("rolls back the complete graph when the %s %s fails", async (table, event) => {
		const running = await clockInAs(ids.targetUser);
		await admin.query("update work_period set project_id = $2 where id = $1", [
			running.id,
			ids.projectA,
		]);
		const operationId = randomUUID();
		const before = await snapshot();
		await admin.query(
			`create function t276_fail() returns trigger language plpgsql as $$
			 begin raise exception 't276 injected failure'; end $$`,
		);
		await admin.query(
			`create trigger t276_fail before ${event} on ${table} for each row execute function t276_fail()`,
		);

		const failed = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });
		await admin.query("drop function t276_fail() cascade");

		expect(failed).toEqual({
			status: 500,
			body: { error: "Internal server error", outcome: "unknown", operationId },
		});
		expect(await snapshot()).toEqual(before);
		// The identity was not consumed: resending it commits the work once.
		expect(await closeAs(ids.managerUser, { workPeriodId: running.id, operationId })).toMatchObject(
			{ status: 201, body: { outcome: "executed" } },
		);
	});

	it("closes identity-less requests from old clients through the operation with a server identity", async () => {
		const running = await clockInAs(ids.targetUser);

		const executed = await closeAs(ids.managerUser, { workPeriodId: running.id });

		expect(executed).toMatchObject({ status: 201, body: { outcome: "executed" } });
		expect(only(await receipts())).toMatchObject({
			id: executed.body.operationId,
			command: { identity: "server", workPeriodId: running.id },
		});
		// Without its identity a retry cannot prove it is the same request.
		expect(await closeAs(ids.managerUser, { workPeriodId: running.id })).toMatchObject({
			status: 409,
			body: { code: "target_not_active" },
		});
	});

	it("keeps the legacy closure before adoption, with its canonical record, preserving attribution and replaying its identity", async () => {
		await setAdmission("inactive");
		const running = await clockInAs(ids.targetUser);
		await admin.query("update work_period set project_id = $2 where id = $1", [
			running.id,
			ids.projectA,
		]);
		const operationId = randomUUID();

		const executed = await closeAs(ids.managerUser, { workPeriodId: running.id, operationId });

		expect(executed).toMatchObject({
			status: 201,
			body: { outcome: "executed", operationId, entry: { id: operationId }, receipt: null },
		});
		expect(await graph(running.id)).toMatchObject({
			is_active: false,
			duration_minutes: 481,
			clock_out_id: operationId,
			// Omission no longer clears the target's project.
			project_id: ids.projectA,
			// Work records advances the revision in both admissions (#1222).
			graph_revision: 1,
			clock_out_created_by: ids.managerUser,
			clock_out_timezone: "America/New_York",
			clock_out_timezone_source: "manager_target_user_setting",
			// Every legacy close writes the canonical work record (#476 decision 10).
			canonical_record_id: expect.any(String),
			record_created_by: ids.managerUser,
			record_minutes: 481,
			record_state: "approved",
			record_projects: [ids.projectA],
		});
		expect(await receipts()).toEqual([]);
		const committed = await snapshot();

		expect(await closeAs(ids.managerUser, { workPeriodId: running.id, operationId })).toEqual({
			status: 200,
			body: { ...executed.body, outcome: "replayed" },
		});
		expect(
			await closeAs(ids.managerUser, { workPeriodId: running.id, operationId, projectId: null }),
		).toMatchObject({ status: 409, body: { code: "collision" } });
		// After adoption the receipt-less legacy commit still replays and gains no receipt.
		await setAdmission("active");
		expect(await closeAs(ids.managerUser, { workPeriodId: running.id, operationId })).toEqual({
			status: 200,
			body: { ...executed.body, outcome: "replayed" },
		});
		expect(await snapshot()).toEqual(committed);
	});

	it("removes on-behalf receipts with the organization's time data", async () => {
		const running = await clockInAs(ids.targetUser);
		await closeAs(ids.managerUser, { workPeriodId: running.id, operationId: randomUUID() });
		expect(await receipts()).toHaveLength(1);

		await clearOrganizationTimeData(ids.organization);

		expect(await receipts()).toEqual([]);
	});
});
