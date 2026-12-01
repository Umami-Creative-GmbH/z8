/**
 * #2167: correcting an individually identified item's identifier, serial number
 * and type after registration, under the item's availability authority.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { pdfPageTexts, pdfQrCodeTexts } from "./label-pdf.test.fixture";

const session = vi.hoisted(() => ({
	userId: "t2167i-owner",
	organizationId: "t2167i-org",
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
	holder: "21670000-0000-4000-8000-000000000001",
	other: "21670000-0000-4000-8000-000000000002",
	officer: "21670000-0000-4000-8000-000000000003",
	foreign: "21670000-0000-4000-8000-000000000004",
};

async function clean() {
	await pool.query("delete from audit_log where organization_id like 't2167i-%'");
	await pool.query("delete from organization where id like 't2167i-%'");
	await pool.query('delete from "user" where id like $1', ["t2167i-%"]);
}
beforeAll(async () => {
	await clean();
	for (const org of ["t2167i-org", "t2167i-other"])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
			[org],
		);
	for (const [name, org, role, employeeId] of [
		["owner", "t2167i-org", "owner", null],
		["admin", "t2167i-org", "admin", null],
		["holder", "t2167i-org", "member", ids.holder],
		["other", "t2167i-org", "member", ids.other],
		["officer", "t2167i-org", "member", ids.officer],
		["foreign", "t2167i-other", "owner", ids.foreign],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2167i-${name}`, `Person ${name}`, `${name}@t2167i.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2167i-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,$3,'employee',true,now())",
				[employeeId, `t2167i-${name}`, org],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2167i-owner";
	session.organizationId = "t2167i-org";
	clock.now = "2026-11-20T10:00:00Z";
	await pool.query("delete from audit_log where organization_id like 't2167i-%'");
	for (const org of ["t2167i-org", "t2167i-other"])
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
	await pool.query("update organization set equipment_enabled=true where id like 't2167i-%'");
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
const change = (input: Record<string, unknown>) =>
	ok(actions.changeEquipment({ requestId: crypto.randomUUID(), ...input }));

/** A laptop type with the given items, a phone type, an archived type and a cable quantity type. */
async function register(identifiers: string[]) {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const individual = (name: string) =>
		setup({ kind: "create_type", name, trackingMode: "individual", defaultReturnRequired: true });
	const laptop = await individual("Laptop");
	const phone = await individual("Phone");
	const retired = await individual("Old tablet");
	await setup({ kind: "archive_type", id: retired.id, expectedRevision: retired.revision });
	const cables = await setup({
		kind: "create_type",
		name: "USB cable",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	const items: string[] = [];
	for (const identifier of identifiers)
		items.push(
			(await setup({ kind: "register_item", typeId: laptop.id, identifier, serialNumber: "SN-1" }))
				.id,
		);
	return {
		items,
		laptopId: laptop.id,
		phoneId: phone.id,
		archivedTypeId: retired.id,
		cablesId: cables.id,
	};
}
const update = (input: Record<string, unknown>) =>
	actions.updateEquipmentItem({ kind: "update_item", requestId: crypto.randomUUID(), ...input });
async function item(itemId: string) {
	const result = await actions.getEquipmentItem(itemId);
	if (!result.success || result.data.kind !== "item") throw new Error(JSON.stringify(result));
	return result.data.item;
}

it("corrects an item's identifier and serial number and shows the current values", async () => {
	const { items, laptopId } = await register(["LAP-O1"]);
	const itemId = items[0] as string;

	expect(
		await update({
			itemId,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: "LAP-01",
			serialNumber: "SN-123",
		}),
	).toEqual({ success: true, data: { ok: true, id: itemId, revision: 2 } });

	expect(await item(itemId)).toMatchObject({
		identifier: "LAP-01",
		serialNumber: "SN-123",
		typeId: laptopId,
		revision: 2,
	});
});

it("keeps identifiers unique within the organization and releases the corrected-away value", async () => {
	const { items, laptopId } = await register(["LAP-01", "LAP-02"]);
	const [first, second] = items as [string, string];

	expect(
		await update({
			itemId: second,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: " lap-01 ",
			serialNumber: "",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "identifier_taken" } });

	await ok(
		update({
			itemId: first,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: "LAP-11",
			serialNumber: "",
		}),
	);
	// The old value is free again, for another item and for a new registration.
	await ok(
		update({
			itemId: second,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: "LAP-01",
			serialNumber: "",
		}),
	);
	await setup({ kind: "register_item", typeId: laptopId, identifier: "LAP-02" });
	expect((await item(first)).serialNumber).toBeNull();
	// Another organization's identifiers never collide.
	session.userId = "t2167i-foreign";
	session.organizationId = "t2167i-other";
	const foreign = await register(["LAP-99"]);
	await ok(
		update({
			itemId: foreign.items[0],
			expectedRevision: 1,
			typeId: foreign.laptopId,
			identifier: "LAP-11",
			serialNumber: "",
		}),
	);
});

const issue = (itemId: string, employeeId: string, expectedRevision = 1) =>
	change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision,
		actualDate: "2026-11-01",
		condition: "good",
		returnRequired: true,
	});

