/**
 * #2211: a settings change and its audit entry commit together.
 *
 * The real actions and routes run against a disposable PostgreSQL database; the session, the job
 * queue and object storage are replaced. A trigger on `audit_log` makes an audit insert fail, with
 * the entry in its message.
 */

import type { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingAuditSink, setExternalAuditSink } from "@/lib/audit/external-sink";
import { organizationConfigurationGuard } from "@/lib/time-tracking/work-transaction/ranks";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({
	jobs: [] as { requestId: string; jobId: string }[],
	logged: [] as unknown[],
	ability: { can: () => true, cannot: () => false },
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
			getSession: async () => ({
				user: { id: "t2211-owner", email: "t2211-owner@example.test", role: "user" },
				session: {
					id: "t2211-session",
					userId: "t2211-owner",
					activeOrganizationId: "t2211-org",
				},
			}),
		},
	},
}));
vi.mock("@/lib/auth-helpers", async (original) => ({
	...(await original<typeof import("@/lib/auth-helpers")>()),
	getAbility: async () => harness.ability,
}));
vi.mock("@/lib/logger", async (original) => {
	const actual = await original<typeof import("@/lib/logger")>();
	const log = (...args: unknown[]) => void harness.logged.push(...args);
	const recording = { error: log, warn: log, info: log, debug: log };
	return {
		...actual,
		logger: { ...actual.logger, ...recording },
		createLogger: () => ({ ...actual.logger, ...recording }),
	};
});
vi.mock("@/lib/audit-pack/application/audit-pack-service", () => ({
	async addAuditPackJob(input: { requestId: string; jobId: string }) {
		harness.jobs.push(input);
		return { id: input.jobId };
	},
}));
vi.mock("@/lib/storage/export-s3-client", async (original) => ({
	...(await original<typeof import("@/lib/storage/export-s3-client")>()),
	getPresignedUrl: async () => "https://storage.test/pack.zip",
}));

const { inspect } = await import("node:util");
const projects = await import("./projects/actions");
const fromTemplate = await import("./projects/from-template-actions");
const tasks = await import("./projects/task-actions");
const templates = await import("./projects/template-actions");
const customers = await import("./customers/actions");
const locations = await import("./locations/actions");
const statutory = await import("./contracts/statutory-actions");
const auditExport = await import("./audit-export/actions");
const employees = await import("./employees/employee-mutations.actions");
const feeds = await import("@/app/api/calendar/ics-feeds/route");
const feed = await import("@/app/api/calendar/ics-feeds/[id]/route");
const feedSecret = await import("@/app/api/calendar/ics-feeds/[id]/regenerate/route");

const ORG = "t2211-org";
const USER = "t2211-owner";
const EMAIL = "t2211-owner@example.test";
const OWNER = "e2211000-0000-4000-8000-000000000001";
const COLLEAGUE = "e2211000-0000-4000-8000-000000000002";
/** Stands in every payload the refused entries would carry. */
const SECRET = "Geheimprojekt";

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query(
		"drop trigger if exists t2211_refuse on audit_log; drop function if exists t2211_refuse()",
	);
	await admin.query("delete from organization where id = $1", [ORG]);
	await admin.query('delete from "user" where id like $1', ["t2211-%"]);
}

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, projects_enabled, created_at)
		 values ($1, 'Settings', $1, 'Europe/Berlin', true, now())`,
		[ORG],
	);
	for (const [userId, employeeId, memberRole, role] of [
		[USER, OWNER, "owner", "admin"],
		["t2211-colleague", COLLEAGUE, "member", "employee"],
	]) {
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 values ($1, $1, $1 || '@example.test', now(), now())`,
			[userId],
		);
		await admin.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 values ($1 || '-member', $2, $1, $3, 'approved', now())`,
			[userId, ORG, memberRole],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, updated_at)
			 values ($1, $2, $3, $4, now())`,
			[employeeId, userId, ORG, role],
		);
	}
}

/** The data of an action that must succeed. */
async function ok<T>(
	result: Promise<{ success: true; data: T } | { success: false; error: string }>,
): Promise<T> {
	const settled = await result;
	if (!settled.success) throw new Error(settled.error);
	return settled.data;
}

