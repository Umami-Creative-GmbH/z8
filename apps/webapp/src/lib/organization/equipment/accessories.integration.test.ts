/**
 * #2169: equipment accessory lists (ADR 0016). Owners and admins maintain an
 * individually tracked type's defaults; new items copy them; staff with authority
 * over an item maintain its own list. Handing accessories out is #2170.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2169a-owner",
	organizationId: "t2169a-org",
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
	holder: "21690000-0000-4000-8000-000000000001",
	other: "21690000-0000-4000-8000-000000000002",
	officer: "21690000-0000-4000-8000-000000000003",
	foreign: "21690000-0000-4000-8000-000000000004",
	admin: "21690000-0000-4000-8000-000000000005",
};

async function clean() {
	await pool.query("delete from audit_log where organization_id like 't2169a-%'");
	await pool.query("delete from organization where id like 't2169a-%'");
	await pool.query('delete from "user" where id like $1', ["t2169a-%"]);
}
beforeAll(async () => {
	await clean();
	for (const org of ["t2169a-org", "t2169a-other"])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
			[org],
		);
	for (const [name, org, role, employeeId] of [
		["owner", "t2169a-org", "owner", null],
		["admin", "t2169a-org", "admin", ids.admin],
		["holder", "t2169a-org", "member", ids.holder],
		["other", "t2169a-org", "member", ids.other],
		["officer", "t2169a-org", "member", ids.officer],
		["foreign", "t2169a-other", "owner", ids.foreign],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2169a-${name}`, `Person ${name}`, `${name}@t2169a.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2169a-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,$3,'employee',true,now())",
				[employeeId, `t2169a-${name}`, org],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2169a-owner";
	session.organizationId = "t2169a-org";
	clock.now = "2026-11-20T10:00:00Z";
	await pool.query("delete from audit_log where organization_id like 't2169a-%'");
	for (const org of ["t2169a-org", "t2169a-other"])
		for (const table of [
			"equipment_officer_grant",
			"equipment_assignment",
			"equipment_item_custody_history",
			"equipment_item_readiness_event",
			"equipment_command",
			"equipment_setup_command",
			"equipment_item",
			"equipment_type",
			"equipment_policy",
		])
			await pool.query(`delete from ${table} where organization_id=$1`, [org]);
	await pool.query("update organization set equipment_enabled=true where id like 't2169a-%'");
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
const setDefaults = (input: Record<string, unknown>) =>
	actions.changeEquipmentSetup({
		kind: "set_type_accessories",
		requestId: crypto.randomUUID(),
		...input,
	});
async function setupView() {
	const result = await actions.getEquipmentSetup();
	if (!result.success) throw new Error(JSON.stringify(result));
	return result.data;
}
async function typeOf(typeId: string) {
	const type = (await setupView()).types.find((t) => t.id === typeId);
	if (!type) throw new Error(`type ${typeId} missing`);
	return type;
}

/** A console type, a cable quantity type and an archived individual type. */
async function types() {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const consoles = await setup({
		kind: "create_type",
		name: "Console",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const cables = await setup({
		kind: "create_type",
		name: "USB cable",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	const tablet = await setup({
		kind: "create_type",
		name: "Old tablet",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setup({ kind: "archive_type", id: tablet.id, expectedRevision: tablet.revision });
	return { consoleId: consoles.id, cablesId: cables.id, archivedTypeId: tablet.id };
}

it("lets owners and admins maintain an individual type's default accessories", async () => {
	const { consoleId } = await types();
	expect((await typeOf(consoleId)).accessories).toEqual([]);

	expect(
		await setDefaults({
			id: consoleId,
			expectedRevision: 1,
			accessories: [
				{ name: " Controller ", quantity: 2 },
				{ name: "HDMI cable", quantity: 1 },
			],
		}),
	).toEqual({ success: true, data: { ok: true, id: consoleId, revision: 2 } });
	expect(await typeOf(consoleId)).toMatchObject({
		revision: 2,
		accessories: [
			{ name: "Controller", quantity: 2 },
			{ name: "HDMI cable", quantity: 1 },
		],
	});

	// Rename, re-count and remove in one list, as an admin.
	session.userId = "t2169a-admin";
	await ok(
		setDefaults({
			id: consoleId,
			expectedRevision: 2,
			accessories: [{ name: "Gamepad", quantity: 3 }],
		}),
	);
	expect((await typeOf(consoleId)).accessories).toEqual([{ name: "Gamepad", quantity: 3 }]);
});

it("refuses type defaults on quantity and archived types, invalid lists, stale revisions and non-admins, and replays", async () => {
	const { consoleId, cablesId, archivedTypeId } = await types();
	const one = [{ name: "Charger", quantity: 1 }];
	expect(await setDefaults({ id: cablesId, expectedRevision: 1, accessories: one })).toEqual({
		success: true,
		data: { ok: false, reason: "individual_required" },
	});
	expect(await setDefaults({ id: archivedTypeId, expectedRevision: 2, accessories: one })).toEqual({
		success: true,
		data: { ok: false, reason: "archived" },
	});
	for (const accessories of [
		[{ name: "  ", quantity: 1 }],
		[{ name: "Charger", quantity: 0 }],
		[{ name: "Charger", quantity: 1.5 }],
		[
			{ name: "Charger", quantity: 1 },
			{ name: " CHARGER", quantity: 2 },
		],
	])
		expect(await setDefaults({ id: consoleId, expectedRevision: 1, accessories })).toEqual({
			success: true,
			data: { ok: false, reason: "invalid_input" },
		});

	const command = {
		kind: "set_type_accessories",
		requestId: crypto.randomUUID(),
		id: consoleId,
		expectedRevision: 1,
		accessories: one,
	};
	const accepted = { success: true, data: { ok: true, id: consoleId, revision: 2 } };
	expect(await actions.changeEquipmentSetup(command)).toEqual(accepted);
	expect(await actions.changeEquipmentSetup(command)).toEqual(accepted);
	expect(await setDefaults({ id: consoleId, expectedRevision: 1, accessories: [] })).toEqual({
		success: true,
		data: { ok: false, reason: "stale_revision" },
	});
	// An unused type with defaults cannot become quantity equipment.
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: consoleId,
			expectedRevision: 2,
			name: "Console",
			trackingMode: "quantity",
			defaultReturnRequired: true,
		}),
	).toEqual({ success: true, data: { ok: false, reason: "individual_required" } });

	for (const userId of ["t2169a-officer", "t2169a-holder"]) {
		session.userId = userId;
		expect(
			await setDefaults({ id: consoleId, expectedRevision: 2, accessories: [] }),
		).toMatchObject({ success: false, code: "AuthorizationError" });
	}
	session.userId = "t2169a-foreign";
	session.organizationId = "t2169a-other";
	expect(await setDefaults({ id: consoleId, expectedRevision: 2, accessories: [] })).toEqual({
		success: true,
		data: { ok: false, reason: "not_found" },
	});
	session.userId = "t2169a-owner";
	session.organizationId = "t2169a-org";
	expect((await typeOf(consoleId)).accessories).toEqual(one);
});

const change = (input: Record<string, unknown>) =>
	ok(actions.changeEquipment({ requestId: crypto.randomUUID(), ...input }));
async function item(itemId: string) {
	const result = await actions.getEquipmentItem(itemId);
	if (!result.success || result.data.kind !== "item") throw new Error(JSON.stringify(result));
	return result.data.item;
}

it("copies the type's current defaults onto every newly registered item and never rewrites existing items", async () => {
	const { consoleId } = await types();
	const before = await setup({ kind: "register_item", typeId: consoleId, identifier: "CON-00" });
	await ok(
		setDefaults({
			id: consoleId,
			expectedRevision: 2,
			accessories: [{ name: "Controller", quantity: 2 }],
		}),
	);
	const registered = await setup({
		kind: "register_item",
		typeId: consoleId,
		identifier: "CON-01",
	});
	const issued = await change({
		kind: "register_and_issue_individual",
		expectedRevision: 0,
		typeId: consoleId,
		identifier: "CON-02",
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
	});
	const historical = await change({
		kind: "register_historical_individual",
		expectedRevision: 0,
		typeId: consoleId,
		identifier: "CON-03",
		employeeId: ids.other,
		actualDate: "2026-10-01",
		condition: "good",
		returnRequired: true,
	});
	const itemOf = async (assignmentId: string) => {
		const result = await actions.getEquipmentAssignment(assignmentId);
		if (!result.success) throw new Error(JSON.stringify(result));
		return result.data.assignments[0]?.itemId as string;
	};

	expect((await item(before.id)).accessories).toEqual([]);
	for (const itemId of [registered.id, await itemOf(issued.id), await itemOf(historical.id)])
		expect((await item(itemId)).accessories).toEqual([{ name: "Controller", quantity: 2 }]);

	await ok(
		setDefaults({
			id: consoleId,
			expectedRevision: (await typeOf(consoleId)).revision,
			accessories: [{ name: "Charger", quantity: 1 }],
		}),
	);
	expect((await item(registered.id)).accessories).toEqual([{ name: "Controller", quantity: 2 }]);
	expect((await setupView()).items.find((i) => i.id === registered.id)?.accessories).toEqual([
		{ name: "Controller", quantity: 2 },
	]);
});

const setItemAccessories = (input: Record<string, unknown>) =>
	actions.updateEquipmentItem({
		kind: "set_item_accessories",
		requestId: crypto.randomUUID(),
		...input,
	});

it("lets owners, admins and covering officers edit an item's own list, with revisions, replay and audit", async () => {
	const { consoleId } = await types();
	await ok(
		setDefaults({
			id: consoleId,
			expectedRevision: 1,
			accessories: [{ name: "Controller", quantity: 2 }],
		}),
	);
	const covered = await setup({ kind: "register_item", typeId: consoleId, identifier: "CON-01" });
	const outside = await setup({ kind: "register_item", typeId: consoleId, identifier: "CON-02" });
	await change({
		kind: "issue_individual",
		itemId: covered.id,
		employeeId: ids.other,
		expectedRevision: 1,
		actualDate: "2026-11-01",
		condition: "good",
		returnRequired: true,
	});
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
	const three = [
		{ name: "Controller", quantity: 3 },
		{ name: "Charger", quantity: 1 },
	];

	session.userId = "t2169a-officer";
	const command = {
		kind: "set_item_accessories",
		requestId: crypto.randomUUID(),
		itemId: covered.id,
		expectedRevision: 2,
		accessories: [
			{ name: " Controller", quantity: 3 },
			{ name: "Charger", quantity: 1 },
		],
	};
	const accepted = { success: true, data: { ok: true, id: covered.id, revision: 3 } };
	expect(await actions.updateEquipmentItem(command)).toEqual(accepted);
	expect(await actions.updateEquipmentItem(command)).toEqual(accepted);
	expect(await actions.updateEquipmentItem({ ...command, accessories: [] })).toEqual({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});
	expect(
		await setItemAccessories({ itemId: covered.id, expectedRevision: 2, accessories: [] }),
	).toEqual({ success: true, data: { ok: false, reason: "stale_revision" } });
	expect(
		await setItemAccessories({
			itemId: covered.id,
			expectedRevision: 3,
			accessories: [
				{ name: "Charger", quantity: 1 },
				{ name: "charger", quantity: 1 },
			],
		}),
	).toEqual({ success: true, data: { ok: false, reason: "invalid_input" } });
	const refused = { success: false, code: "AuthorizationError" };
	expect(
		await setItemAccessories({ itemId: outside.id, expectedRevision: 1, accessories: [] }),
	).toMatchObject(refused);
	session.userId = "t2169a-holder";
	expect(
		await setItemAccessories({ itemId: covered.id, expectedRevision: 3, accessories: [] }),
	).toMatchObject(refused);
	session.userId = "t2169a-foreign";
	session.organizationId = "t2169a-other";
	expect(
		await setItemAccessories({ itemId: covered.id, expectedRevision: 3, accessories: [] }),
	).toMatchObject(refused);
	session.organizationId = "t2169a-org";

	session.userId = "t2169a-owner";
	expect((await item(covered.id)).accessories).toEqual(three);
	// The type's defaults are unaffected by an item's own list.
	expect((await typeOf(consoleId)).accessories).toEqual([{ name: "Controller", quantity: 2 }]);
	session.userId = "t2169a-admin";
	await ok(setItemAccessories({ itemId: outside.id, expectedRevision: 1, accessories: [] }));
	expect((await item(outside.id)).accessories).toEqual([]);

	const audit = await pool.query(
		"select performed_by, changes from audit_log where organization_id='t2169a-org' and entity_id=$1 and action='equipment.item_updated'",
		[covered.id],
	);
	expect(audit.rows).toHaveLength(1);
	expect(audit.rows[0].performed_by).toBe("t2169a-officer");
	expect(JSON.parse(audit.rows[0].changes)).toEqual({
		before: { accessories: [{ name: "Controller", quantity: 2 }] },
		after: { accessories: three },
	});
});

it("keeps archived items and items of archived types read-only", async () => {
	const { consoleId } = await types();
	const archived = await setup({ kind: "register_item", typeId: consoleId, identifier: "CON-01" });
	const ofArchivedType = await setup({
		kind: "register_item",
		typeId: consoleId,
		identifier: "CON-02",
	});
	await setup({ kind: "archive_item", id: archived.id, expectedRevision: 1 });
	expect(
		await setItemAccessories({ itemId: archived.id, expectedRevision: 2, accessories: [] }),
	).toEqual({ success: true, data: { ok: false, reason: "archived" } });
	const type = await typeOf(consoleId);
	expect((await item(ofArchivedType.id)).typeArchived).toBe(false);
	await setup({ kind: "archive_type", id: consoleId, expectedRevision: type.revision });
	expect((await item(ofArchivedType.id)).typeArchived).toBe(true);
	expect(
		await setDefaults({ id: consoleId, expectedRevision: type.revision + 1, accessories: [] }),
	).toEqual({ success: true, data: { ok: false, reason: "archived" } });
	expect(
		await setItemAccessories({
			itemId: ofArchivedType.id,
			expectedRevision: 1,
			accessories: [{ name: "Charger", quantity: 1 }],
		}),
	).toEqual({ success: true, data: { ok: false, reason: "archived" } });
});