it("changes the type only to another active individual type while the item was never issued", async () => {
	const { items, laptopId, phoneId, archivedTypeId, cablesId } = await register(["LAP-01"]);
	const itemId = items[0] as string;
	const retype = (typeId: string, expectedRevision = 1) =>
		update({ itemId, expectedRevision, typeId, identifier: "LAP-01", serialNumber: "SN-1" });

	expect(await retype(archivedTypeId)).toEqual({
		success: true,
		data: { ok: false, reason: "archived" },
	});
	expect(await retype(cablesId)).toEqual({
		success: true,
		data: { ok: false, reason: "individual_required" },
	});
	expect(await retype("21670000-0000-4000-8000-0000000000ff")).toEqual({
		success: true,
		data: { ok: false, reason: "not_found" },
	});
	const before = await actions.getEquipmentItem(itemId);
	expect(before).toMatchObject({
		success: true,
		data: {
			item: { typeFixed: false },
			typeOptions: [
				{ id: laptopId, name: "Laptop" },
				{ id: phoneId, name: "Phone" },
			],
		},
	});
	await ok(retype(phoneId));
	expect((await item(itemId)).typeName).toBe("Phone");
	// The phone type now holds an item, so its tracking mode is fixed.
	const phone = (await actions.getEquipmentSetup()) as {
		success: true;
		data: { types: { id: string; revision: number }[] };
	};
	const phoneRevision = phone.data.types.find((t) => t.id === phoneId)?.revision;
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: phoneId,
			expectedRevision: phoneRevision,
			name: "Phone",
			trackingMode: "quantity",
			defaultReturnRequired: true,
		}),
	).toEqual({ success: true, data: { ok: false, reason: "tracking_mode_fixed" } });

	await issue(itemId, ids.holder, 2);
	const issued = await item(itemId);
	expect(issued.typeFixed).toBe(true);
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({ data: { typeOptions: [] } });
	const settings = await actions.getEquipmentSetup();
	expect(settings).toMatchObject({
		success: true,
		data: { items: [{ id: itemId, typeFixed: true }] },
	});
	expect(await retype(laptopId, issued.revision)).toEqual({
		success: true,
		data: { ok: false, reason: "type_fixed" },
	});
	// Identifier and serial still correct while it is issued.
	await ok(
		update({
			itemId,
			expectedRevision: issued.revision,
			typeId: phoneId,
			identifier: "PHN-01",
			serialNumber: "SN-9",
		}),
	);
	const holderView = await (async () => {
		session.userId = "t2167i-holder";
		const mine = await actions.getMyEquipment();
		session.userId = "t2167i-owner";
		return mine;
	})();
	expect(holderView).toMatchObject({
		success: true,
		data: { assignments: [{ identifier: "PHN-01", serialNumber: "SN-9" }] },
	});
});

it("keeps the type fixed after retention cleanup removed the item's issue history", async () => {
	const { items, phoneId } = await register(["LAP-01"]);
	const itemId = items[0] as string;
	const assignment = await issue(itemId, ids.holder);
	await change({
		kind: "receive_individual",
		assignmentId: assignment.id,
		expectedRevision: assignment.revision,
		actualDate: "2026-11-02",
		condition: "good",
	});
	clock.now = "2029-01-01T10:00:00Z";
	const { runEquipmentRetentionJob } = await import("@/lib/jobs/equipment-retention");
	expect((await runEquipmentRetentionJob()).deletedCount).toBeGreaterThan(0);

	const current = await item(itemId);
	expect(
		await update({
			itemId,
			expectedRevision: current.revision,
			typeId: phoneId,
			identifier: "LAP-01",
			serialNumber: "SN-1",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "type_fixed" } });
});