/** Every audit insert of the organization fails while `run` runs. */
async function withRefusedAudit<T>(run: () => Promise<T>): Promise<T> {
	await admin.query(`
		create function t2211_refuse() returns trigger language plpgsql as $$
		begin raise exception 'refused %', new; end $$;
		create trigger t2211_refuse before insert on audit_log for each row
		when (new.organization_id = '${ORG}') execute function t2211_refuse();
	`);
	try {
		return await run();
	} finally {
		await admin.query("drop trigger t2211_refuse on audit_log; drop function t2211_refuse()");
	}
}

/** Resolves once a change waits for a lock. */
const lockWait = () =>
	vi.waitFor(
		async () => {
			const { rows } = await admin.query(
				"select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
			);
			expect(rows).not.toEqual([]);
		},
		{ timeout: 30_000 },
	);

async function entries() {
	const { rows } = await admin.query<Record<string, string | null>>(
		`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
		 from audit_log where organization_id = $1 order by timestamp, id`,
		[ORG],
	);
	return rows.map((row) => [
		row.action,
		row.entity_type,
		row.entity_id,
		row.performed_by,
		row.employee_id,
		JSON.parse(row.changes ?? "null"),
		JSON.parse(row.metadata ?? "null"),
	]);
}

/** The entries written while `run` ran, after its result. */
async function written<T>(run: () => Promise<T>) {
	const before = (await entries()).length;
	const result = await run();
	return [result, (await entries()).slice(before)] as const;
}

