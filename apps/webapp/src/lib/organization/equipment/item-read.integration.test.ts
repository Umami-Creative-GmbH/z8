import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2103i-owner",
	organizationId: "t2103i-org",
}));
const clock = vi.hoisted(() => ({ now: "2026-11-04T23:30:00Z" }));
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: session.userId, role: "user" },
				session: {
					id: `session-${session.userId}`,
					userId: session.userId,
					activeOrganizationId: session.organizationId,
				},
			}),
		},
	},
}));
vi.mock("@/lib/datetime/temporal-core", async (original) => {
	const actual = await original<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...actual,
		systemClock: { nowInstant: () => actual.parseInstant(clock.now) },
	};
});

const actions = await import("./actions");
const pool = integrationAdminPool();
const ids = {
	holder: "21030000-0000-4000-8000-000000000001",
	other: "21030000-0000-4000-8000-000000000002",
	officer: "21030000-0000-4000-8000-000000000003",
	foreign: "21030000-0000-4000-8000-000000000004",
	missing: "21030000-0000-4000-8000-0000000000ff",
};
const notFound = { success: false, code: "AuthorizationError" };

async function clean() {
	await pool.query("delete from organization where id like 't2103i-%'");
	await pool.query('delete from "user" where id like $1', ["t2103i-%"]);
}
beforeAll(async () => {
	await clean();
	for (const org of ["t2103i-org", "t2103i-other"])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
			[org],
		);
	for (const [name, org, role, employeeId] of [
		["owner", "t2103i-org", "owner", null],
		["holder", "t2103i-org", "member", ids.holder],
		["other", "t2103i-org", "member", ids.other],
		["officer", "t2103i-org", "member", ids.officer],
		["foreign", "t2103i-other", "owner", ids.foreign],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2103i-${name}`, `${name}@t2103i.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2103i-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,$3,'employee',true,now())",
				[employeeId, `t2103i-${name}`, org],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2103i-owner";
	session.organizationId = "t2103i-org";
	clock.now = "2026-11-04T23:30:00Z";
	for (const table of [
		"equipment_officer_grant",
		"equipment_assignment",
		"equipment_command",
		"equipment_setup_command",
		"equipment_item",
		"equipment_type",
		"equipment_policy",
	])
		await pool.query(`delete from ${table} where organization_id='t2103i-org'`);
	await pool.query("update organization set equipment_enabled=true where id='t2103i-org'");
});

async function ok<T>(
	result: Promise<
		| { success: true; data: { ok: true; id: string; revision: number } & T }
		| { success: true; data: { ok: false } }
		| { success: false }
	>,
) {
	const outcome = await result;
	if (!outcome.success || !outcome.data.ok) throw new Error(JSON.stringify(outcome));
	return outcome.data;
}
const setup = (input: Record<string, unknown>) =>
	ok(actions.changeEquipmentSetup({ requestId: crypto.randomUUID(), ...input }));
const change = (input: Record<string, unknown>) =>
	ok(actions.changeEquipment({ requestId: crypto.randomUUID(), ...input }));

/** A laptop type and one registered laptop, L-01, nobody holds yet. */
async function registerLaptop() {
	await setup({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
	const type = await setup({
		kind: "create_type",
		name: "Laptop",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const item = await setup({
		kind: "register_item",
		typeId: type.id,
		identifier: "L-01",
		serialNumber: "SN-L-01",
	});
	return item.id;
}
const issue = (
	itemId: string,
	employeeId: string,
	expectedRevision: number,
	actualDate = "2026-11-01",
) =>
	change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision,
		actualDate,
		condition: "good",
		returnRequired: true,
	});
const receive = (assignmentId: string, actualDate = "2026-11-02") =>
	change({
		kind: "receive_individual",
		assignmentId,
		expectedRevision: 1,
		actualDate,
		condition: "good",
	});

it("shows staff one item's facts, its current holder and what they may do now", async () => {
	const itemId = await registerLaptop();
	const held = await issue(itemId, ids.holder, 1);
	const read = await actions.getEquipmentItem(itemId);
	expect(read).toMatchObject({
		success: true,
		data: {
			kind: "item",
			item: {
				id: itemId,
				identifier: "L-01",
				serialNumber: "SN-L-01",
				typeName: "Laptop",
				status: "available",
				inCustody: true,
				archived: false,
				canClear: false,
				canMarkUnavailable: true,
				canRetire: true,
			},
			view: {
				canManage: true,
				timezone: "Europe/Berlin",
				// Nothing else to issue from one item's page.
				availableItems: [],
				availableQuantityTypes: [],
				registrationTypes: [],
				assignments: [
					{
						id: held.id,
						itemId,
						employeeId: ids.holder,
						holderName: "t2103i-holder",
						held: true,
						canReceive: true,
					},
				],
			},
		},
	});
});

it("points the current holder without staff authority to their assignment and everyone else to not found", async () => {
	const itemId = await registerLaptop();
	const held = await issue(itemId, ids.holder, 1);
	session.userId = "t2103i-holder";
	expect(await actions.getEquipmentItem(itemId)).toEqual({
		success: true,
		data: { kind: "holder", assignmentId: held.id },
	});
	session.userId = "t2103i-other";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
	// Once received, the former holder no longer holds it.
	session.userId = "t2103i-owner";
	await receive(held.id);
	session.userId = "t2103i-holder";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
});

it("lets an officer open only items their scope covers, with only the earlier assignments it covers", async () => {
	const itemId = await registerLaptop();
	const first = await issue(itemId, ids.holder, 1);
	await receive(first.id);
	const second = await issue(itemId, ids.other, 3, "2026-11-03");
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 0,
			scope: "selected",
			teamIds: [],
			employeeIds: [ids.other],
		}),
	);
	session.userId = "t2103i-owner";
	const owner = await actions.getEquipmentItem(itemId);
	if (!owner.success || owner.data.kind !== "item") throw new Error(JSON.stringify(owner));
	expect(owner.data.view.assignments.map((a) => a.id).sort()).toEqual([first.id, second.id].sort());
	session.userId = "t2103i-officer";
	const officer = await actions.getEquipmentItem(itemId);
	if (!officer.success || officer.data.kind !== "item") throw new Error(JSON.stringify(officer));
	// The holder's earlier assignment lies outside the grant.
	expect(officer.data.view.assignments.map((a) => a.id)).toEqual([second.id]);
	expect(officer.data.view).toMatchObject({ canManage: true, canAdminister: false });
	// Received by someone outside the grant, the item leaves the officer's scope.
	session.userId = "t2103i-owner";
	await receive(second.id, "2026-11-04");
	await issue(itemId, ids.holder, 5, "2026-11-05");
	session.userId = "t2103i-officer";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
});