it("keeps the type fixed when a retained assignment is the only evidence of issuance", async () => {
	const { items, phoneId } = await register(["LAP-01"]);
	const itemId = items[0] as string;
	const assignment = await issue(itemId, ids.holder);
	await change({
		kind: "receive_individual",
		assignmentId: assignment.id,
		expectedRevision: assignment.revision,
		actualDate: "2026-11-02",
		condition: "good",
	});
	// Data without a recorded latest handover date (for example, an unknown
	// historical date): only the retained assignment shows the item was issued.
	await pool.query(
		"update equipment_item set last_handover_date=null, in_custody=false where organization_id='t2167i-org' and id=$1",
		[itemId],
	);
	expect(
		(
			await pool.query(
				"select count(*)::int as n from equipment_item_custody_history where organization_id='t2167i-org' and item_id=$1",
				[itemId],
			)
		).rows[0].n,
	).toBe(0);

	const current = await item(itemId);
	expect(current.typeFixed).toBe(true);
	expect(await actions.getEquipmentItem(itemId)).toMatchObject({ data: { typeOptions: [] } });
	expect(await actions.getEquipmentSetup()).toMatchObject({
		success: true,
		data: { items: [{ id: itemId, typeFixed: true }] },
	});
	expect(
		await update({
			itemId,
			expectedRevision: current.revision,
			typeId: phoneId,
			identifier: "LAP-01",
			serialNumber: "SN-1",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "type_fixed" } });
});

it("refuses archived items and stale revisions, corrects retired items, and replays accepted requests", async () => {
	const { items, laptopId } = await register(["LAP-01", "LAP-02"]);
	const [archived, retired] = items as [string, string];
	await setup({ kind: "archive_item", id: archived, expectedRevision: 1 });
	expect(
		await update({
			itemId: archived,
			expectedRevision: 2,
			typeId: laptopId,
			identifier: "LAP-03",
			serialNumber: "",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "archived" } });

	await change({ kind: "retire_item", itemId: retired, expectedRevision: 1 });
	const correction = {
		kind: "update_item",
		requestId: crypto.randomUUID(),
		itemId: retired,
		expectedRevision: 2,
		typeId: laptopId,
		identifier: "LAP-20",
		serialNumber: "",
	};
	const accepted = { success: true, data: { ok: true, id: retired, revision: 3 } };
	expect(await actions.updateEquipmentItem(correction)).toEqual(accepted);
	// The same actor and payload replay; a different payload or actor conflicts.
	expect(await actions.updateEquipmentItem(correction)).toEqual(accepted);
	expect(await actions.updateEquipmentItem({ ...correction, identifier: "LAP-21" })).toEqual({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});
	session.userId = "t2167i-admin";
	expect(await actions.updateEquipmentItem(correction)).toEqual({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});
	expect(
		await update({
			itemId: retired,
			expectedRevision: 2,
			typeId: laptopId,
			identifier: "LAP-22",
			serialNumber: "",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "stale_revision" } });
	expect(
		await update({
			itemId: retired,
			expectedRevision: 3,
			typeId: laptopId,
			identifier: "",
			serialNumber: "",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "invalid_input" } });
	expect((await item(retired)).identifier).toBe("LAP-20");
});

it("lets owners, admins and covering officers correct items and refuses everyone else", async () => {
	const { items, laptopId } = await register(["LAP-01", "LAP-02"]);
	const [covered, outside] = items as [string, string];
	await issue(covered, ids.other);
	await issue(outside, ids.holder);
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
	const correct = (itemId: string, identifier: string) =>
		update({ itemId, expectedRevision: 2, typeId: laptopId, identifier, serialNumber: "" });
	const refused = { success: false, code: "AuthorizationError" };

	session.userId = "t2167i-officer";
	await ok(correct(covered, "LAP-11"));
	expect(await correct(outside, "LAP-12")).toMatchObject(refused);
	session.userId = "t2167i-holder";
	expect(await correct(outside, "LAP-12")).toMatchObject(refused);
	session.userId = "t2167i-foreign";
	session.organizationId = "t2167i-other";
	expect(await correct(outside, "LAP-12")).toMatchObject(refused);
	session.organizationId = "t2167i-org";
	session.userId = "t2167i-admin";
	await ok(correct(outside, "LAP-12"));
	session.userId = "t2167i-owner";
	await pool.query("update organization set equipment_enabled=false where id='t2167i-org'");
	expect(
		await update({
			itemId: outside,
			expectedRevision: 3,
			typeId: laptopId,
			identifier: "LAP-13",
			serialNumber: "",
		}),
	).toMatchObject(refused);
});

