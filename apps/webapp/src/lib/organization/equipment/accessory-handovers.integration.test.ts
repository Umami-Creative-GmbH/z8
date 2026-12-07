/**
 * #2170 (ADR 0016): equipment accessories are handed out with their item and
 * received with it or later. Missing accessories stay owed on the assignment
 * while the item itself is released and can be issued again.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2170a-owner",
	organizationId: "t2170a-org",
}));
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
vi.mock("@/lib/app-url", () => ({ getDefaultAppBaseUrl: () => "https://app.z8.example" }));
vi.mock("@/tolgee/server", () => ({
	getTranslate: async () => (_key: string, fallback: string) => fallback,
}));
const clock = vi.hoisted(() => ({ now: "2026-11-20T10:00:00Z" }));
vi.mock("@/lib/datetime/temporal-core", async (original) => {
	const actual = await original<typeof import("@/lib/datetime/temporal-core")>();
	return { ...actual, systemClock: { nowInstant: () => actual.parseInstant(clock.now) } };
});

const actions = await import("./actions");
const pool = integrationAdminPool();
const ids = {
	holder: "21700000-0000-4000-8000-000000000001",
	other: "21700000-0000-4000-8000-000000000002",
	owner: "21700000-0000-4000-8000-000000000003",
	leaver: "21700000-0000-4000-8000-000000000004",
};

async function clean() {
	await pool.query("delete from audit_log where organization_id like 't2170a-%'");
	await pool.query("delete from organization where id like 't2170a-%'");
	await pool.query('delete from "user" where id like $1', ["t2170a-%"]);
}
beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2170a-org','t2170a-org','t2170a-org','Europe/Berlin',true,now())",
	);
	for (const [name, role, employeeId] of [
		["owner", "owner", ids.owner],
		["holder", "member", ids.holder],
		["other", "member", ids.other],
		["leaver", "member", ids.leaver],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2170a-${name}`, `Person ${name}`, `${name}@t2170a.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2170a-org',$2,'approved',now())",
			[`t2170a-${name}`, role],
		);
		await pool.query(
			"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,'t2170a-org','employee',true,now())",
			[employeeId, `t2170a-${name}`],
		);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2170a-owner";
	clock.now = "2026-11-20T10:00:00Z";
	for (const table of [
		"equipment_assignment",
		"equipment_handout",
		"equipment_item_custody_history",
		"equipment_item_readiness_event",
		"equipment_command",
		"equipment_setup_command",
		"equipment_item",
		"equipment_type",
		"equipment_policy",
	])
		await pool.query(`delete from ${table} where organization_id='t2170a-org'`);
});

type Outcome =
	| {
			success: true;
			data: { ok: true; id: string; revision: number } | { ok: false; reason: string };
	  }
	| { success: false; code?: string };
async function ok(result: Promise<Outcome>) {
	const outcome = await result;
	if (!outcome.success || !outcome.data.ok) throw new Error(JSON.stringify(outcome));
	return outcome.data;
}
const setup = (input: Record<string, unknown>) =>
	ok(actions.changeEquipmentSetup({ requestId: crypto.randomUUID(), ...input }));
const attempt = (input: Record<string, unknown>) =>
	actions.changeEquipment({ requestId: crypto.randomUUID(), ...input });
const change = (input: Record<string, unknown>) => ok(attempt(input));
const refused = (reason: string) => ({ success: true, data: { ok: false, reason } });

async function assignment(id: string) {
	const result = await actions.getEquipmentAssignment(id);
	if (!result.success) throw new Error(JSON.stringify(result));
	const [view] = result.data.assignments;
	if (!view) throw new Error(`assignment ${id} missing`);
	return view;
}
async function overview(filters: Record<string, unknown> = {}) {
	const result = await actions.getEquipmentOverview(filters);
	if (!result.success) throw new Error(JSON.stringify(result));
	return result.data;
}
const lines = (view: Awaited<ReturnType<typeof assignment>>) =>
	view.accessories.map(({ name, issuedQuantity, receivedQuantity, outstandingQuantity }) => ({
		name,
		issuedQuantity,
		receivedQuantity,
		outstandingQuantity,
	}));

/** A console type whose items come with two controllers and a charger, and one registered console. */
async function consoleItem() {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const type = await setup({
		kind: "create_type",
		name: "Console",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setup({
		kind: "set_type_accessories",
		id: type.id,
		expectedRevision: 1,
		accessories: [
			{ name: "Controller", quantity: 2 },
			{ name: "Charger", quantity: 1 },
		],
	});
	const item = await setup({ kind: "register_item", typeId: type.id, identifier: "CON-01" });
	const cables = await setup({
		kind: "create_type",
		name: "USB cable",
		trackingMode: "quantity",
		defaultReturnRequired: true,
	});
	return { typeId: type.id, itemId: item.id, cablesId: cables.id };
}
const issue = (itemId: string, expectedRevision: number, extra: Record<string, unknown> = {}) =>
	attempt({
		kind: "issue_individual",
		itemId,
		expectedRevision,
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		...extra,
	});

it("fixes the accessory counts handed out on the assignment, capped by the item's list", async () => {
	const { itemId, typeId, cablesId } = await consoleItem();
	expect(await issue(itemId, 1, { accessories: [{ name: "Controller", quantity: 3 }] })).toEqual(
		refused("accessory_mismatch"),
	);
	expect(await issue(itemId, 1, { accessories: [{ name: "Cable", quantity: 1 }] })).toEqual(
		refused("accessory_mismatch"),
	);
	expect(
		await issue(itemId, 1, {
			accessories: [
				{ name: "Controller", quantity: 1 },
				{ name: "controller", quantity: 1 },
			],
		}),
	).toEqual(refused("invalid_input"));
	// Quantity equipment has no accessories.
	expect(
		await attempt({
			kind: "issue_quantity",
			typeId: cablesId,
			expectedRevision: 1,
			quantity: 2,
			employeeId: ids.holder,
			actualDate: "2026-11-02",
			condition: "good",
			returnRequired: true,
			accessories: [{ name: "Controller", quantity: 1 }],
		}),
	).toEqual(refused("invalid_input"));

	// Two of the item's controllers go out, the charger stays behind (left unticked).
	const issued = await ok(issue(itemId, 1, { accessories: [{ name: "controller", quantity: 2 }] }));
	expect(lines(await assignment(issued.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);

	// Later list edits change only future handouts.
	await ok(
		actions.updateEquipmentItem({
			kind: "set_item_accessories",
			requestId: crypto.randomUUID(),
			itemId,
			expectedRevision: 2,
			accessories: [{ name: "Gamepad", quantity: 4 }],
		}),
	);
	expect(lines(await assignment(issued.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);

	// Registering and issuing in one step offers the type's defaults.
	expect(
		await attempt({
			kind: "register_and_issue_individual",
			expectedRevision: 0,
			typeId,
			identifier: "CON-02",
			employeeId: ids.other,
			actualDate: "2026-11-02",
			condition: "good",
			returnRequired: true,
			accessories: [{ name: "Charger", quantity: 2 }],
		}),
	).toEqual(refused("accessory_mismatch"));
	const registered = await change({
		kind: "register_and_issue_individual",
		expectedRevision: 0,
		typeId,
		identifier: "CON-02",
		employeeId: ids.other,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		accessories: [
			{ name: "Charger", quantity: 1 },
			{ name: "Controller", quantity: 2 },
		],
	});
	expect(lines(await assignment(registered.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
		{ name: "Charger", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 1 },
	]);
});

it("releases the item when an accessory is missing and keeps the accessory owed by the former holder", async () => {
	const { itemId } = await consoleItem();
	const issued = await ok(
		issue(itemId, 1, {
			explicitDeadline: "2026-11-30",
			accessories: [
				{ name: "Controller", quantity: 2 },
				{ name: "Charger", quantity: 1 },
			],
		}),
	);
	const held = await assignment(issued.id);
	expect(
		await attempt({
			kind: "receive_individual",
			assignmentId: issued.id,
			expectedRevision: held.revision,
			actualDate: "2026-11-10",
			condition: "good",
			accessories: [{ accessoryId: held.accessories[0].id, quantity: 3 }],
		}),
	).toEqual(refused("excess_quantity"));
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: held.revision,
		actualDate: "2026-11-10",
		condition: "good",
		accessories: [{ accessoryId: held.accessories[0].id, quantity: 1 }],
	});

	const returned = await assignment(issued.id);
	expect(returned).toMatchObject({ held: false, outstanding: true, outstandingQuantity: 0 });
	expect(lines(returned)).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 1, outstandingQuantity: 1 },
		{ name: "Charger", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 1 },
	]);
	expect((await overview({ outstanding: true })).assignments.map((a) => a.id)).toEqual([issued.id]);
	expect((await overview({ overdue: true })).assignments).toEqual([]);
	clock.now = "2026-12-02T10:00:00Z";
	expect((await overview({ overdue: true })).assignments.map((a) => a.id)).toEqual([issued.id]);

	// The item is free again, offering its full list, while the former holder still owes.
	const available = (await overview()).availableItems.find((i) => i.id === itemId);
	expect(available?.accessories).toEqual([
		{ name: "Controller", quantity: 2 },
		{ name: "Charger", quantity: 1 },
	]);
	const reissued = await change({
		kind: "issue_individual",
		itemId,
		expectedRevision: available?.revision,
		employeeId: ids.other,
		actualDate: "2026-11-12",
		condition: "good",
		returnRequired: true,
		accessories: [{ name: "Controller", quantity: 2 }],
	});
	expect(lines(await assignment(reissued.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);
	expect((await assignment(issued.id)).outstanding).toBe(true);

	// The former holder sees what they still owe in My equipment.
	session.userId = "t2170a-holder";
	const mine = await actions.getMyEquipment();
	if (!mine.success) throw new Error(JSON.stringify(mine));
	expect(mine.data.assignments.find((a) => a.id === issued.id)).toMatchObject({
		outstanding: true,
		overdue: true,
		accessories: [
			{ name: "Controller", issuedQuantity: 2, receivedQuantity: 1, outstandingQuantity: 1 },
			{ name: "Charger", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 1 },
		],
	});
});

it("receives owed accessories later under the item receipt rules", async () => {
	const { itemId } = await consoleItem();
	const issued = await ok(issue(itemId, 1, { accessories: [{ name: "Controller", quantity: 2 }] }));
	let view = await assignment(issued.id);
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-10",
		condition: "good",
	});
	view = await assignment(issued.id);
	expect(view.canReceiveAccessories).toBe(true);
	const controller = view.accessories[0].id;
	const receive = (extra: Record<string, unknown>) =>
		attempt({
			kind: "receive_accessories",
			assignmentId: issued.id,
			expectedRevision: view.revision,
			actualDate: "2026-11-15",
			condition: "worn",
			accessories: [{ accessoryId: controller, quantity: 1 }],
			...extra,
		});
	expect(await receive({ actualDate: "2026-11-21" })).toEqual(refused("future_date"));
	expect(await receive({ actualDate: "2026-11-01" })).toEqual(refused("conflicting_history"));
	expect(await receive({ expectedRevision: view.revision - 1 })).toEqual(refused("stale_revision"));
	expect(await receive({ accessories: [{ accessoryId: controller, quantity: 3 }] })).toEqual(
		refused("excess_quantity"),
	);
	expect(
		await receive({ accessories: [{ accessoryId: crypto.randomUUID(), quantity: 1 }] }),
	).toEqual(refused("not_found"));
	expect(await receive({ accessories: [] })).toEqual(refused("invalid_input"));
	session.userId = "t2170a-holder";
	expect(await receive({})).toEqual(refused("forbidden"));

	session.userId = "t2170a-owner";
	const command = {
		kind: "receive_accessories",
		requestId: crypto.randomUUID(),
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-15",
		condition: "worn",
		notes: "One controller came by post",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	};
	const accepted = await actions.changeEquipment(command);
	expect(accepted).toEqual({
		success: true,
		data: { ok: true, id: issued.id, revision: view.revision + 1 },
	});
	expect(await actions.changeEquipment(command)).toEqual(accepted);
	view = await assignment(issued.id);
	expect(view.outstanding).toBe(true);
	expect(view.accessoryReceipts).toMatchObject([
		{
			name: "Controller",
			quantity: 1,
			actualDate: "2026-11-15",
			condition: "worn",
			notes: "One controller came by post",
			handoverId: null,
			actorName: "Person owner",
		},
	]);
	await change({
		kind: "receive_accessories",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-16",
		condition: "good",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	view = await assignment(issued.id);
	expect(view).toMatchObject({ outstanding: false, canReceiveAccessories: false });
	expect(lines(view)).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 2, outstandingQuantity: 0 },
	]);
	expect(
		await attempt({
			kind: "receive_accessories",
			assignmentId: issued.id,
			expectedRevision: view.revision,
			actualDate: "2026-11-16",
			condition: "good",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		}),
	).toEqual(refused("excess_quantity"));
});

it("receives owed accessories on their own only once the item is back (#2192)", async () => {
	const { itemId } = await consoleItem();
	const issued = await ok(
		issue(itemId, 1, {
			accessories: [
				{ name: "Controller", quantity: 2 },
				{ name: "Charger", quantity: 1 },
			],
		}),
	);
	let view = await assignment(issued.id);
	const [controller, charger] = view.accessories.map((line) => line.id);
	// While the employee still holds the item, only Record receipt is offered.
	expect(view.canReceiveAccessories).toBe(false);
	expect(
		await attempt({
			kind: "receive_accessories",
			assignmentId: issued.id,
			expectedRevision: view.revision,
			actualDate: "2026-11-10",
			condition: "good",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		}),
	).toEqual(refused("item_outstanding"));
	expect((await assignment(issued.id)).revision).toBe(view.revision);
	expect(lines(await assignment(issued.id))[1]).toMatchObject({ receivedQuantity: 0 });

	// Received with the item in one step.
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-10",
		condition: "good",
		accessories: [{ accessoryId: controller, quantity: 2 }],
	});
	view = await assignment(issued.id);
	expect(view.canReceiveAccessories).toBe(true);
	// The date follows the item: not before its receipt.
	const receiveCharger = (actualDate: string) =>
		attempt({
			kind: "receive_accessories",
			assignmentId: issued.id,
			expectedRevision: view.revision,
			actualDate,
			condition: "good",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		});
	expect(await receiveCharger("2026-11-09")).toEqual(refused("conflicting_history"));
	expect(await ok(receiveCharger("2026-11-10"))).toMatchObject({ revision: view.revision + 1 });
	expect((await assignment(issued.id)).outstanding).toBe(false);
});