it("reads another organization's item, a missing item and every item while equipment is off as not found", async () => {
	const itemId = await registerLaptop();
	const held = await issue(itemId, ids.holder, 1);
	session.userId = "t2103i-foreign";
	session.organizationId = "t2103i-other";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
	session.userId = "t2103i-owner";
	session.organizationId = "t2103i-org";
	expect(await actions.getEquipmentItem(ids.missing)).toMatchObject(notFound);
	expect(await actions.getEquipmentItem("not-a-uuid")).toMatchObject({
		success: false,
		code: "ValidationError",
	});
	await pool.query("update organization set equipment_enabled=false where id='t2103i-org'");
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
	// Not even the holder is pointed anywhere while equipment is off.
	session.userId = "t2103i-holder";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject(notFound);
	expect(held.id).toBeTruthy();
});

it("offers an available item for issue and records issue and receipt through the existing commands", async () => {
	const itemId = await registerLaptop();
	const before = await actions.getEquipmentItem(itemId);
	if (!before.success || before.data.kind !== "item") throw new Error(JSON.stringify(before));
	expect(before.data.view.availableItems).toEqual([
		expect.objectContaining({ id: itemId, identifier: "L-01", revision: 1 }),
	]);
	expect(before.data.view.assignments).toEqual([]);
	const held = await issue(itemId, ids.holder, before.data.view.availableItems[0].revision);
	const after = await actions.getEquipmentItem(itemId);
	if (!after.success || after.data.kind !== "item") throw new Error(JSON.stringify(after));
	expect(after.data.view.availableItems).toEqual([]);
	const assignment = after.data.view.assignments[0];
	expect(assignment).toMatchObject({ id: held.id, canReceive: true });
	await change({
		kind: "receive_individual",
		assignmentId: assignment.id,
		expectedRevision: assignment.revision,
		actualDate: "2026-11-03",
		condition: "damaged",
	});
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({
		success: true,
		data: {
			item: { inCustody: false, status: "unavailable", canClear: true },
			view: { availableItems: [], assignments: [{ held: false, canReceive: false }] },
		},
	});
});

it("keeps self-receipt refused on the item's own page", async () => {
	const itemId = await registerLaptop();
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 0,
			scope: "all",
			teamIds: [],
			employeeIds: [],
		}),
	);
	const held = await issue(itemId, ids.officer, 1);
	session.userId = "t2103i-officer";
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({
		success: true,
		data: { kind: "item", view: { assignments: [{ id: held.id, canReceive: false }] } },
	});
});

it("keeps retired and archived items reachable with only the actions still allowed", async () => {
	const itemId = await registerLaptop();
	const retired = await change({
		kind: "retire_item",
		itemId,
		expectedRevision: 1,
	});
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({
		success: true,
		data: {
			item: {
				status: "retired",
				canClear: false,
				canMarkUnavailable: false,
				canRetire: false,
			},
			view: { availableItems: [] },
		},
	});
	await setup({ kind: "archive_item", id: itemId, expectedRevision: retired.revision });
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({
		success: true,
		data: {
			item: { archived: true, canClear: false, canMarkUnavailable: false, canRetire: false },
			view: { availableItems: [] },
		},
	});
});

it("says when cleanup removed the item's personal history", async () => {
	const itemId = await registerLaptop();
	const held = await issue(itemId, ids.holder, 1);
	await receive(held.id);
	clock.now = "2029-01-01T00:00:00Z";
	const { runEquipmentRetentionJob } = await import("@/lib/jobs/equipment-retention");
	expect(await runEquipmentRetentionJob()).toMatchObject({ errors: [] });
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({
		success: true,
		data: {
			item: { personalHistoryCleaned: true, inCustody: false },
			view: { assignments: [] },
		},
	});
});