it("records old and new values in the audit log and keeps the label resolving the item", async () => {
	const { items, laptopId, phoneId } = await register(["LAP-O1"]);
	const itemId = items[0] as string;
	await ok(
		update({
			itemId,
			expectedRevision: 1,
			typeId: phoneId,
			identifier: "PHN-01",
			serialNumber: "",
		}),
	);

	const audit = await pool.query(
		"select entity_type, entity_id, performed_by, action, changes from audit_log where organization_id='t2167i-org' and entity_id=$1 and action='equipment.item_updated'",
		[itemId],
	);
	expect(audit.rows).toHaveLength(1);
	expect(audit.rows[0]).toMatchObject({
		entity_type: "equipment_item",
		entity_id: itemId,
		performed_by: "t2167i-owner",
		action: "equipment.item_updated",
	});
	expect(JSON.parse(audit.rows[0].changes)).toEqual({
		before: { identifier: "LAP-O1", serialNumber: "SN-1", typeId: laptopId },
		after: { identifier: "PHN-01", serialNumber: null, typeId: phoneId },
	});

	const printed = await actions.printEquipmentLabels({
		itemIds: [itemId],
		layout: "single",
		startPosition: 1,
	});
	if (!printed.success) throw new Error(JSON.stringify(printed));
	const pdf = Buffer.from(printed.data.pdf, "base64");
	expect(pdfQrCodeTexts(pdf)).toEqual([`https://app.z8.example/equipment/items/${itemId}`]);
	expect((await pdfPageTexts(pdf))[0]).toContain("PHN-01");
});

