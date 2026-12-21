/**
 * #275 / T11 runtime evidence: frozen direct-HTTP clock commands.
 *
 * Local contract: bun run --filter webapp test:approval-workflow-repository:integration
 * The runner creates, migrates, verifies, and removes a label-owned PostgreSQL 16 database.
 *
 * The real `/api/time-entries/commands` handlers (capabilities, submit, lookup) and
 * the legacy `POST /api/time-entries` run against that database through the real
 * coordinators, completed-work operations and append collaborator. Only the
 * session, external billing provisioning, notification delivery, the public-origin
 * resolver, the authoritative server clock and the Next cache are replaced.
 * Adoption is enabled per test organization by inserting its append control row
 * directly: production has no activation setter.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { withCanonicalRecords } from "@/lib/time-tracking/work-records/__tests__/historical-work";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
	now: null as Instant | null,
	server: "https://app.t275.test" as string | null,
	notifications: [] as string[],
	/**
	 * Runs once between a submission's replay check and its fresh preflight: the
	 * holiday check of a start or break, or a clock-out's project eligibility.
	 */
	beforeFreshPreflight: null as (() => Promise<void>) | null,
}));

async function runFreshPreflightHook() {
	const hook = harness.beforeFreshPreflight;
	harness.beforeFreshPreflight = null;
	await hook?.();
}

vi.mock("@/lib/time-tracking/validation", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/time-tracking/validation")>();
	return {
		...original,
		validateTimeEntry: async (...args: Parameters<typeof original.validateTimeEntry>) => {
			await runFreshPreflightHook();
			return original.validateTimeEntry(...args);
		},
	};
});

vi.mock("@/lib/time-tracking/project-eligibility", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/time-tracking/project-eligibility")>();
	return {
		...original,
		isProjectEligible: async (...args: Parameters<typeof original.isProjectEligible>) => {
			await runFreshPreflightHook();
			return original.isProjectEligible(...args);
		},
	};
});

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
							session: { activeOrganizationId: harness.organizationId },
						}
					: null,
		},
	},
}));

vi.mock("@/lib/billing/guard", async (importOriginal) =>
	(await import("@/test/integration-harness")).billingGuard(importOriginal),
);

vi.mock("@/lib/domain/request-origin", () => ({
	resolvePublicRequestOrigin: async () => {
		if (!harness.server) throw new Error("Unknown origin");
		return harness.server;
	},
}));

vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () => harness.now ?? original.systemClock.nowInstant(),
		}),
	};
});

vi.mock("@/app/[locale]/(app)/time-tracking/actions/approvals", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/app/[locale]/(app)/time-tracking/actions/approvals")
	>()),
	sendManualEntryApprovalNotifications: async () => {
		harness.notifications.push("pending");
	},
	sendManualEntryApprovedNotification: async () => {
		harness.notifications.push("approved");
	},
}));

const commands = await import("./route");
const lookupRoute = await import("./[operationId]/route");
const legacyRoute = await import("../route");
const { clearOrganizationTimeData } = await import("@/lib/demo/demo-data.service");

const ids = {
	organization: "t275-clock-command-org",
	otherOrganization: "t275-clock-command-other-org",
	requesterUser: "t275-requester-user",
	peerUser: "t275-peer-user",
	managerUser: "t281-manager-user",
	manager: "f1000000-0000-4000-8000-000000000003",
	changePolicy: "f4000000-0000-4000-8000-000000000001",
	changePolicyAssignment: "f4000000-0000-4000-8000-000000000002",
	approvalPolicy: "f4000000-0000-4000-8000-000000000003",
	approvalStage: "f4000000-0000-4000-8000-000000000004",
	requester: "f1000000-0000-4000-8000-000000000001",
	peer: "f1000000-0000-4000-8000-000000000002",
	projectA: "f3000000-0000-4000-8000-000000000001",
	assignmentA: "f3000000-0000-4000-8000-000000000002",
	projectB: "f3000000-0000-4000-8000-000000000003",
} as const;
const server = "https://app.t275.test";
const now = parseInstant("2026-09-20T10:00:00Z");
const days = (count: number) => ({ hours: count * 24 });

function only<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (rows.length !== 1 || row === undefined) {
		throw new Error(`Expected exactly one row, received ${rows.length}`);
	}
	return row;
}

type Command = Record<string, unknown> & { operationId: string };

function context(overrides: Record<string, unknown> = {}) {
	return {
		userId: ids.requesterUser,
		organizationId: ids.organization,
		employeeId: ids.requester,
		server,
		...overrides,
	};
}

function clockInCommand(overrides: Record<string, unknown> = {}): Command {
	return {
		version: 2,
		operationId: randomUUID(),
		kind: "clock_in",
		admission: "immediate",
		occurredAt: now.toString(),
		timezone: "Europe/Berlin",
		context: context(),
		workLocationType: "home",
		...overrides,
	};
}

function clockOutCommand(
	target: Record<string, string>,
	overrides: Record<string, unknown> = {},
): Command {
	return {
		version: 2,
		operationId: randomUUID(),
		kind: "clock_out",
		admission: "immediate",
		occurredAt: now.toString(),
		timezone: "Europe/Berlin",
		context: context(),
		target,
		project: { kind: "preserve" },
		workCategory: { kind: "preserve" },
		...overrides,
	};
}

async function submit(command: unknown, headers: Record<string, string> = {}) {
	const response = await commands.POST(
		new Request(`${server}/api/time-entries/commands`, {
			method: "POST",
			headers,
			body: JSON.stringify(command),
		}),
	);
	return { status: response.status, body: (await response.json()) as Record<string, any> };
}