/** What the settings tables hold, to see that a refused change left nothing behind. */
async function state() {
	const tables = [
		"project",
		"project_manager",
		"project_assignment",
		"project_task",
		"project_template",
		"customer",
		"location",
		"organization_statutory_preference",
		"audit_pack_request",
		"ics_feed",
		"employee",
		"audit_log",
	];
	const held: Record<string, unknown> = {};
	for (const table of tables) {
		const { rows } = await admin.query(
			`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`,
		);
		held[table] = rows;
	}
	return held;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (body?: unknown) =>
	new Request("http://localhost/api/calendar/ics-feeds", {
		method: "POST",
		headers: { "user-agent": "vitest", "x-forwarded-for": "203.0.113.7" },
		...(body ? { body: JSON.stringify(body) } : {}),
	}) as unknown as NextRequest;

const preferences = {
	warningThresholdPercent: 70,
	criticalThresholdPercent: 90,
	blockJarbschgShiftPublish: false,
	applyJarbschgToMinorContractors: false,
	workingStudentDaytimeStartMinute: 480,
	workingStudentDaytimeEndMinute: 1200,
	arbzgDeviation: {
		agreementReference: SECRET,
		standardWindowWeeks: 24,
		nightWorkerWindowWeeks: 4,
	},
};
const range = { startDateIso: "2026-01-01", endDateIso: "2026-01-31" };

describe("settings audit entries (#2211)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
	const sink = recordingAuditSink();
	let restoreSink: () => void;
	let consoleError: ReturnType<typeof vi.spyOn>;

	beforeEach(async () => {
		await seed();
		harness.jobs.length = 0;
		harness.logged.length = 0;
		sink.entries.length = 0;
		restoreSink = setExternalAuditSink(sink);
		consoleError = vi
			.spyOn(console, "error")
			.mockImplementation((...args: unknown[]) => void harness.logged.push(...args));
		vi.mocked(revalidatePath).mockClear();
	});
	afterEach(() => {
		restoreSink();
		consoleError.mockRestore();
	});
	afterAll(cleanup);

	it("rolls a project change back when its audit entry cannot be written", async () => {
		const { id } = await ok(projects.createProject({ name: "Alpha", status: "active" }));
		const before = await state();
		sink.entries.length = 0;
		vi.mocked(revalidatePath).mockClear();

		const results = await withRefusedAudit(async () => [
			await projects.updateProject({ projectId: id, name: SECRET }),
			// This one runs under the configuration guard.
			await projects.updateProject({ projectId: id, name: SECRET, status: "paused" }),
		]);

		for (const result of results) {
			expect(result).toMatchObject({ success: false, code: "DatabaseError" });
			expect(JSON.stringify(result)).not.toContain(SECRET);
		}
		expect(await state()).toEqual(before);
		expect(sink.entries).toEqual([]);
		expect(revalidatePath).not.toHaveBeenCalled();
		expect(inspect(harness.logged, { depth: null })).not.toContain(SECRET);
	});

	it("lets a deactivation finish before a project manager is added or removed", async () => {
		const { id: projectId } = await ok(projects.createProject({ name: "Alpha" }));
		const member = { projectId, employeeId: COLLEAGUE };
		await ok(projects.addProjectManager(member));
		const removed = { success: false, code: "NotFoundError" };
		for (const [change, outcome] of [
			[projects.removeProjectManager, removed],
			// The employee has left by the time the guard is free.
			[projects.addProjectManager, { success: false, code: "ValidationError" }],
		] as const) {
			const deactivation = await admin.connect();
			try {
				// The locks of a deactivation, in its order: guard, organization, employee, manager rows.
				await deactivation.query("begin");
				await deactivation.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
					organizationConfigurationGuard(ORG, "exclusive").key,
				]);
				await deactivation.query("select 1 from organization where id = $1 for update", [ORG]);
				const changing = change(member);
				await lockWait();
				await deactivation.query("select 1 from employee where id = $1 for update", [COLLEAGUE]);
				await deactivation.query("delete from project_manager where employee_id = $1", [COLLEAGUE]);
				if (change === projects.addProjectManager) {
					await deactivation.query("update employee set is_active = false where id = $1", [
						COLLEAGUE,
					]);
				}
				await deactivation.query("commit");
				expect(await changing).toMatchObject(outcome);
			} finally {
				await deactivation.query("rollback");
				deactivation.release();
			}
		}
	});

	it("takes the organization before an employee, as a departure does", async () => {
		const { id: projectId } = await ok(projects.createProject({ name: "Alpha" }));
		const kit = { name: "Kit", managerEmployeeIds: [COLLEAGUE] };
		const { id: templateId } = await ok(templates.createProjectTemplate(kit));
		const changes: (() => Promise<{ success: boolean }>)[] = [
			() => projects.addProjectManager({ projectId, employeeId: COLLEAGUE }),
			() => projects.removeProjectManager({ projectId, employeeId: COLLEAGUE }),
			() => templates.updateProjectTemplate({ templateId, ...kit }),
			() =>
				employees.updateEmployeeAction({
					employeeId: COLLEAGUE,
					data: { birthday: new Date("1990-05-04T00:00:00.000Z") },
				}),
		];
		for (const [index, change] of changes.entries()) {
			const departure = await admin.connect();
			try {
				// A departure takes no configuration guard.
				await departure.query("begin");
				await departure.query("select 1 from organization where id = $1 for update", [ORG]);
				const changing = change();
				await lockWait();
				await departure.query("select 1 from employee where id = $1 for update", [COLLEAGUE]);
				await departure.query("commit");
				expect.soft(await changing, `change ${index}`).toMatchObject({ success: true });
			} finally {
				await departure.query("rollback");
				departure.release();
			}
		}
	});

	it("names the same record, employee and facts as before for project settings", async () => {
		const [project, created] = await written(() =>
			ok(projects.createProject({ name: "Alpha", status: "active" })),
		);
		const row = (
			action: string,
			type: string,
			id: string,
			changes: unknown,
			metadata: unknown,
			employeeId: string | null = null,
		) => [action, type, id, USER, employeeId, changes, metadata];
		expect(created).toEqual([
			row(
				"project.created",
				"project",
				project.id,
				{ name: "Alpha", status: "active" },
				{ projectName: "Alpha" },
			),
		]);

		const [, changed] = await written(async () => {
			await ok(projects.updateProject({ projectId: project.id, name: "Beta" }));
			const member = { projectId: project.id, employeeId: COLLEAGUE };
			await ok(projects.addProjectManager(member));
			await ok(projects.removeProjectManager(member));
			// Nothing removed, nothing recorded.
			expect(await projects.removeProjectManager(member)).toMatchObject({ success: false });
			await ok(
				projects.addProjectAssignment({
					projectId: project.id,
					type: "employee",
					targetId: COLLEAGUE,
				}),
			);
			const { rows } = await admin.query<{ id: string }>(
				"select id from project_assignment where project_id = $1",
				[project.id],
			);
			await ok(projects.removeProjectAssignment({ assignmentId: rows[0]?.id as string }));
		});
		const member = { employeeId: COLLEAGUE };
		expect(changed).toEqual([
			row("project.updated", "project", project.id, { name: "Beta" }, { previousName: "Alpha" }),
			row("project.manager_assigned", "project", project.id, member, {}, COLLEAGUE),
			row("project.manager_removed", "project", project.id, member, {}, COLLEAGUE),
			row(
				"project.assignment_added",
				"project_assignment",
				project.id,
				{ type: "employee", targetId: COLLEAGUE },
				{},
			),
			row(
				"project.assignment_removed",
				"project_assignment",
				project.id,
				{ type: "employee", teamId: null, employeeId: COLLEAGUE },
				{},
			),
		]);

		const [task, taskEntries] = await written(async () => {
			const made = await ok(tasks.createProjectTask({ projectId: project.id, name: "Plan" }));
			await ok(tasks.updateProjectTask({ taskId: made.id, estimateHours: 2 }));
			await ok(tasks.markProjectTaskDone(made.id));
			// Already done: no second entry.
			await ok(tasks.markProjectTaskDone(made.id));
			await ok(tasks.deleteProjectTask(made.id));
			return made;
		});
		const about = { projectId: project.id, taskName: "Plan" };
		expect(taskEntries).toEqual([
			row(
				"project.task_created",
				"project_task",
				task.id,
				{ name: "Plan", description: null, estimateHours: null },
				about,
			),
			row("project.task_updated", "project_task", task.id, { estimateHours: "2.00" }, about),
			row(
				"project.task_done",
				"project_task",
				task.id,
				{ state: { from: "open", to: "done" } },
				about,
			),
			row("project.task_deleted", "project_task", task.id, null, about),
		]);

		const [ids, templateEntries] = await written(async () => {
			const template = await ok(templates.createProjectTemplate({ name: "Kit" }));
			await ok(templates.updateProjectTemplate({ templateId: template.id, name: "Kit 2" }));
			const copy = await ok(
				fromTemplate.createProjectFromTemplate({ templateId: template.id, name: "Gamma" }),
			);
			const saved = await ok(
				fromTemplate.saveProjectAsTemplate({ projectId: copy.id, name: "Kit 3" }),
			);
			await ok(templates.deleteProjectTemplate(template.id));
			return { template: template.id, copy: copy.id, saved: saved.id };
		});
		const contents = (name: string) => expect.objectContaining({ name, taskNames: [] });
		expect(templateEntries).toEqual([
			row("project_template.created", "project_template", ids.template, contents("Kit"), {
				templateName: "Kit",
			}),
			row("project_template.updated", "project_template", ids.template, contents("Kit 2"), {
				templateName: "Kit 2",
			}),
			row(
				"project.created",
				"project",
				ids.copy,
				{ name: "Gamma", status: "planned" },
				{
					projectName: "Gamma",
					fromTemplateId: ids.template,
					fromTemplateName: "Kit 2",
					skippedMembers: [],
				},
			),
			row(
				"project_template.created",
				"project_template",
				ids.saved,
				{ name: "Kit 3", taskNames: [] },
				{ templateName: "Kit 3", fromProjectId: ids.copy, skippedMembers: [] },
			),
			row("project_template.deleted", "project_template", ids.template, null, {
				templateName: "Kit 2",
			}),
		]);
		expect(sink.entries).toHaveLength((await entries()).length);
	});

	it("names the same record, employee and facts as before for the other settings", async () => {
		const [ids, rows] = await written(async () => {
			const customer = await ok(customers.createCustomer({ name: "ACME" }));
			await ok(customers.updateCustomer({ customerId: customer.id, name: "ACME 2" }));
			await ok(customers.deleteCustomer({ customerId: customer.id }));
			const location = await ok(locations.createLocation({ name: "HQ" }));
			await ok(locations.updateLocation({ locationId: location.id, data: { name: "HQ 2" } }));
			await ok(locations.deleteLocation(location.id));
			await ok(statutory.updateStatutoryPreferencesAction(preferences));
			await ok(
				employees.updateEmployeeAction({
					employeeId: COLLEAGUE,
					data: { birthday: new Date("1990-05-04T00:00:00.000Z") },
				}),
			);
			const pack = await ok(auditExport.createAuditPackAction(range));
			const created = await feeds.POST(request({ feedType: "user" }));
			expect(created.status).toBe(200);
			const { id: feedId } = (await created.json()) as { id: string };
			expect((await feedSecret.POST(request(), params(feedId))).status).toBe(200);
			expect((await feed.DELETE(request(), params(feedId))).status).toBe(200);
			return { customer: customer.id, location: location.id, pack, feed: feedId };
		});
		const feedEntry = (action: string) => [
			action,
			"ics_feed",
			ids.feed,
			USER,
			OWNER,
			null,
			{ actorEmail: EMAIL, feedType: "user", teamId: null },
		];
		expect(rows).toEqual([
			[
				"customer.created",
				"customer",
				ids.customer,
				USER,
				null,
				{ name: "ACME" },
				{ customerName: "ACME" },
			],
			[
				"customer.updated",
				"customer",
				ids.customer,
				USER,
				null,
				{ name: "ACME 2" },
				{ previousName: "ACME" },
			],
			[
				"customer.deleted",
				"customer",
				ids.customer,
				USER,
				null,
				{ isActive: false },
				{ customerName: "ACME 2" },
			],
			[
				"location.created",
				"location",
				ids.location,
				USER,
				null,
				{ name: "HQ" },
				{ locationName: "HQ" },
			],
			[
				"location.updated",
				"location",
				ids.location,
				USER,
				null,
				{ name: "HQ 2" },
				{ locationName: "HQ 2" },
			],
			[
				"location.deleted",
				"location",
				ids.location,
				USER,
				null,
				{ deleted: true },
				{ locationName: "HQ 2" },
			],
			[
				"statutory.preferences_updated",
				"organization",
				ORG,
				USER,
				OWNER,
				{ before: expect.objectContaining({ arbzgDeviation: null }), after: preferences },
				{ setting: "statutory_preferences", previousWasDefault: true },
			],
			[
				"employee.updated",
				"employee",
				COLLEAGUE,
				USER,
				COLLEAGUE,
				null,
				{ actorEmail: EMAIL, field: "birthday", change: "set" },
			],
			[
				"audit_pack.created",
				"audit_pack_request",
				ids.pack.requestId,
				USER,
				null,
				null,
				{ actorEmail: EMAIL, ...range, jobId: ids.pack.jobId },
			],
			feedEntry("ics_feed.created"),
			feedEntry("ics_feed.regenerated"),
			feedEntry("ics_feed.revoked"),
		]);
		expect(harness.jobs).toEqual([
			{ organizationId: ORG, requestId: ids.pack.requestId, jobId: ids.pack.jobId },
		]);
		const { rows: origins } = await admin.query(
			"select distinct ip_address, user_agent from audit_log where organization_id = $1 and entity_type = 'ics_feed'",
			[ORG],
		);
		expect(origins).toEqual([{ ip_address: expect.any(String), user_agent: "vitest" }]);
	});

	it("leaves nothing behind for any settings change whose audit entry cannot be written", async () => {
		const project = await ok(projects.createProject({ name: "Alpha" }));
		const task = await ok(tasks.createProjectTask({ projectId: project.id, name: "Plan" }));
		const template = await ok(templates.createProjectTemplate({ name: "Kit" }));
		const customer = await ok(customers.createCustomer({ name: "ACME" }));
		const location = await ok(locations.createLocation({ name: "HQ" }));
		const managed = { projectId: project.id, employeeId: OWNER };
		await ok(projects.addProjectManager(managed));
		await ok(
			projects.addProjectAssignment({ projectId: project.id, type: "employee", targetId: OWNER }),
		);
		const { rows } = await admin.query<{ id: string }>("select id from project_assignment");
		const assignmentId = rows[0]?.id as string;
		const made = (await (await feeds.POST(request({ feedType: "user" }))).json()) as { id: string };
		await admin.query("update ics_feed set revoked_at = null where id = $1", [made.id]);
		const before = await state();
		sink.entries.length = 0;
		vi.mocked(revalidatePath).mockClear();

		const actions: (() => Promise<{ success: boolean }>)[] = [
			() => projects.createProject({ name: SECRET }),
			() => projects.addProjectManager({ projectId: project.id, employeeId: COLLEAGUE }),
			() => projects.removeProjectManager(managed),
			() =>
				projects.addProjectAssignment({
					projectId: project.id,
					type: "employee",
					targetId: COLLEAGUE,
				}),
			() => projects.removeProjectAssignment({ assignmentId }),
			() => tasks.createProjectTask({ projectId: project.id, name: SECRET }),
			() => tasks.updateProjectTask({ taskId: task.id, name: SECRET }),
			() => tasks.markProjectTaskDone(task.id),
			() => tasks.deleteProjectTask(task.id),
			() => templates.createProjectTemplate({ name: SECRET }),
			() => templates.updateProjectTemplate({ templateId: template.id, name: SECRET }),
			() => templates.deleteProjectTemplate(template.id),
			() => fromTemplate.createProjectFromTemplate({ templateId: template.id, name: SECRET }),
			() => fromTemplate.saveProjectAsTemplate({ projectId: project.id, name: SECRET }),
			() => customers.createCustomer({ name: SECRET }),
			() => customers.updateCustomer({ customerId: customer.id, name: SECRET }),
			() => customers.deleteCustomer({ customerId: customer.id }),
			() => locations.createLocation({ name: SECRET }),
			() => locations.updateLocation({ locationId: location.id, data: { name: SECRET } }),
			() => locations.deleteLocation(location.id),
			() => statutory.updateStatutoryPreferencesAction(preferences),
			() =>
				employees.updateEmployeeAction({
					employeeId: COLLEAGUE,
					data: { birthday: new Date("1990-05-04T00:00:00.000Z") },
				}),
			() => auditExport.createAuditPackAction(range),
		];
		await withRefusedAudit(async () => {
			for (const [index, action] of actions.entries()) {
				const result = await action();
				expect(result, `action ${index}`).toMatchObject({ success: false, code: "DatabaseError" });
				expect(JSON.stringify(result)).not.toMatch(/audit_log|Geheim|refused/);
			}
			await admin.query("update ics_feed set revoked_at = now() where id = $1", [made.id]);
			const refused = await feeds.POST(request({ feedType: "user" }));
			expect([refused.status, await refused.json()]).toEqual([
				500,
				{ error: "Failed to create feed" },
			]);
			await admin.query("update ics_feed set revoked_at = null where id = $1", [made.id]);
			expect((await feedSecret.POST(request(), params(made.id))).status).toBe(500);
			expect((await feed.DELETE(request(), params(made.id))).status).toBe(500);
		});

		expect(await state()).toEqual(before);
		expect(harness.jobs).toEqual([]);
		expect(sink.entries).toEqual([]);
		expect(revalidatePath).not.toHaveBeenCalled();
		const logged = inspect(harness.logged, { depth: null });
		expect(logged).not.toContain(SECRET);
		expect(logged).not.toContain(EMAIL);
	});

	it("hands out no audit pack link when the download cannot be recorded", async () => {
		const { requestId } = await ok(auditExport.createAuditPackAction(range));
		await admin.query("update audit_pack_request set status = 'completed' where id = $1", [
			requestId,
		]);
		const { auditPackRequestRepository } =
			await import("@/lib/audit-pack/application/request-repository");
		const stored = await auditPackRequestRepository.getRequest({
			requestId,
			organizationId: ORG,
		});
		const completed = vi.spyOn(auditPackRequestRepository, "getRequest").mockResolvedValue({
			...stored,
			artifact: { auditExportPackageId: "package-1", s3Key: "packs/1.zip" },
		} as never);
		try {
			const refused = await withRefusedAudit(() =>
				auditExport.getAuditPackDownloadUrlAction({ requestId }),
			);
			expect(refused).toMatchObject({ success: false, code: "DatabaseError" });
			expect(JSON.stringify(refused)).not.toContain("storage.test");
			const [link, recorded] = await written(() =>
				ok(auditExport.getAuditPackDownloadUrlAction({ requestId })),
			);
			expect(link).toEqual({ url: "https://storage.test/pack.zip" });
			expect(recorded).toEqual([
				[
					"audit_pack.downloaded",
					"audit_pack_request",
					requestId,
					USER,
					null,
					null,
					{ actorEmail: EMAIL, auditExportPackageId: "package-1", s3Key: "packs/1.zip" },
				],
			]);
		} finally {
			completed.mockRestore();
		}
	});
});