it("supports reasoned usable-until date corrections, enforces retired/archived/authority rules, and restores issue eligibility (#2183)", async () => {
	const { items, laptopId } = await register(["EXP-01", "EXP-02", "EXP-RET", "EXP-ARC"]);
	const [expiredId, otherId, retiredId, archivedId] = items as [string, string, string, string];

	// 1. Setting a usable-until date where none existed succeeds without a reason.
	const setInitial = await ok(
		update({
			itemId: expiredId,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: "EXP-01",
			serialNumber: "SN-1",
			usableUntilDate: "2026-11-19",
		}),
	);
	expect(setInitial.revision).toBe(2);
	expect(await item(expiredId)).toMatchObject({
		usableUntilDate: "2026-11-19",
		pastUsableUntil: true,
	});
	// Item is now past usable-until date (today is 2026-11-20) and cannot be issued.
	expect(
		await actions.changeEquipment({
			kind: "issue_individual",
			requestId: crypto.randomUUID(),
			itemId: expiredId,
			expectedRevision: 2,
			employeeId: ids.holder,
			actualDate: "2026-11-20",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline: null,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "item_past_usable_until" } });

	// 2. Changing or clearing an already-set usable-until date without a non-empty trimmed reason is refused.
	for (const badReason of [undefined, "", "   "]) {
		expect(
			await update({
				itemId: expiredId,
				expectedRevision: 2,
				typeId: laptopId,
				identifier: "EXP-01",
				serialNumber: "SN-1",
				usableUntilDate: "2026-11-20",
				...(badReason !== undefined ? { reason: badReason } : {}),
			}),
		).toEqual({ success: true, data: { ok: false, reason: "reason_required" } });
		expect(
			await update({
				itemId: expiredId,
				expectedRevision: 2,
				typeId: laptopId,
				identifier: "EXP-01",
				serialNumber: "SN-1",
				usableUntilDate: null,
				...(badReason !== undefined ? { reason: badReason } : {}),
			}),
		).toEqual({ success: true, data: { ok: false, reason: "reason_required" } });
	}

	// 3. Extending past date to organization-local today with a reason succeeds, audits before/after/reason, replays idempotently, and restores issue eligibility.
	const extendRequestId = crypto.randomUUID();
	const extendPayload = {
		kind: "update_item",
		requestId: extendRequestId,
		itemId: expiredId,
		expectedRevision: 2,
		typeId: laptopId,
		identifier: "EXP-01",
		serialNumber: "SN-1",
		usableUntilDate: "2026-11-20",
		reason: "  Recertified by manufacturer through Nov 20  ",
	};
	const extended = await ok(actions.updateEquipmentItem(extendPayload));
	expect(extended.revision).toBe(3);
	// Exact replay returns the same outcome without duplicating audit log rows.
	expect(await actions.updateEquipmentItem(extendPayload)).toEqual({
		success: true,
		data: extended,
	});
	// Conflicting payload on same requestId returns request_conflict.
	expect(
		await actions.updateEquipmentItem({ ...extendPayload, reason: "Different reason" }),
	).toEqual({ success: true, data: { ok: false, reason: "request_conflict" } });

	const auditRows = (
		await pool.query(
			"select changes from audit_log where organization_id='t2167i-org' and entity_id=$1 and action='equipment.item_updated' order by timestamp asc, id asc",
			[expiredId],
		)
	).rows;
	expect(auditRows).toHaveLength(2);
	expect(JSON.parse(auditRows[0].changes)).toEqual({
		before: { identifier: "EXP-01", serialNumber: "SN-1", typeId: laptopId, usableUntilDate: null },
		after: {
			identifier: "EXP-01",
			serialNumber: "SN-1",
			typeId: laptopId,
			usableUntilDate: "2026-11-19",
		},
	});
	expect(JSON.parse(auditRows[1].changes)).toEqual({
		before: {
			identifier: "EXP-01",
			serialNumber: "SN-1",
			typeId: laptopId,
			usableUntilDate: "2026-11-19",
		},
		after: {
			identifier: "EXP-01",
			serialNumber: "SN-1",
			typeId: laptopId,
			usableUntilDate: "2026-11-20",
		},
		reason: "Recertified by manufacturer through Nov 20",
	});

	// No readiness events were created and the item is immediately issuable again.
	expect(
		(
			await pool.query(
				"select count(*)::int as c from equipment_item_readiness_event where item_id=$1",
				[expiredId],
			)
		).rows[0].c,
	).toBe(0);
	const overview = await actions.getEquipmentOverview({});
	if (!overview.success) throw new Error("Expected overview");
	expect(overview.data.availableItems.map((candidate) => candidate.id)).toContain(expiredId);
	await issue(expiredId, ids.holder, 3);

	// 4. Covering officer can clear an existing date with a reason; out-of-scope officer gets AuthorizationError.
	await ok(
		update({
			itemId: otherId,
			expectedRevision: 1,
			typeId: laptopId,
			identifier: "EXP-02",
			serialNumber: "SN-1",
			usableUntilDate: "2026-12-31",
			reason: "Initial inspection date",
		}),
	);
	await issue(otherId, ids.other, 2);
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
	session.userId = "t2167i-officer";
	// Out-of-scope item (held by ids.holder) -> AuthorizationError.
	expect(
		await update({
			itemId: expiredId,
			expectedRevision: 4,
			typeId: laptopId,
			identifier: "EXP-01",
			serialNumber: "SN-1",
			usableUntilDate: null,
			reason: "Out of scope attempt",
		}),
	).toMatchObject({ success: false, code: "AuthorizationError" });
	// Covered item (held by ids.other) -> clearing with reason succeeds.
	const cleared = await ok(
		update({
			itemId: otherId,
			expectedRevision: 3,
			typeId: laptopId,
			identifier: "EXP-02",
			serialNumber: "SN-1",
			usableUntilDate: null,
			reason: "No expiry applies to this model",
		}),
	);
	expect(cleared.revision).toBe(4);
	expect(await item(otherId)).toMatchObject({ usableUntilDate: null, pastUsableUntil: false });

	// 5. Retired and archived items refuse usable-until date edits.
	session.userId = "t2167i-owner";
	await change({ kind: "retire_item", itemId: retiredId, expectedRevision: 1 });
	expect(
		await update({
			itemId: retiredId,
			expectedRevision: 2,
			typeId: laptopId,
			identifier: "EXP-RET",
			serialNumber: "SN-1",
			usableUntilDate: "2027-01-01",
			reason: "Should refuse on retired",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "item_retired" } });
	// Identifier typo correction on a retired item without changing usableUntilDate still works.
	await ok(
		update({
			itemId: retiredId,
			expectedRevision: 2,
			typeId: laptopId,
			identifier: "EXP-RET-FIXED",
			serialNumber: "SN-1",
		}),
	);

	await setup({ kind: "archive_item", id: archivedId, expectedRevision: 1 });
	expect(
		await update({
			itemId: archivedId,
			expectedRevision: 2,
			typeId: laptopId,
			identifier: "EXP-ARC",
			serialNumber: "SN-1",
			usableUntilDate: "2027-01-01",
			reason: "Should refuse on archived",
		}),
	).toEqual({ success: true, data: { ok: false, reason: "archived" } });
});