async function lookup(operationId: string) {
	const response = await lookupRoute.GET(
		new Request(`${server}/api/time-entries/commands/${operationId}`),
		{
			params: Promise.resolve({ operationId }),
		},
	);
	return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("frozen direct-HTTP clock commands on PostgreSQL", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();

	function actAs(userId: string, organizationId: string = ids.organization) {
		harness.userId = userId;
		harness.organizationId = organizationId;
	}

	async function setAdmission(mode: "active" | "inactive") {
		await admin.query(
			`insert into time_entry_append_control (organization_id, mode) values ($1, $2)
			 on conflict (organization_id) do update set mode = excluded.mode, updated_at = now()`,
			[ids.organization, mode],
		);
	}

	/** Every row a command can write, to prove "no writes" by equality. */
	async function snapshot() {
		const { rows } = await admin.query(
			`select
			   (select json_agg(row_to_json(t) order by t.id) from work_period t where organization_id = $1) as periods,
			   (select json_agg(row_to_json(t) order by t.id) from time_entry t where organization_id = $1) as entries,
			   (select json_agg(row_to_json(t) order by t.id) from time_record t where organization_id = $1) as records,
			   (select json_agg(row_to_json(t) order by t.record_id) from time_record_work t where organization_id = $1) as works,
			   (select json_agg(row_to_json(t) order by t.id) from time_record_allocation t where organization_id = $1) as allocations,
			   (select json_agg(row_to_json(t) order by t.employee_id) from time_entry_append_position t where organization_id = $1) as positions,
			   (select json_agg(row_to_json(t) order by t.employee_id) from employee_work_balance t where organization_id = $1) as balances,
			   (select json_agg(row_to_json(t) order by t.id) from completed_work_operation t where organization_id = $1) as receipts,
			   (select json_agg(row_to_json(t) order by t.id) from approval_request t where organization_id = $1) as approval_requests`,
			[ids.organization],
		);
		return only(rows);
	}

	async function receipt(operationId: string) {
		const { rows } = await admin.query("select * from completed_work_operation where id = $1", [
			operationId,
		]);
		return only(rows);
	}

	async function period(clockInId: string) {
		const { rows } = await admin.query<{
			id: string;
			is_active: boolean;
			start_time: Date;
			end_time: Date | null;
			duration_minutes: number | null;
			clock_out_id: string | null;
			canonical_record_id: string | null;
			work_location_type: string | null;
			graph_revision: number;
		}>(
			`select id, is_active, start_time, end_time, duration_minutes, clock_out_id,
			        canonical_record_id, work_location_type, graph_revision
			 from work_period where clock_in_id = $1`,
			[clockInId],
		);
		return only(rows);
	}

	async function approvalOf(clockInId: string) {
		const { rows } = await admin.query<{ approval_status: string; pending_changes: unknown }>(
			"select approval_status, pending_changes from work_period where clock_in_id = $1",
			[clockInId],
		);
		return only(rows);
	}

	async function cleanup() {
		await admin.query("drop function if exists t281_fail() cascade");
		await admin.query("delete from organization where id in ($1, $2)", [
			ids.organization,
			ids.otherOrganization,
		]);
		await admin.query('delete from "user" where id in ($1, $2, $3)', [
			ids.requesterUser,
			ids.peerUser,
			ids.managerUser,
		]);
	}

	async function seed() {
		await cleanup();
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into organization (id, name, slug, created_at) values
			 ($1, 'T275 commands', $1, $3), ($2, 'T275 other', $2, $3)`,
			[ids.organization, ids.otherOrganization, timestamp],
		);
		await admin.query(
			`insert into approval_workflow_rollout
			 (organization_id, workflow_type, lifecycle_mode, side_effect_mode, created_at, updated_at)
			 values ($1, 'policy_clock_out', 'legacy', 'legacy', $2, $2)`,
			[ids.organization, timestamp],
		);
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at) values
			 ($1, 'Requester', 't275-requester@example.test', $3, $3),
			 ($2, 'Peer', 't275-peer@example.test', $3, $3)`,
			[ids.requesterUser, ids.peerUser, timestamp],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at) values
			 ('t275-member-requester', $1, $3, 'member', 'approved', $5),
			 ('t275-member-peer', $1, $4, 'member', 'approved', $5),
			 ('t275-member-requester-other', $2, $3, 'member', 'approved', $5)`,
			[ids.organization, ids.otherOrganization, ids.requesterUser, ids.peerUser, timestamp],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at) values
			 ($1, $2, $5, 'employee', $6), ($3, $4, $5, 'employee', $6)`,
			[ids.requester, ids.requesterUser, ids.peer, ids.peerUser, ids.organization, timestamp],
		);
		await admin.query(
			`insert into user_settings (user_id, timezone, updated_at)
			 select user_id, 'UTC', $2 from unnest($1::text[]) as user_id`,
			[[ids.requesterUser, ids.peerUser], timestamp],
		);
		await admin.query(
			`insert into project (id, organization_id, name, status, is_active, created_by, updated_at) values
			 ($1, $2, 'Project A', 'active', true, $3, $4), ($5, $2, 'Project B', 'active', true, $3, $4)`,
			[ids.projectA, ids.organization, ids.requesterUser, timestamp, ids.projectB],
		);
		await admin.query(
			`insert into project_assignment (id, project_id, organization_id, assignment_type, employee_id, created_by)
			 values ($1, $2, $3, 'employee', $4, $5)`,
			[ids.assignmentA, ids.projectA, ids.organization, ids.requester, ids.requesterUser],
		);
		await setAdmission("active");
	}

	beforeEach(async () => {
		harness.now = now;
		harness.server = server;
		harness.notifications.length = 0;
		harness.beforeFreshPreflight = null;
		actAs(ids.requesterUser);
		await seed();
	});

	afterAll(async () => {
		await cleanup();
	});

	/**
	 * A manager, an active approval policy and a same-day-only change policy: every
	 * input the dormant live clock-out approval once read. None routes approval (#361).
	 */
	async function strictChangePolicyWithApprover() {
		const timestamp = new Date("2026-07-01T00:00:00Z");
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 values ($1, 'Manager', 't281-manager@example.test', $2, $2)`,
			[ids.managerUser, timestamp],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 values ('t281-member-manager', $1, $2, 'member', 'approved', $3)`,
			[ids.organization, ids.managerUser, timestamp],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at)
			 values ($1, $2, $3, 'manager', $4)`,
			[ids.manager, ids.managerUser, ids.organization, timestamp],
		);
		await admin.query(
			`insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by, assigned_at, created_at)
			 values ($1, $2, $3, true, $4, now(), now())`,
			[randomUUID(), ids.requester, ids.manager, ids.managerUser],
		);
		await admin.query(
			`insert into approval_policy
			 (id, organization_id, name, is_active, priority, created_by, updated_at)
			 values ($1, $2, 'T361 active policy', true, 1, $3, now())`,
			[ids.approvalPolicy, ids.organization, ids.managerUser],
		);
		await admin.query(
			`insert into approval_policy_stage
			 (id, organization_id, policy_id, step_order, label, approver_type,
			  fallback_behavior, updated_at)
			 values ($1, $2, $3, 1, 'Manager', 'direct_manager', 'fail', now())`,
			[ids.approvalStage, ids.organization, ids.approvalPolicy],
		);
		await admin.query(
			`insert into change_policy
			 (id, organization_id, name, self_service_days, approval_days, no_approval_required,
			  created_by, updated_at)
			 values ($1, $2, 'Same day only', 0, 0, false, $3, now())`,
			[ids.changePolicy, ids.organization, ids.managerUser],
		);
		await admin.query(
			`insert into change_policy_assignment
			 (id, policy_id, organization_id, assignment_type, priority, created_by, updated_at)
			 values ($1, $2, $3, 'organization', 0, $4, now())`,
			[ids.changePolicyAssignment, ids.changePolicy, ids.organization, ids.managerUser],
		);
	}

	it("advertises capabilities and the server-derived context, gated by adoption", async () => {
		const read = async () => {
			const response = await commands.GET(new Request(`${server}/api/time-entries/commands`));
			return { status: response.status, body: await response.json() };
		};
		expect(await read()).toEqual({
			status: 200,
			body: {
				commandVersions: [2, 3, 4],
				kinds: ["clock_in", "clock_out", "break"],
				submit: "available",
				onlineSubmit: "unavailable",
				lookup: "available",
				admission: {
					immediate: { pastSeconds: 300, futureSeconds: 300 },
					delayed: { pastSeconds: 604800, futureSeconds: 300 },
				},
				context: context(),
			},
		});
		await setAdmission("inactive");
		const legacy = await read();
		expect(legacy.body.submit).toBe("unavailable");
		expect(legacy.body.onlineSubmit).toBe("available");
		harness.userId = null;
		expect((await read()).status).toBe(401);
	});

	it("starts live work with a committed receipt and replays the same command without writes", async () => {
		const command = clockInCommand();

		const executed = await submit(command);

		expect(executed.status).toBe(201);
		expect(executed.body).toMatchObject({
			outcome: "executed",
			operationId: command.operationId,
			receipt: {
				kind: "start_live_work",
				result: {
					version: 1,
					operationId: command.operationId,
					owner: { employeeId: ids.requester },
					actor: { kind: "human", userId: ids.requesterUser },
					clockInEntryId: command.operationId,
					start: {
						at: "2026-09-20T10:00:00Z",
						// The server derives the offset from the captured zone.
						utcOffsetMinutes: 120,
						timezone: "Europe/Berlin",
						timezoneSource: "browser",
					},
					attribution: { workLocationType: "home" },
					revisions: { workPeriod: { result: 0 } },
					append: { admission: "append", previousEntryId: null, previousHash: null },
				},
			},
		});
		const started = await period(command.operationId);
		expect(started).toMatchObject({
			is_active: true,
			start_time: new Date("2026-09-20T10:00:00Z"),
			end_time: null,
			work_location_type: "home",
		});
		expect(await receipt(command.operationId)).toMatchObject({
			organization_id: ids.organization,
			employee_id: ids.requester,
			kind: "start_live_work",
			writer: "direct_http",
			writer_version: 1,
			command_version: 2,
			command,
			append_admission: "append",
			actor_kind: "human",
			actor_user_id: ids.requesterUser,
			work_period_id: started.id,
		});
		const { rows: entry } = await admin.query(
			"select type, device_info, utc_offset_minutes, timezone, created_by from time_entry where id = $1",
			[command.operationId],
		);
		expect(only(entry)).toEqual({
			type: "clock_in",
			device_info: "api",
			utc_offset_minutes: 120,
			timezone: "Europe/Berlin",
			created_by: ids.requesterUser,
		});
		const { rows: positions } = await admin.query(
			"select tip_entry_id, version, last_operation from time_entry_append_position where employee_id = $1",
			[ids.requester],
		);
		expect(only(positions)).toEqual({
			tip_entry_id: command.operationId,
			version: 1,
			last_operation: "live_clock_in",
		});

		const before = await snapshot();
		const replayed = await submit(command);
		expect(replayed).toEqual({
			status: 200,
			body: { ...executed.body, outcome: "replayed" },
		});
		expect(await snapshot()).toEqual(before);
	});

	it("stores a browser's version 3 position, never a bearer client's, and replays the identical stamped resend (#826)", async () => {
		await admin.query(
			`insert into position_capture_setting (organization_id, enabled, purpose_statement, retention_days)
			 values ($1, true, 'Site attendance', 60)`,
			[ids.organization],
		);
		await admin.query(
			`insert into position_capture_assignment
			 (organization_id, assignment_type, priority, capture_enabled, created_by)
			 values ($1, 'organization', 0, true, $2)`,
			[ids.organization, ids.requesterUser],
		);
		const {
			rows: [notice],
		} = await admin.query<{ id: string }>(
			`insert into position_notice (organization_id, version, purpose_statement, retention_days, template_revision)
			 values ($1, 1, 'Site attendance', 60, 1) returning id`,
			[ids.organization],
		);
		await admin.query(
			`insert into position_consent (organization_id, employee_id, notice_id, granted_at)
			 values ($1, $2, $3, $4)`,
			[ids.organization, ids.requester, notice?.id, new Date("2026-09-01T00:00:00Z")],
		);
		const position = {
			latitude: 47.3769,
			longitude: 8.5417,
			accuracyMeters: 25,
			fixedAt: "2026-09-20T09:59:58.500Z",
		};
		const stamped = clockInCommand({ version: 3, position });

		const executed = await submit(stamped);
		const replayed = await submit(stamped);
		const stamps = async () =>
			(
				await admin.query(
					"select time_entry_id, latitude, captured_at, purge_at from position_stamp where organization_id = $1",
					[ids.organization],
				)
			).rows;

		expect(executed.status).toBe(201);
		expect(replayed).toEqual({ status: 200, body: { ...executed.body, outcome: "replayed" } });
		expect(await receipt(stamped.operationId)).toMatchObject({ command_version: 3, command: stamped });
		expect(await stamps()).toEqual([
			{
				time_entry_id: stamped.operationId,
				latitude: 47.3769,
				captured_at: new Date("2026-09-20T10:00:00Z"),
				purge_at: new Date("2026-11-19T10:00:00Z"),
			},
		]);

		// The desktop authenticates with a bearer token: its stamped command commits unstamped.
		const target = { clockInOperationId: stamped.operationId };
		const bearer = clockOutCommand(target, {
			version: 3,
			position,
			occurredAt: now.add({ minutes: 2 }).toString(),
		});
		const closed = await submit(bearer, { authorization: "Bearer desktop-token" });
		expect(closed.status).toBe(201);
		expect(await stamps()).toHaveLength(1);
	});

	it("records version 4 vehicle use from a bearer client and replays only the identical resend (#1122)", async () => {
		const vehicleId = "f5000000-0000-4000-8000-000000000001";
		await admin.query(
			"insert into vehicle_use_setting (organization_id, enabled) values ($1, true)",
			[ids.organization],
		);
		await admin.query(
			`insert into vehicle_use_assignment (organization_id, assignment_type, priority, mode, created_by)
			 values ($1, 'organization', 0, 'expected', $2)`,
			[ids.organization, ids.requesterUser],
		);
		await admin.query(
			`insert into organization_vehicle (id, organization_id, name, licence_plate)
			 values ($1, $2, 'Van', 'M-VW 1')`,
			[vehicleId, ids.organization],
		);
		const bearer = { authorization: "Bearer desktop-token" };
		const start = clockInCommand({
			version: 4,
			vehicleUse: { vehicle: { kind: "organization", vehicleId }, startKm: 12_000 },
		});
		const close = clockOutCommand(
			{ clockInOperationId: start.operationId },
			{ version: 4, occurredAt: now.add({ hours: 1 }).toString(), vehicleUse: { endKm: 12_085 } },
		);
		expect((await submit(start, bearer)).status).toBe(201);
		harness.now = now.add({ hours: 1 });
		const closed = await submit(close, bearer);
		expect(closed.status).toBe(201);
		expect(await receipt(close.operationId)).toMatchObject({ command_version: 4, command: close });
		const vehicleColumns = async () =>
			(
				await admin.query(
					`select p.vehicle_id, p.odometer_start_km, p.odometer_end_km, p.driven_distance_km,
					        w.odometer_end_km as record_end_km, w.driven_distance_km as record_distance_km
					   from work_period p join time_record_work w on w.record_id = p.canonical_record_id
					  where p.clock_in_id = $1`,
					[start.operationId],
				)
			).rows;
		expect(await vehicleColumns()).toEqual([
			{
				vehicle_id: vehicleId,
				odometer_start_km: 12_000,
				odometer_end_km: 12_085,
				driven_distance_km: 85,
				record_end_km: 12_085,
				record_distance_km: 85,
			},
		]);

		const before = await snapshot();
		// Post-commit advice is absent on replay; the receipt is the same.
		expect(await submit(close, bearer)).toEqual({
			status: 200,
			body: { outcome: "replayed", operationId: close.operationId, receipt: closed.body.receipt },
		});
		// Other readings under the committed identity are another command.
		expect((await submit({ ...close, vehicleUse: { endKm: 12_090 } }, bearer)).body.code).toBe(
			"collision",
		);
		expect(await snapshot()).toEqual(before);
	});

	it("records vehicle use from the exact version 4 commands the desktop freezes (#1124)", async () => {
		const fixture = (name: string): Command =>
			JSON.parse(
				readFileSync(
					new URL(
						`../../../../../../desktop/src-tauri/tests/clock-core/fixtures/${name}`,
						import.meta.url,
					),
					"utf8",
				),
			);
		const startCommand = fixture("desktop-v4-clock-in.json");
		const vehicleId = (startCommand.vehicleUse as { vehicle: { vehicleId: string } }).vehicle
			.vehicleId;
		await admin.query(
			"insert into vehicle_use_setting (organization_id, enabled) values ($1, true)",
			[ids.organization],
		);
		await admin.query(
			`insert into vehicle_use_assignment (organization_id, assignment_type, priority, mode, created_by)
			 values ($1, 'organization', 0, 'asked', $2)`,
			[ids.organization, ids.requesterUser],
		);
		await admin.query(
			`insert into organization_vehicle (id, organization_id, name, licence_plate)
			 values ($1, $2, 'Desktop van', 'M-DT 4')`,
			[vehicleId, ids.organization],
		);
		const bearer = { authorization: "Bearer desktop-token" };
		const start: Command = {
			...startCommand,
			operationId: randomUUID(),
			context: context(),
			occurredAt: now.toString({ fractionalSecondDigits: 3 }),
		};
		const close: Command = {
			...fixture("desktop-v4-clock-out.json"),
			operationId: randomUUID(),
			context: context(),
			occurredAt: now.add({ hours: 1 }).toString({ fractionalSecondDigits: 3 }),
			target: { clockInOperationId: start.operationId },
		};

		expect((await submit(start, bearer)).status).toBe(201);
		harness.now = now.add({ hours: 1 });
		expect((await submit(close, bearer)).status).toBe(201);

		expect(await receipt(close.operationId)).toMatchObject({ command_version: 4, command: close });
		const { rows } = await admin.query(
			`select vehicle_kind, vehicle_id, odometer_start_km, odometer_end_km, driven_distance_km
			   from work_period where clock_in_id = $1`,
			[start.operationId],
		);
		expect(rows).toEqual([
			{
				vehicle_kind: "organization",
				vehicle_id: vehicleId,
				odometer_start_km: 12_000,
				odometer_end_km: 12_085,
				driven_distance_km: 85,
			},
		]);
	});

	it("treats a changed command under a committed identity as a collision", async () => {
		const command = clockInCommand();
		await submit(command);
		const before = await snapshot();

		for (const changed of [
			{ ...command, workLocationType: "office" },
			{ ...command, occurredAt: now.add({ seconds: 1 }).toString() },
			{ ...command, admission: "delayed" },
			// Same identity under the other kind.
			clockOutCommand({ workPeriodId: randomUUID() }, { operationId: command.operationId }),
		]) {
			expect(await submit(changed)).toEqual({
				status: 409,
				body: { outcome: "rejected", operationId: command.operationId, code: "collision" },
			});
		}
		expect(await snapshot()).toEqual(before);
	});

	it("closes the work created by the named clock-in operation through the completed-work operation", async () => {
		const start = clockInCommand();
		await submit(start);
		harness.now = now.add({ hours: 8, seconds: 40 });
		const close = clockOutCommand(
			{ clockInOperationId: start.operationId },
			{
				occurredAt: harness.now.toString(),
				project: { kind: "replace", id: ids.projectA },
			},
		);

		const executed = await submit(close);

		expect(executed.status).toBe(201);
		expect(executed.body).toMatchObject({
			outcome: "executed",
			receipt: {
				kind: "close_active_work",
				result: {
					operationId: close.operationId,
					clockInEntryId: start.operationId,
					clockOutEntryId: close.operationId,
					segment: {
						startAt: "2026-09-20T10:00:00Z",
						endAt: "2026-09-20T18:00:40Z",
						durationMinutes: 481,
						startUtcOffsetMinutes: 120,
						endUtcOffsetMinutes: 120,
						endTimezone: "Europe/Berlin",
					},
					attribution: { projectId: ids.projectA, workLocationType: "home" },
					revisions: { workPeriod: { source: 0, result: 1 } },
					approvalState: "approved",
				},
			},
		});
		expect(await period(start.operationId)).toMatchObject({
			is_active: false,
			end_time: new Date("2026-09-20T18:00:40Z"),
			duration_minutes: 481,
			clock_out_id: close.operationId,
			canonical_record_id: expect.any(String),
			graph_revision: 1,
		});
		expect(await receipt(close.operationId)).toMatchObject({
			kind: "close_active_work",
			writer: "direct_http",
			command_version: 2,
			command: close,
		});
		const { rows: entry } = await admin.query(
			"select device_info, previous_entry_id from time_entry where id = $1",
			[close.operationId],
		);
		expect(only(entry)).toEqual({ device_info: "api", previous_entry_id: start.operationId });

		// Replay is independent of the server clock and of the current active state.
		harness.now = now.add(days(9));
		const before = await snapshot();
		expect(await submit(close)).toEqual({
			status: 200,
			body: { outcome: "replayed", operationId: close.operationId, receipt: executed.body.receipt },
		});
		expect(await snapshot()).toEqual(before);
	});

	it("never routes a clock-out to approval, even under a same-day-only change policy", async () => {
		await strictChangePolicyWithApprover();
		const start = clockInCommand();
		await submit(start);
		harness.now = now.add({ hours: 8 });
		const close = clockOutCommand(
			{ clockInOperationId: start.operationId },
			{ occurredAt: harness.now.toString() },
		);

		const executed = await submit(close);

		expect(executed.status).toBe(201);
		expect(executed.body.receipt.result).toMatchObject({
			approvalState: "approved",
			approval: { participation: "none" },
		});
		expect(await approvalOf(start.operationId)).toEqual({
			approval_status: "approved",
			pending_changes: null,
		});
		expect((await snapshot()).approval_requests).toBeNull();
		expect(harness.notifications).toEqual([]);
	});

	it("keeps current attribution eligibility checks and writes nothing when they fail", async () => {
		const start = clockInCommand();
		await submit(start);
		const before = await snapshot();

		const outcome = await submit(
			clockOutCommand(
				{ clockInOperationId: start.operationId },
				{ project: { kind: "replace", id: ids.projectB } },
			),
		);

		expect(outcome).toMatchObject({
			status: 422,
			body: { outcome: "rejected", code: "attribution_not_allowed", field: "projectId" },
		});
		expect(await snapshot()).toEqual(before);
		expect((await lookup(outcome.body.operationId)).body.outcome).toBe("not_committed");
	});

	it("never closes a different active period than the one the command targets", async () => {
		const first = clockInCommand();
		await submit(first);
		harness.now = now.add({ hours: 1 });
		await submit(
			clockOutCommand(
				{ clockInOperationId: first.operationId },
				{ occurredAt: harness.now.toString() },
			),
		);
		harness.now = now.add({ hours: 2 });
		const second = clockInCommand({ occurredAt: harness.now.toString() });
		await submit(second);
		const before = await snapshot();

		const stale = await submit(
			clockOutCommand(
				{ clockInOperationId: first.operationId },
				{ occurredAt: harness.now.toString() },
			),
		);
		const byPeriod = await submit(
			clockOutCommand(
				{ workPeriodId: (await period(first.operationId)).id },
				{ occurredAt: harness.now.toString() },
			),
		);
		const unknown = await submit(
			clockOutCommand({ clockInOperationId: randomUUID() }, { occurredAt: harness.now.toString() }),
		);

		expect([stale.status, stale.body.code]).toEqual([409, "target_not_active"]);
		expect([byPeriod.status, byPeriod.body.code]).toEqual([409, "target_not_active"]);
		expect([unknown.status, unknown.body.code]).toEqual([409, "target_unknown"]);
		expect(await snapshot()).toEqual(before);
		expect((await period(second.operationId)).is_active).toBe(true);
	});

	it("admits immediate and delayed commands only inside their elapsed-age windows", async () => {
		const before = await snapshot();
		const rejected = [
			clockInCommand({ occurredAt: now.subtract({ minutes: 5, milliseconds: 1 }).toString() }),
			clockInCommand({ occurredAt: now.add({ minutes: 5, milliseconds: 1 }).toString() }),
			clockInCommand({
				admission: "delayed",
				occurredAt: now.subtract({ hours: 7 * 24, milliseconds: 1 }).toString(),
			}),
			clockInCommand({
				admission: "delayed",
				occurredAt: now.add({ minutes: 5, milliseconds: 1 }).toString(),
			}),
		];
		const outcomes = [];
		for (const command of rejected) outcomes.push(await submit(command));
		expect(outcomes.map(({ status, body }) => [status, body.code, body.reason])).toEqual([
			[422, "admission_window", "too_old"],
			[422, "admission_window", "in_future"],
			[422, "admission_window", "too_old"],
			[422, "admission_window", "in_future"],
		]);
		expect(await snapshot()).toEqual(before);
		// Rejected uncommitted identities stay recoverable: nothing committed.
		expect((await lookup(rejected[0]!.operationId)).body.outcome).toBe("not_committed");

		const delayedStart = clockInCommand({
			admission: "delayed",
			occurredAt: now.subtract(days(7)).toString(),
		});
		expect((await submit(delayedStart)).status).toBe(201);
		const delayedClose = clockOutCommand(
			{ clockInOperationId: delayedStart.operationId },
			{ admission: "delayed", occurredAt: now.subtract(days(7)).add({ hours: 4 }).toString() },
		);
		expect((await submit(delayedClose)).status).toBe(201);
		expect(await period(delayedStart.operationId)).toMatchObject({
			start_time: new Date("2026-09-13T10:00:00Z"),
			end_time: new Date("2026-09-13T14:00:00Z"),
			duration_minutes: 240,
		});
		// The same instant sent as immediate is outside the immediate window.
		const immediate = await submit(
			clockInCommand({ occurredAt: now.subtract(days(6)).toString() }),
		);
		expect([immediate.status, immediate.body.reason]).toEqual([422, "too_old"]);
	});

	it("refuses delayed starts that overlap existing work and allows adjacency", async () => {
		const start = clockInCommand({
			admission: "delayed",
			occurredAt: now.subtract(days(2)).toString(),
		});
		await submit(start);
		await submit(
			clockOutCommand(
				{ clockInOperationId: start.operationId },
				{ admission: "delayed", occurredAt: now.subtract(days(2)).add({ hours: 4 }).toString() },
			),
		);
		const before = await snapshot();

		const overlapping = await submit(
			clockInCommand({
				admission: "delayed",
				occurredAt: now.subtract(days(2)).add({ hours: 3, minutes: 59 }).toString(),
			}),
		);
		expect([overlapping.status, overlapping.body.code]).toEqual([409, "occupancy_conflict"]);
		expect(await snapshot()).toEqual(before);

		const adjacent = await submit(
			clockInCommand({
				admission: "delayed",
				occurredAt: now.subtract(days(2)).add({ hours: 4 }).toString(),
			}),
		);
		expect(adjacent.status).toBe(201);

		const whileActive = await submit(clockInCommand());
		expect([whileActive.status, whileActive.body.code]).toEqual([409, "already_clocked_in"]);
	});

	it("rejects commands whose captured context disagrees with server-derived authority", async () => {
		const before = await snapshot();
		const cases: [Record<string, unknown>, string[]][] = [
			[{ organizationId: ids.otherOrganization }, ["organizationId"]],
			[{ employeeId: ids.peer }, ["employeeId"]],
			[{ userId: ids.peerUser }, ["userId"]],
			[{ server: "https://other.t275.test" }, ["server"]],
		];
		for (const [overrides, fields] of cases) {
			const outcome = await submit(clockInCommand({ context: context(overrides) }));
			expect(outcome.status).toBe(409);
			expect(outcome.body).toMatchObject({ code: "context_mismatch", fields });
		}
		// Switching the active organization never resubmits into the new one.
		actAs(ids.requesterUser, ids.otherOrganization);
		const switched = await submit(clockInCommand());
		expect(switched.status).toBe(403);
		expect(switched.body.code).toBe("access_denied");
		actAs(ids.requesterUser);
		harness.server = null;
		expect((await submit(clockInCommand())).body.fields).toEqual(["server"]);
		expect(await snapshot()).toEqual(before);
	});

	it("keeps fresh submission gated off without adoption but replays committed receipts in every mode", async () => {
		const committed = clockInCommand();
		await submit(committed);
		await setAdmission("inactive");
		const before = await snapshot();

		expect((await submit(committed)).status).toBe(200);
		const fresh = await submit(
			clockOutCommand(
				{ clockInOperationId: committed.operationId },
				{ occurredAt: now.toString() },
			),
		);
		expect([fresh.status, fresh.body.code]).toEqual([409, "not_adopted"]);
		await admin.query("delete from time_entry_append_control where organization_id = $1", [
			ids.organization,
		]);
		const start = clockInCommand({ operationId: randomUUID() });
		expect((await submit(start)).body.code).toBe("not_adopted");
		expect(await snapshot()).toEqual(before);
		expect((await lookup(start.operationId)).body.outcome).toBe("not_committed");
	});

	it("looks up outcomes without creating work, scoped to the authenticated employee", async () => {
		const command = clockInCommand();
		const executed = await submit(command);
		const unknownId = randomUUID();
		const before = await snapshot();

		expect(await lookup(command.operationId)).toEqual({
			status: 200,
			body: {
				outcome: "committed",
				operationId: command.operationId,
				receipt: executed.body.receipt,
				command,
				evidence: "standing",
			},
		});
		expect((await lookup(unknownId)).body).toEqual({
			outcome: "not_committed",
			operationId: unknownId,
		});
		// Another employee learns nothing about this receipt.
		actAs(ids.peerUser);
		expect((await lookup(command.operationId)).body).toEqual({
			outcome: "conflict",
			operationId: command.operationId,
		});
		expect(await snapshot()).toEqual(before);

		// Later changes to the work do not unmake the commit, but are reported.
		actAs(ids.requesterUser);
		await admin.query("update work_period set deleted_at = now() where clock_in_id = $1", [
			command.operationId,
		]);
		expect((await lookup(command.operationId)).body).toMatchObject({
			outcome: "committed",
			evidence: "changed",
		});
		// A resend of a command whose evidence changed keeps the conflict behavior.
		expect((await submit(command)).body.code).toBe("collision");
		harness.userId = null;
		expect((await lookup(command.operationId)).status).toBe(401);
	});

	it("serializes concurrent identical submissions into one execution and one replay", async () => {
		const command = clockInCommand();
		const outcomes = await Promise.all([submit(command), submit(command)]);
		expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 201]);
		const { rows } = await admin.query(
			"select count(*)::int as receipts from completed_work_operation where organization_id = $1",
			[ids.organization],
		);
		expect(only(rows)).toEqual({ receipts: 1 });
	});

	it("returns the committed clock-out to a retry whose target went stale in a race", async () => {
		const start = clockInCommand();
		await submit(start);
		harness.now = now.add({ hours: 2 });
		const close = clockOutCommand(
			{ clockInOperationId: start.operationId },
			// Its project's eligibility is the preflight read the hook precedes.
			{ occurredAt: harness.now.toString(), project: { kind: "replace", id: ids.projectA } },
		);
		let first: Awaited<ReturnType<typeof submit>> | undefined;
		// The identical request commits after this retry's replay check, so the
		// retry's preflight finds its target already closed.
		harness.beforeFreshPreflight = async () => {
			first = await submit(close);
		};

		const retry = await submit(close);

		expect(first?.status).toBe(201);
		expect(retry).toEqual({
			status: 200,
			body: { outcome: "replayed", operationId: close.operationId, receipt: first?.body.receipt },
		});
		const { rows } = await admin.query(
			"select count(*)::int as receipts from completed_work_operation where id = $1",
			[close.operationId],
		);
		expect(only(rows)).toEqual({ receipts: 1 });
	});

	it("serializes concurrent identical clock-outs into one closure", async () => {
		const start = clockInCommand();
		await submit(start);
		harness.now = now.add({ hours: 2 });
		const close = clockOutCommand(
			{ clockInOperationId: start.operationId },
			{ occurredAt: harness.now.toString() },
		);
		const outcomes = await Promise.all([submit(close), submit(close), submit(close)]);
		expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
		for (const { body } of outcomes) expect(body.receipt).toEqual(outcomes[0]?.body.receipt);
		const { rows } = await admin.query(
			`select count(*)::int as receipts, count(distinct wp.clock_out_id)::int as closures
			 from completed_work_operation r join work_period wp on wp.id = r.work_period_id
			 where r.id = $1`,
			[close.operationId],
		);
		expect(only(rows)).toEqual({ receipts: 1, closures: 1 });
	});

	it("deletes start receipts with the organization's time history", async () => {
		await submit(clockInCommand());
		await clearOrganizationTimeData(ids.organization);
		expect((await snapshot()).receipts).toBeNull();
	});

	it("recovers a committed legacy action id beyond the seven-day replay window", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date("2026-09-20T10:00:00Z"));
			const actionId = randomUUID();
			const body = {
				id: actionId,
				type: "clock_in",
				timestamp: "2026-09-20T10:00:00.000Z",
				browserTimezone: "UTC",
				utcOffsetMinutes: 0,
				replay: true,
			};
			const post = async () => {
				const response = await legacyRoute.POST(
					new Request(`${server}/api/time-entries`, {
						method: "POST",
						body: JSON.stringify(body),
					}) as never,
				);
				return { status: response.status, body: await response.json() };
			};
			// Committed before adoption: adopted organizations refuse fresh legacy
			// writes (#327) but still answer committed ones.
			await setAdmission("inactive");
			const committed = await post();
			expect(committed.status).toBe(201);
			await setAdmission("active");
			const before = await snapshot();

			vi.setSystemTime(new Date("2026-09-28T10:00:00Z"));
			const recovered = await post();

			expect(recovered).toEqual(committed);
			expect(await snapshot()).toEqual(before);
		} finally {
			vi.useRealTimers();
		}
	});

	it("commits and recovers commands in the exact shape the desktop freezes (#280)", async () => {
		// Keys and value formats come from the desktop's pinned wire fixtures. Only the
		// identities, context and instants belong to this test.
		const desktop = (name: string): Command =>
			JSON.parse(
				readFileSync(
					new URL(
						`../../../../../../desktop/src-tauri/tests/clock-core/fixtures/${name}`,
						import.meta.url,
					),
					"utf8",
				),
			);
		// Captured offline two days ago, with millisecond UTC instants as the desktop sends them.
		const startedAt = now.subtract(days(2));
		const start: Command = {
			...desktop("desktop-v2-clock-in.json"),
			operationId: randomUUID(),
			context: context(),
			occurredAt: startedAt.toString({ fractionalSecondDigits: 3 }),
		};
		const close: Command = {
			...desktop("desktop-v2-clock-out.json"),
			operationId: randomUUID(),
			context: context(),
			occurredAt: startedAt.add({ hours: 8 }).toString({ fractionalSecondDigits: 3 }),
			target: { clockInOperationId: start.operationId },
		};

		// A send whose response was lost is looked up before it is resent.
		expect((await lookup(start.operationId)).body).toEqual({
			outcome: "not_committed",
			operationId: start.operationId,
		});
		const executed = await submit(start);
		expect(executed.status).toBe(201);
		expect((await lookup(start.operationId)).body).toMatchObject({
			outcome: "committed",
			command: start,
			evidence: "standing",
		});
		const before = await snapshot();
		expect(await submit(start)).toEqual({
			status: 200,
			body: { ...executed.body, outcome: "replayed" },
		});
		expect(await snapshot()).toEqual(before);

		// The queued clock-out closes exactly the work its clock-in created.
		const closed = await submit(close);
		expect(closed.status).toBe(201);
		expect(closed.body.receipt.result.segment).toMatchObject({
			startAt: "2026-09-18T10:00:00Z",
			endAt: "2026-09-18T18:00:00Z",
			durationMinutes: 480,
			endTimezone: "Europe/Berlin",
		});
		expect(await period(start.operationId)).toMatchObject({
			is_active: false,
			clock_out_id: close.operationId,
		});
		expect(await receipt(close.operationId)).toMatchObject({ command: close });
	});

	describe("project tasks on frozen clock-outs (#875)", () => {
		const tasks = {
			open: "f5000000-0000-4000-8000-000000000001",
			done: "f5000000-0000-4000-8000-000000000002",
			otherProject: "f5000000-0000-4000-8000-000000000003",
			otherOrganization: "f5000000-0000-4000-8000-000000000004",
			otherOrganizationProject: "f5000000-0000-4000-8000-000000000005",
		} as const;

		beforeEach(async () => {
			await admin.query(
				`insert into project (id, organization_id, name, status, is_active, created_by, updated_at)
				 values ($1, $2, 'Other org project', 'active', true, $3, now())`,
				[tasks.otherOrganizationProject, ids.otherOrganization, ids.requesterUser],
			);
			await admin.query(
				`insert into project_task
				 (id, organization_id, project_id, name, state, done_at, done_by, created_by, updated_at) values
				 ($1, $5, $7, 'Design', 'open', null, null, $9, now()),
				 ($2, $5, $7, 'Shipped', 'done', now(), $9, $9, now()),
				 ($3, $5, $8, 'Elsewhere', 'open', null, null, $9, now()),
				 ($4, $6, $10, 'Foreign', 'open', null, null, $9, now())`,
				[
					tasks.open,
					tasks.done,
					tasks.otherProject,
					tasks.otherOrganization,
					ids.organization,
					ids.otherOrganization,
					ids.projectA,
					ids.projectB,
					ids.requesterUser,
					tasks.otherOrganizationProject,
				],
			);
		});

		async function bookedTask(clockInId: string) {
			const { rows } = await admin.query<{ period: string | null; allocation: string | null }>(
				`select wp.task_id as period, a.task_id as allocation
				 from work_period wp
				 left join time_record_allocation a
				   on a.record_id = wp.canonical_record_id and a.organization_id = wp.organization_id
				  and a.allocation_kind = 'project'
				 where wp.clock_in_id = $1`,
				[clockInId],
			);
			return only(rows);
		}

		it("stores the named task on the booking and replays the frozen bytes", async () => {
			const start = clockInCommand();
			await submit(start);
			harness.now = now.add({ hours: 2 });
			const close = clockOutCommand(
				{ clockInOperationId: start.operationId },
				{
					occurredAt: harness.now.toString(),
					project: { kind: "replace", id: ids.projectA },
					task: { kind: "replace", id: tasks.open },
				},
			);

			const executed = await submit(close);

			expect(executed.status).toBe(201);
			expect(executed.body.receipt.result.attribution).toMatchObject({
				projectId: ids.projectA,
				taskId: tasks.open,
			});
			expect(await bookedTask(start.operationId)).toEqual({
				period: tasks.open,
				allocation: tasks.open,
			});
			expect(await receipt(close.operationId)).toMatchObject({ command: close });

			// Marking the task done afterwards never undoes a committed command.
			await admin.query(
				"update project_task set state = 'done', done_at = now(), done_by = $2 where id = $1",
				[tasks.open, ids.requesterUser],
			);
			const before = await snapshot();
			expect(await submit(close)).toEqual({
				status: 200,
				body: {
					outcome: "replayed",
					operationId: close.operationId,
					receipt: executed.body.receipt,
				},
			});
			expect(await snapshot()).toEqual(before);
		});

		it("books no task for a clock-out that names none", async () => {
			const start = clockInCommand();
			await submit(start);
			harness.now = now.add({ hours: 1 });
			const closed = await submit(
				clockOutCommand(
					{ clockInOperationId: start.operationId },
					{ occurredAt: harness.now.toString(), project: { kind: "replace", id: ids.projectA } },
				),
			);

			expect(closed.status).toBe(201);
			expect(closed.body.receipt.result.attribution).not.toHaveProperty("taskId");
			expect(await bookedTask(start.operationId)).toEqual({ period: null, allocation: null });
		});

		// A frozen command is replayed after the moment of choice (#884, Projects ADR 0002).
		it("accepts a clock-out without a task on a project that requires one", async () => {
			await admin.query("update project set requires_task = true where id = $1", [ids.projectA]);
			const start = clockInCommand();
			await submit(start);
			harness.now = now.add({ hours: 1 });
			const closed = await submit(
				clockOutCommand(
					{ clockInOperationId: start.operationId },
					{ occurredAt: harness.now.toString(), project: { kind: "replace", id: ids.projectA } },
				),
			);

			expect(closed.status).toBe(201);
			expect(await bookedTask(start.operationId)).toEqual({ period: null, allocation: null });
			// Accepted and marked as missing a task, in both records and the receipt (#1295).
			const { rows } = await admin.query<{ period: boolean; allocation: boolean }>(
				`select wp.missing_task as period, a.missing_task as allocation
				 from work_period wp
				 join time_record_allocation a
				   on a.record_id = wp.canonical_record_id and a.organization_id = wp.organization_id
				  and a.allocation_kind = 'project'
				 where wp.clock_in_id = $1`,
				[start.operationId],
			);
			expect(rows).toEqual([{ period: true, allocation: true }]);
			expect(closed.body.receipt.result.attribution).toMatchObject({ missingTask: true });
		});

		it("books the task of a clock-out in the exact shape the desktop freezes (#882)", async () => {
			// Keys and value formats come from the desktop's pinned wire fixture. Only the
			// identities, context and instants belong to this test.
			const desktop: Command = JSON.parse(
				readFileSync(
					new URL(
						"../../../../../../desktop/src-tauri/tests/clock-core/fixtures/desktop-v2-clock-out-task.json",
						import.meta.url,
					),
					"utf8",
				),
			);
			const start = clockInCommand();
			await submit(start);
			harness.now = now.add({ hours: 2 });
			const close: Command = {
				...desktop,
				operationId: randomUUID(),
				context: context(),
				occurredAt: harness.now.toString({ fractionalSecondDigits: 3 }),
				target: { clockInOperationId: start.operationId },
				project: { ...(desktop.project as object), id: ids.projectA },
				task: { ...(desktop.task as object), id: tasks.open },
			};

			const executed = await submit(close);

			expect(executed.status).toBe(201);
			expect(await bookedTask(start.operationId)).toEqual({
				period: tasks.open,
				allocation: tasks.open,
			});
			expect(await receipt(close.operationId)).toMatchObject({ command: close });
		});

		it.each([
			["a done task", tasks.done, "task_done"],
			["another project's task", tasks.otherProject, "task_other_project"],
			["another organization's task", tasks.otherOrganization, "task_not_found"],
			["an unknown task", "f5000000-0000-4000-8000-0000000000ff", "task_not_found"],
		])("refuses %s with the stable reason and writes nothing", async (_label, taskId, reason) => {
			const start = clockInCommand();
			await submit(start);
			const before = await snapshot();

			const outcome = await submit(
				clockOutCommand(
					{ clockInOperationId: start.operationId },
					{
						project: { kind: "replace", id: ids.projectA },
						task: { kind: "replace", id: taskId },
					},
				),
			);

			expect(outcome).toEqual({
				status: 422,
				body: {
					outcome: "rejected",
					operationId: outcome.body.operationId,
					code: "attribution_not_allowed",
					field: "taskId",
					reason,
				},
			});
			expect(await snapshot()).toEqual(before);
			expect((await lookup(outcome.body.operationId)).body.outcome).toBe("not_committed");
		});

		it("refuses a task frozen offline that was done before the command arrived", async () => {
			const start = clockInCommand();
			await submit(start);
			harness.now = now.add({ hours: 3 });
			// Frozen while the task was open; it is done by the time the queue drains.
			const close = clockOutCommand(
				{ clockInOperationId: start.operationId },
				{
					admission: "delayed",
					occurredAt: now.add({ hours: 2 }).toString(),
					project: { kind: "replace", id: ids.projectA },
					task: { kind: "replace", id: tasks.open },
				},
			);
			await admin.query(
				"update project_task set state = 'done', done_at = now(), done_by = $2 where id = $1",
				[tasks.open, ids.requesterUser],
			);
			const before = await snapshot();

			expect(await submit(close)).toMatchObject({
				status: 422,
				body: { code: "attribution_not_allowed", field: "taskId", reason: "task_done" },
			});
			expect(await snapshot()).toEqual(before);
		});
	});

	describe("desktop idle breaks (#281)", () => {
		/** The process-relative monotonic reading that agrees with the instant. */
		const monotonicMs = (instant: Instant) =>
			Number(instant.epochMilliseconds - now.subtract(days(1)).epochMilliseconds);
		const utc = (instant: Instant) => instant.toString({ fractionalSecondDigits: 3 });
		const idleStart = now.add({ hours: 2, seconds: 5, milliseconds: 123 });
		const detectedReturn = now.add({ hours: 2, minutes: 30, milliseconds: 456 });

		function breakCommand(
			target: Record<string, string>,
			options: {
				lastActivity?: Instant;
				returned?: Instant;
				confirmed?: Instant;
				startZone?: string;
				returnZone?: string;
				overrides?: Record<string, unknown>;
			} = {},
		): Command {
			const lastActivity = options.lastActivity ?? idleStart;
			const returned = options.returned ?? detectedReturn;
			const confirmed = options.confirmed ?? returned.add({ minutes: 5 });
			const idleDetected = lastActivity.add({ minutes: 5 });
			const startZone = options.startZone ?? "Europe/Lisbon";
			const returnZone = options.returnZone ?? "Europe/Berlin";
			return {
				version: 2,
				operationId: randomUUID(),
				kind: "break",
				admission: "delayed",
				occurredAt: utc(returned),
				timezone: returnZone,
				context: context(),
				target,
				workLocationType: "office",
				breakStart: { at: utc(lastActivity), timezone: startZone },
				observations: {
					lastActivity: { utc: utc(lastActivity), monotonicMs: monotonicMs(lastActivity) },
					idleDetected: {
						utc: utc(idleDetected),
						monotonicMs: monotonicMs(idleDetected),
						timezone: startZone,
					},
					returnDetected: {
						utc: utc(returned),
						monotonicMs: monotonicMs(returned),
						timezone: returnZone,
					},
					confirmed: { utc: utc(confirmed), monotonicMs: monotonicMs(confirmed) },
				},
				...options.overrides,
			};
		}

		/** Clocked in at `now`; the employee confirms the break after `detectedReturn`. */
		async function startWork() {
			const start = clockInCommand();
			expect((await submit(start)).status).toBe(201);
			harness.now = detectedReturn.add({ minutes: 5, seconds: 2 });
			return start;
		}

		async function entry(id: string) {
			const { rows } = await admin.query(
				`select type, timestamp, utc_offset_minutes, timezone, previous_entry_id, device_info
				 from time_entry where id = $1`,
				[id],
			);
			return only(rows);
		}

		it("closes at the idle start and resumes at the detected return in one committed operation", async () => {
			const start = await startWork();
			const command = breakCommand({ clockInOperationId: start.operationId });

			const executed = await submit(command);

			expect(executed.status).toBe(201);
			const { result } = executed.body.receipt;
			expect(executed.body).toMatchObject({
				outcome: "executed",
				operationId: command.operationId,
				receipt: { kind: "close_resume_work" },
			});
			expect(result).toMatchObject({
				version: 1,
				operationId: command.operationId,
				owner: { employeeId: ids.requester },
				actor: { kind: "human", userId: ids.requesterUser },
				close: {
					operationId: command.operationId,
					clockInEntryId: start.operationId,
					segment: {
						startAt: "2026-09-20T10:00:00Z",
						// The estimated idle start, not the confirmation.
						endAt: "2026-09-20T12:00:05.123Z",
						durationMinutes: 120,
						startUtcOffsetMinutes: 120,
						// The zone observed when idleness was detected.
						endUtcOffsetMinutes: 60,
						endTimezone: "Europe/Lisbon",
						endTimezoneSource: "browser",
					},
					approvalState: "approved",
					approval: { participation: "none" },
				},
				resume: {
					operationId: command.operationId,
					clockInEntryId: command.operationId,
					// The detected return, not the later confirmation.
					start: {
						at: "2026-09-20T12:30:00.456Z",
						utcOffsetMinutes: 120,
						timezone: "Europe/Berlin",
						timezoneSource: "browser",
					},
					attribution: { workLocationType: "office" },
				},
			});
			const closed = await period(start.operationId);
			expect(closed).toMatchObject({
				id: result.close.workPeriodId,
				is_active: false,
				end_time: new Date("2026-09-20T12:00:05.123Z"),
				duration_minutes: 120,
				clock_out_id: result.close.clockOutEntryId,
				graph_revision: 1,
			});
			expect(await period(command.operationId)).toMatchObject({
				id: result.resume.workPeriodId,
				is_active: true,
				start_time: new Date("2026-09-20T12:30:00.456Z"),
				end_time: null,
				work_location_type: "office",
			});
			// Both entries follow the exact predecessor in one append progression.
			expect(await entry(result.close.clockOutEntryId)).toEqual({
				type: "clock_out",
				timestamp: new Date("2026-09-20T12:00:05.123Z"),
				utc_offset_minutes: 60,
				timezone: "Europe/Lisbon",
				previous_entry_id: start.operationId,
				device_info: "api",
			});
			expect(await entry(command.operationId)).toEqual({
				type: "clock_in",
				timestamp: new Date("2026-09-20T12:30:00.456Z"),
				utc_offset_minutes: 120,
				timezone: "Europe/Berlin",
				previous_entry_id: result.close.clockOutEntryId,
				device_info: "api",
			});
			const { rows: positions } = await admin.query(
				"select tip_entry_id, version, last_operation from time_entry_append_position where employee_id = $1",
				[ids.requester],
			);
			expect(only(positions)).toEqual({
				tip_entry_id: command.operationId,
				version: 3,
				last_operation: "live_clock_in",
			});
			expect(await receipt(command.operationId)).toMatchObject({
				kind: "close_resume_work",
				writer: "direct_http",
				command_version: 2,
				command,
				append_admission: "append",
				actor_user_id: ids.requesterUser,
				work_period_id: closed.id,
			});
			expect((await snapshot()).balances).toEqual([
				expect.objectContaining({ is_dirty: true, dirty_from_date: "2026-09-20" }),
			]);

			// Exact replay, also after the admission window, writes nothing and
			// returns the original receipt without post-commit advice.
			const before = await snapshot();
			harness.now = now.add(days(9));
			expect(await submit(command)).toEqual({
				status: 200,
				body: {
					outcome: "replayed",
					operationId: command.operationId,
					receipt: executed.body.receipt,
				},
			});
			expect(await snapshot()).toEqual(before);
			expect((await lookup(command.operationId)).body).toMatchObject({
				outcome: "committed",
				receipt: executed.body.receipt,
				command,
				evidence: "standing",
			});
			// A changed break under the committed identity is a collision.
			const changed = breakCommand(
				{ clockInOperationId: start.operationId },
				{ confirmed: detectedReturn.add({ minutes: 6 }) },
			);
			expect((await submit({ ...changed, operationId: command.operationId })).body.code).toBe(
				"collision",
			);
			expect(await snapshot()).toEqual(before);

			// A later clock-out binds the resumed work through the break's identity.
			harness.now = detectedReturn.add({ hours: 1 });
			const close = clockOutCommand(
				{ clockInOperationId: command.operationId },
				{ occurredAt: harness.now.toString() },
			);
			expect((await submit(close)).status).toBe(201);
			expect(await period(command.operationId)).toMatchObject({
				is_active: false,
				clock_out_id: close.operationId,
			});
			// The break's work changed after it committed, which lookup reports.
			await admin.query("update work_period set deleted_at = now() where clock_in_id = $1", [
				command.operationId,
			]);
			expect((await lookup(command.operationId)).body.evidence).toBe("changed");
			await clearOrganizationTimeData(ids.organization);
			expect((await snapshot()).receipts).toBeNull();
		});

		it("commits nothing when any stage fails, then executes and replays the exact resend", async () => {
			const start = await startWork();
			const command = breakCommand({ clockInOperationId: start.operationId });
			const before = await snapshot();
			await admin.query(
				`create function t281_fail() returns trigger language plpgsql as $$
				 begin raise exception 't281 injected failure'; end $$`,
			);
			// Every write of the close, the resume and their shared evidence, in order.
			const stages: [stage: string, event: string, table: string, when?: string][] = [
				["canonical record", "insert", "time_record"],
				["canonical work detail", "insert", "time_record_work"],
				["close entry", "insert", "time_entry", "new.type = 'clock_out'"],
				[
					"close append position",
					"update",
					"time_entry_append_position",
					"new.last_operation = 'live_clock_out'",
				],
				["closed period", "update", "work_period"],
				["work-balance intent", "insert", "employee_work_balance"],
				["resume entry", "insert", "time_entry", "new.type = 'clock_in'"],
				[
					"resume append position",
					"update",
					"time_entry_append_position",
					"new.last_operation = 'live_clock_in'",
				],
				["resumed period", "insert", "work_period"],
				["receipt", "insert", "completed_work_operation"],
			];
			for (const [stage, event, table, when] of stages) {
				await admin.query(
					`create trigger t281_fail before ${event} on ${table} for each row
					 ${when ? `when (${when})` : ""} execute function t281_fail()`,
				);
				const failed = await submit(command);
				await admin.query(`drop trigger t281_fail on ${table}`);

				expect([stage, failed.status, failed.body]).toEqual([
					stage,
					500,
					{ outcome: "unknown", operationId: command.operationId },
				]);
				expect(await snapshot()).toEqual(before);
				expect((await lookup(command.operationId)).body.outcome).toBe("not_committed");
			}

			const executed = await submit(command);
			expect(executed.status).toBe(201);
			const committed = await snapshot();
			expect(await submit(command)).toEqual({
				status: 200,
				body: {
					outcome: "replayed",
					operationId: command.operationId,
					receipt: executed.body.receipt,
				},
			});
			expect(await snapshot()).toEqual(committed);
		});

		it("never routes the closed segment to approval, even under a same-day-only change policy", async () => {
			await strictChangePolicyWithApprover();
			const start = await startWork();
			const command = breakCommand({ clockInOperationId: start.operationId });

			const executed = await submit(command);

			expect(executed.status).toBe(201);
			expect(executed.body.receipt.result.close).toMatchObject({
				approvalState: "approved",
				approval: { participation: "none" },
			});
			expect(await approvalOf(start.operationId)).toEqual({
				approval_status: "approved",
				pending_changes: null,
			});
			expect((await snapshot()).approval_requests).toBeNull();
			expect(harness.notifications).toEqual([]);
		});

		it("refuses breaks on stale, reviewed, overlapping or inverted work without writing", async () => {
			const start = await startWork();
			const target = { clockInOperationId: start.operationId };
			const { id: activeId } = await period(start.operationId);

			// Completed work already occupies the resumed interval.
			const occupiedAt = detectedReturn.add({ minutes: 10 });
			await withCanonicalRecords(admin, (client) =>
				client.query(
					`insert into work_period (id, employee_id, organization_id, clock_in_id, start_time, end_time, is_active, duration_minutes, updated_at)
					 select $1, employee_id, organization_id, id, $2, $3, false, 10, now() from time_entry where id = $4`,
					[
						randomUUID(),
						occupiedAt.toString(),
						occupiedAt.add({ minutes: 10 }).toString(),
						start.operationId,
					],
				),
			);
			let before = await snapshot();
			const occupied = await submit(breakCommand(target));
			expect([occupied.status, occupied.body.code]).toEqual([409, "occupancy_conflict"]);
			// The close that preceded the refused resume was rolled back with it.
			expect(await snapshot()).toEqual(before);
			await admin.query("delete from work_period where start_time = $1", [occupiedAt.toString()]);

			// The break starts before the work it closes.
			before = await snapshot();
			const inverted = await submit(
				breakCommand(target, { lastActivity: now.subtract({ minutes: 1 }) }),
			);
			expect([inverted.status, inverted.body.code]).toEqual([422, "invalid_interval"]);
			expect(await snapshot()).toEqual(before);

			// Unresolved review on the target holds structural changes.
			await admin.query("update work_period set approval_status = 'pending' where id = $1", [
				activeId,
			]);
			before = await snapshot();
			const reviewed = await submit(breakCommand(target));
			expect([reviewed.status, reviewed.body.code]).toEqual([409, "review_pending"]);
			expect(await snapshot()).toEqual(before);
			await admin.query("update work_period set approval_status = 'approved' where id = $1", [
				activeId,
			]);

			// Once the target was closed, the break never moves to newer active work.
			harness.now = detectedReturn.add({ hours: 1 });
			const closedLater = await submit(
				clockOutCommand(target, {
					admission: "delayed",
					occurredAt: detectedReturn.add({ minutes: 50 }).toString(),
				}),
			);
			expect(closedLater.status).toBe(201);
			const newer = clockInCommand({ occurredAt: harness.now.toString() });
			await submit(newer);
			before = await snapshot();
			const stale = await submit(breakCommand(target));
			const unknown = await submit(breakCommand({ clockInOperationId: randomUUID() }));
			expect([stale.status, stale.body.code]).toEqual([409, "target_not_active"]);
			expect([unknown.status, unknown.body.code]).toEqual([409, "target_unknown"]);
			expect(await snapshot()).toEqual(before);
			expect((await period(newer.operationId)).is_active).toBe(true);
		});

		it("requires review for a clock discontinuity and admits only inside the windows", async () => {
			const start = await startWork();
			const target = { clockInOperationId: start.operationId };
			const before = await snapshot();

			// The wall clock moved an hour while the device was idle.
			const jumped = breakCommand(target);
			const observations = jumped.observations as { idleDetected: { utc: string } };
			observations.idleDetected.utc = utc(idleStart.add({ hours: 1, minutes: 5 }));
			const discontinuous = await submit(jumped);
			expect(discontinuous).toMatchObject({
				status: 422,
				body: { code: "clock_discontinuity", from: "lastActivity" },
			});

			// Endpoints that are not the observations they claim are malformed.
			const mismatched = await submit(
				breakCommand(target, {
					overrides: { occurredAt: utc(detectedReturn.add({ minutes: 5 })) },
				}),
			);
			expect([mismatched.status, mismatched.body.code]).toEqual([400, "invalid_command"]);

			// Delayed admission: the idle start at most seven days back, the confirmation
			// at most five minutes ahead of the server.
			harness.now = idleStart.add(days(7)).add({ milliseconds: 1 });
			const tooOld = await submit(breakCommand(target));
			expect([tooOld.status, tooOld.body.reason]).toEqual([422, "too_old"]);
			harness.now = detectedReturn.subtract({ milliseconds: 1 });
			const early = await submit(breakCommand(target));
			expect([early.status, early.body.reason]).toEqual([422, "in_future"]);
			expect(await snapshot()).toEqual(before);
			expect((await lookup(discontinuous.body.operationId)).body.outcome).toBe("not_committed");
		});

		it("serializes concurrent identical breaks into one close and one resume", async () => {
			const start = await startWork();
			const command = breakCommand({ clockInOperationId: start.operationId });
			const outcomes = await Promise.all([submit(command), submit(command), submit(command)]);
			expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
			for (const { body } of outcomes) expect(body.receipt).toEqual(outcomes[0]?.body.receipt);
			const { rows } = await admin.query(
				`select count(*)::int as periods, count(*) filter (where is_active)::int as active
				 from work_period where organization_id = $1`,
				[ids.organization],
			);
			expect(only(rows)).toEqual({ periods: 2, active: 1 });
		});

		it("commits a queued break in the exact shape the desktop freezes", async () => {
			const desktop = (name: string): Command =>
				JSON.parse(
					readFileSync(
						new URL(
							`../../../../../../desktop/src-tauri/tests/clock-core/fixtures/${name}`,
							import.meta.url,
						),
						"utf8",
					),
				);
			// Both fixtures moved two days back together, as captured offline.
			const shift = (value: unknown): unknown => {
				if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)) {
					return utc(parseInstant(value).subtract(days(2)));
				}
				if (Array.isArray(value)) return value.map(shift);
				if (value && typeof value === "object") {
					return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shift(item)]));
				}
				return value;
			};
			const start = {
				...(shift(desktop("desktop-v2-clock-in.json")) as Command),
				operationId: randomUUID(),
				context: context(),
			};
			const queued = {
				...(shift(desktop("desktop-v2-break.json")) as Command),
				operationId: randomUUID(),
				context: context(),
				target: { clockInOperationId: start.operationId },
			};

			expect((await submit(start)).status).toBe(201);
			expect((await lookup(queued.operationId)).body.outcome).toBe("not_committed");
			const executed = await submit(queued);

			expect(executed.status).toBe(201);
			expect(executed.body.receipt.result.close.segment).toMatchObject({
				startAt: "2026-09-18T08:00:05.123Z",
				endAt: "2026-09-18T10:00:05.123Z",
				durationMinutes: 120,
				endTimezone: "Europe/Berlin",
			});
			expect(executed.body.receipt.result.resume.start.at).toBe("2026-09-18T10:30:00.456Z");
			expect(await receipt(queued.operationId)).toMatchObject({ command: queued });
			expect((await submit(queued)).status).toBe(200);
		});
	});
});