it("refuses self-receipt of the actor's own accessories", async () => {
	const { itemId } = await consoleItem();
	const issued = await ok(
		issue(itemId, 1, {
			employeeId: ids.owner,
			accessories: [{ name: "Charger", quantity: 1 }],
		}),
	);
	const view = await assignment(issued.id);
	expect(
		await attempt({
			kind: "receive_accessories",
			assignmentId: issued.id,
			expectedRevision: view.revision,
			actualDate: "2026-11-15",
			condition: "good",
			accessories: [{ accessoryId: view.accessories[0].id, quantity: 1 }],
		}),
	).toEqual(refused("self_receipt"));
});

it("owes no accessories on equipment issued to keep", async () => {
	const { itemId } = await consoleItem();
	const issued = await ok(
		issue(itemId, 1, {
			returnRequired: false,
			accessories: [{ name: "Charger", quantity: 1 }],
		}),
	);
	const view = await assignment(issued.id);
	expect(view.outstanding).toBe(false);
	expect(lines(view)).toEqual([
		{ name: "Charger", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 0 },
	]);
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-10",
		condition: "good",
	});
	expect((await assignment(issued.id)).outstanding).toBe(false);
	expect((await overview({ outstanding: true })).assignments).toEqual([]);
});

it("keeps owed accessories under the assignment's departure-derived deadline", async () => {
	const { itemId } = await consoleItem();
	await pool.query(
		"insert into employee_employment_period(id,organization_id,employee_id,status,started_at,start_provenance) values('21700000-0000-4000-8000-000000000100','t2170a-org',$1,'open','2026-01-01Z','recorded')",
		[ids.leaver],
	);
	const issued = await ok(
		issue(itemId, 1, {
			employeeId: ids.leaver,
			accessories: [{ name: "Charger", quantity: 1 }],
		}),
	);
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: (await assignment(issued.id)).revision,
		actualDate: "2026-11-10",
		condition: "good",
	});
	const { db } = await import("@/db");
	const { createDepartureCommands } = await import("@/lib/employee-lifecycle/commands");
	const { createDepartureClockOut } = await import("@/lib/employee-lifecycle/clock-out");
	const { parseInstant } = await import("@/lib/datetime/temporal-core");
	await createDepartureCommands({
		db,
		clock: { nowInstant: () => parseInstant(clock.now) },
		clockOut: createDepartureClockOut(),
	}).scheduleDeparture(
		{ userId: "t2170a-owner", organizationId: "t2170a-org" },
		{
			employeeId: ids.leaver,
			requestId: crypto.randomUUID(),
			expectedRevision: null,
			lastWorkingDay: "2026-11-25",
			replacementEmployeeId: null,
			acknowledgeUnassignedDuties: true,
		},
	);
	const view = await assignment(issued.id);
	expect(view).toMatchObject({ explicitDeadline: null, outstanding: true, overdue: false });
	expect(view.effectiveDeadline).not.toBeNull();
	clock.now = "2026-12-20T10:00:00Z";
	expect((await overview({ overdue: true })).assignments.map((a) => a.id)).toEqual([issued.id]);
});
