/**
 * #2171 (ADR 0016): owed equipment accessories end the way an item's return obligation
 * can (lost or return waived by an owner or admin, later recovery), and issue and
 * receipt corrections amend accessory counts with before and after snapshots.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2171a-owner",
	organizationId: "t2171a-org",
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
	holder: "21710000-0000-4000-8000-000000000001",
	admin: "21710000-0000-4000-8000-000000000002",
	owner: "21710000-0000-4000-8000-000000000003",
	officer: "21710000-0000-4000-8000-000000000004",
};

async function clean() {
	await pool.query("delete from audit_log where organization_id like 't2171a-%'");
	await pool.query("delete from organization where id like 't2171a-%'");
	await pool.query('delete from "user" where id like $1', ["t2171a-%"]);
}
beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2171a-org','t2171a-org','t2171a-org','Europe/Berlin',true,now())",
	);
	for (const [name, role, employeeId] of [
		["owner", "owner", ids.owner],
		["admin", "admin", ids.admin],
		["holder", "member", ids.holder],
		["officer", "member", ids.officer],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2171a-${name}`, `Person ${name}`, `${name}@t2171a.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2171a-org',$2,'approved',now())",
			[`t2171a-${name}`, role],
		);
		await pool.query(
			"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,'t2171a-org','employee',true,now())",
			[employeeId, `t2171a-${name}`],
		);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2171a-owner";
	clock.now = "2026-11-20T10:00:00Z";
	for (const table of [
		"equipment_officer_grant",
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
		await pool.query(`delete from ${table} where organization_id='t2171a-org'`);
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
const lines = (view: Awaited<ReturnType<typeof assignment>>) =>
	view.accessories.map(
		({
			name,
			issuedQuantity,
			receivedQuantity,
			lostQuantity,
			waivedQuantity,
			outstandingQuantity,
		}) => ({
			name,
			issuedQuantity,
			receivedQuantity,
			lostQuantity,
			waivedQuantity,
			outstandingQuantity,
		}),
	);

/**
 * A console issued with two controllers and a charger, then received without the
 * charger and with one controller: one controller and the charger stay owed.
 */
async function consoleReturnedShort(employeeId = ids.holder) {
	const issued = await consoleIssued(employeeId);
	const held = await assignment(issued.id);
	session.userId = employeeId === ids.owner ? "t2171a-admin" : "t2171a-owner";
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: held.revision,
		actualDate: "2026-11-10",
		condition: "good",
		accessories: [{ accessoryId: issued.controller, quantity: 1 }],
	});
	session.userId = "t2171a-owner";
	return issued;
}

/** A console issued on 2 November with two controllers and a charger, all still out. */
async function consoleIssued(employeeId = ids.holder) {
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
	const issued = await change({
		kind: "issue_individual",
		itemId: item.id,
		expectedRevision: 1,
		employeeId,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		accessories: [
			{ name: "Controller", quantity: 2 },
			{ name: "Charger", quantity: 1 },
		],
	});
	const [controller, charger] = (await assignment(issued.id)).accessories.map((line) => line.id);
	return { id: issued.id, itemId: item.id, controller, charger };
}

it("closes owed accessories as lost or return waived with a reason, never more than is owed", async () => {
	const { id, controller, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	expect(view.canCloseException).toBe(true);
	const close = (extra: Record<string, unknown>) =>
		attempt({
			kind: "close_return",
			assignmentId: id,
			expectedRevision: view.revision,
			outcome: "lost",
			reason: "Charger lost on a business trip",
			accessories: [{ accessoryId: charger, quantity: 1 }],
			...extra,
		});
	// Only outstanding accessory quantities can be closed; the item itself is settled.
	expect(await close({ accessories: [{ accessoryId: charger, quantity: 2 }] })).toEqual(
		refused("excess_quantity"),
	);
	expect(await close({ quantity: 1 })).toEqual(refused("excess_quantity"));
	expect(await close({ accessories: [] })).toEqual(refused("invalid_input"));
	expect(await close({ reason: " " })).toEqual(refused("invalid_input"));
	expect(await close({ accessories: [{ accessoryId: crypto.randomUUID(), quantity: 1 }] })).toEqual(
		refused("not_found"),
	);

	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger lost on a business trip",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	expect(view.outstanding).toBe(true);
	clock.now = "2026-11-20T11:00:00Z";
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "waived",
		reason: "Spare controller, not worth chasing",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	view = await assignment(id);
	expect(lines(view)).toEqual([
		{
			name: "Controller",
			issuedQuantity: 2,
			receivedQuantity: 1,
			lostQuantity: 0,
			waivedQuantity: 1,
			outstandingQuantity: 0,
		},
		{
			name: "Charger",
			issuedQuantity: 1,
			receivedQuantity: 0,
			lostQuantity: 1,
			waivedQuantity: 0,
			outstandingQuantity: 0,
		},
	]);
	expect(view).toMatchObject({ outstanding: false, canCloseException: false });
	expect(view.accessoryExceptions).toMatchObject([
		{
			accessoryId: charger,
			name: "Charger",
			kind: "lost",
			quantity: 1,
			receivedQuantity: 0,
			reason: "Charger lost on a business trip",
			actorName: "Person owner",
		},
		{
			accessoryId: controller,
			name: "Controller",
			kind: "waived",
			quantity: 1,
			reason: "Spare controller, not worth chasing",
			actorName: "Person owner",
		},
	]);
	expect(
		await attempt({
			kind: "close_return",
			assignmentId: id,
			expectedRevision: view.revision,
			outcome: "lost",
			reason: "Again",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		}),
	).toEqual(refused("excess_quantity"));
});

it("needs an owner or admin, and another one to close the actor's own accessories", async () => {
	const { id, charger } = await consoleReturnedShort(ids.owner);
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 0,
			scope: "selected",
			teamIds: [],
			employeeIds: [ids.owner],
		}),
	);
	const view = await assignment(id);
	const close = () =>
		attempt({
			kind: "close_return",
			assignmentId: id,
			expectedRevision: view.revision,
			outcome: "waived",
			reason: "Not worth chasing",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		});
	// The owner holds this console: closing their own return needs another owner or admin.
	expect(await close()).toEqual(refused("self_exception"));
	expect(view.canCloseException).toBe(false);
	session.userId = "t2171a-officer";
	expect(await close()).toEqual(refused("forbidden"));
	session.userId = "t2171a-admin";
	expect((await assignment(id)).canCloseException).toBe(true);
	expect(await close()).toMatchObject({ success: true, data: { ok: true } });
});

it("receives an accessory against its loss once, never lowering the outstanding return twice", async () => {
	const { id, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger lost",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	const [decision] = view.accessoryExceptions;
	expect(decision).toMatchObject({ receivableQuantity: 1, canReceive: true });
	const recover = (extra: Record<string, unknown>) =>
		attempt({
			kind: "receive_exception",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate: "2026-11-20",
			condition: "worn",
			accessories: [{ exceptionId: decision.id, quantity: 1 }],
			...extra,
		});
	expect(await recover({ actualDate: "2026-11-19" })).toEqual(refused("conflicting_history"));
	expect(await recover({ actualDate: "2026-11-21" })).toEqual(refused("future_date"));
	expect(await recover({ accessories: [{ exceptionId: decision.id, quantity: 2 }] })).toEqual(
		refused("excess_quantity"),
	);
	expect(
		await recover({ accessories: [{ exceptionId: crypto.randomUUID(), quantity: 1 }] }),
	).toEqual(refused("not_found"));
	// The item's own exception fields come as a pair.
	expect(await recover({ quantity: 1 })).toEqual(refused("invalid_input"));
	expect(await recover({ accessories: [] })).toEqual(refused("invalid_input"));
	session.userId = "t2171a-holder";
	expect(await recover({})).toEqual(refused("forbidden"));
	session.userId = "t2171a-owner";

	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "worn",
		notes: "Found in the meeting room",
		accessories: [{ exceptionId: decision.id, quantity: 1 }],
	});
	view = await assignment(id);
	expect(lines(view)).toEqual([
		{
			name: "Controller",
			issuedQuantity: 2,
			receivedQuantity: 1,
			lostQuantity: 0,
			waivedQuantity: 0,
			outstandingQuantity: 1,
		},
		{
			name: "Charger",
			issuedQuantity: 1,
			receivedQuantity: 1,
			lostQuantity: 1,
			waivedQuantity: 0,
			outstandingQuantity: 0,
		},
	]);
	expect(view.accessoryExceptions[0]).toMatchObject({
		receivedQuantity: 1,
		receivableQuantity: 0,
		canReceive: false,
	});
	expect(view.accessoryReceipts).toMatchObject([
		{ name: "Controller", quantity: 1, exceptionId: null },
		{
			name: "Charger",
			quantity: 1,
			exceptionId: decision.id,
			actualDate: "2026-11-20",
			condition: "worn",
			notes: "Found in the meeting room",
			handoverId: null,
		},
	]);
	// A recovered charger cannot be received again, by recovery or as owed.
	expect(
		await attempt({
			kind: "receive_exception",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate: "2026-11-20",
			condition: "good",
			accessories: [{ exceptionId: decision.id, quantity: 1 }],
		}),
	).toEqual(refused("excess_quantity"));
	expect(
		await attempt({
			kind: "receive_accessories",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate: "2026-11-20",
			condition: "good",
			accessories: [{ accessoryId: charger, quantity: 1 }],
		}),
	).toEqual(refused("excess_quantity"));
});

it("recovers a lost item together with its lost accessories", async () => {
	const { id, charger } = await consoleIssued();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Left on the train",
		quantity: 1,
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		exceptionId: view.exceptions[0].id,
		quantity: 1,
		accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
	});
	view = await assignment(id);
	expect(view).toMatchObject({ held: false, recoveredQuantity: 1, outstanding: true });
	const [receipt] = view.receipts;
	expect(view.accessoryReceipts).toMatchObject([
		{
			name: "Charger",
			quantity: 1,
			handoverId: receipt.id,
			exceptionId: view.accessoryExceptions[0].id,
		},
	]);
	// The controllers were never closed: they stay owed.
	expect(view.accessories.map((line) => line.outstandingQuantity)).toEqual([2, 0]);
});

it("recovers accessories on their own only once the item is back, lost counting as back (#2192)", async () => {
	const { id, controller, charger } = await consoleIssued();
	let view = await assignment(id);
	// A charger lost while the console is still with the employee can be closed.
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger lost on a business trip",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	expect(view.accessoryExceptions[0]).toMatchObject({ receivableQuantity: 1, canReceive: false });
	expect(view.canReceiveAccessories).toBe(false);
	expect(
		await attempt({
			kind: "receive_exception",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate: "2026-11-20",
			condition: "good",
			accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
		}),
	).toEqual(refused("item_outstanding"));
	expect((await assignment(id)).revision).toBe(view.revision);

	// The console is lost five days later: it is no longer outstanding.
	clock.now = "2026-11-25T10:00:00Z";
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Console lost",
		quantity: 1,
	});
	view = await assignment(id);
	expect(view.accessoryExceptions[0]).toMatchObject({ canReceive: true });
	expect(view.canReceiveAccessories).toBe(true);
	const recover = (actualDate: string) =>
		attempt({
			kind: "receive_exception",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate,
			condition: "good",
			accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
		});
	// The date follows the item: not before the organization day of its closure.
	expect(await recover("2026-11-24")).toEqual(refused("conflicting_history"));
	await ok(recover("2026-11-25"));
	view = await assignment(id);
	const receive = (actualDate: string) =>
		attempt({
			kind: "receive_accessories",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate,
			condition: "good",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		});
	expect(await receive("2026-11-24")).toEqual(refused("conflicting_history"));
	await ok(receive("2026-11-25"));
	view = await assignment(id);
	const later = view.accessoryReceipts.find((r) => r.exceptionId === null);
	if (!later) throw new Error("accessory receipt missing");
	// A corrected date is held to the same bound.
	expect(
		await accessoryReceiptCorrection(view, later.id, { actualDate: "2026-11-24" }),
	).toEqual(refused("conflicting_history"));
	await ok(accessoryReceiptCorrection(view, later.id, { actualDate: "2026-11-25", notes: "Post" }));
});

it("bounds a standalone accessory receipt by the item's closure, not by its later recovery (#2192 review)", async () => {
	const { id, controller } = await consoleIssued();
	let view = await assignment(id);
	// The console is lost on 18 November: from that day it is no longer outstanding.
	clock.now = "2026-11-18T10:00:00Z";
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Console lost",
		quantity: 1,
	});
	// It turns up on 22 November, and its recovery is entered first.
	clock.now = "2026-11-23T10:00:00Z";
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-22",
		condition: "good",
		exceptionId: view.exceptions[0].id,
		quantity: 1,
	});
	// A controller that came back on 19 November, after the closure, is entered afterwards.
	view = await assignment(id);
	await ok(
		attempt({
			kind: "receive_accessories",
			assignmentId: id,
			expectedRevision: view.revision,
			actualDate: "2026-11-19",
			condition: "good",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		}),
	);
	view = await assignment(id);
	const receipt = view.accessoryReceipts.find((r) => r.exceptionId === null);
	if (!receipt) throw new Error("accessory receipt missing");
	await ok(accessoryReceiptCorrection(view, receipt.id, { actualDate: "2026-11-20" }));
	view = await assignment(id);
	// Still never before the closure day.
	expect(
		await accessoryReceiptCorrection(view, receipt.id, { actualDate: "2026-11-17" }),
	).toEqual(refused("conflicting_history"));
});

const issueCorrection = (view: Awaited<ReturnType<typeof assignment>>) => ({
	kind: "correct_issue",
	assignmentId: view.id,
	expectedRevision: view.revision,
	reason: "Only one controller was in the box",
	quantity: 1,
	actualDate: "2026-11-02",
	condition: "good",
	notes: "",
	returnRequired: true,
	explicitDeadline: null,
	employmentPeriodId: null,
});

it("amends the accessory counts handed out with a reason, keeping the original issue count", async () => {
	const { id, controller, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	// One controller already came back: the corrected count cannot fall below it.
	expect(
		await attempt({
			...issueCorrection(view),
			accessories: [{ accessoryId: controller, quantity: 0 }],
		}),
	).toEqual(refused("excess_quantity"));
	expect(
		await attempt({
			...issueCorrection(view),
			accessories: [{ accessoryId: crypto.randomUUID(), quantity: 1 }],
		}),
	).toEqual(refused("not_found"));
	expect(
		await attempt({
			...issueCorrection(view),
			reason: "",
			accessories: [{ accessoryId: controller, quantity: 1 }],
		}),
	).toEqual(refused("invalid_input"));

	await change({
		...issueCorrection(view),
		accessories: [
			{ accessoryId: controller, quantity: 1 },
			{ accessoryId: charger, quantity: 1 },
		],
	});
	view = await assignment(id);
	expect(
		view.accessories.map(({ name, issuedQuantity, quantity, outstandingQuantity }) => ({
			name,
			issuedQuantity,
			quantity,
			outstandingQuantity,
		})),
	).toEqual([
		{ name: "Controller", issuedQuantity: 2, quantity: 1, outstandingQuantity: 0 },
		{ name: "Charger", issuedQuantity: 1, quantity: 1, outstandingQuantity: 1 },
	]);
	const [correction] = view.corrections ?? [];
	expect(correction).toMatchObject({
		reason: "Only one controller was in the box",
		actorName: "Person owner",
		handoverId: view.issue.id,
	});
	// Unchanged lines are not part of the snapshot.
	expect(byName(correction.before)).toEqual({ Controller: { name: "Controller", quantity: 2 } });
	expect(byName(correction.after)).toEqual({ Controller: { name: "Controller", quantity: 1 } });

	// Raising it again later replays the settlement: the controller is owed once more.
	await change({
		...issueCorrection(view),
		reason: "Second controller was in the drawer, after all",
		accessories: [{ accessoryId: controller, quantity: 2 }],
	});
	view = await assignment(id);
	expect(view.accessories[0]).toMatchObject({ quantity: 2, outstandingQuantity: 1 });
	expect(view.corrections).toHaveLength(2);
});

it("refuses lowering the actor's own accessory counts, which another owner or admin may", async () => {
	const { id, controller } = await consoleIssued(ids.owner);
	const view = await assignment(id);
	expect(
		await attempt({
			...issueCorrection(view),
			accessories: [{ accessoryId: controller, quantity: 1 }],
		}),
	).toEqual(refused("self_exception"));
	session.userId = "t2171a-admin";
	expect(
		await attempt({
			...issueCorrection(view),
			accessories: [{ accessoryId: controller, quantity: 1 }],
		}),
	).toMatchObject({ success: true, data: { ok: true } });
});

it("amends the accessories received with an item receipt, keeping the recorded count", async () => {
	const { id, controller, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	const [receipt] = view.receipts;
	const receiptCorrection = (extra: Record<string, unknown>) =>
		attempt({
			kind: "correct_receipt",
			assignmentId: id,
			handoverId: receipt.id,
			expectedRevision: view.revision,
			reason: "Both controllers and the charger were in the bag",
			quantity: 1,
			actualDate: "2026-11-10",
			condition: "good",
			...extra,
		});
	expect(
		await receiptCorrection({ accessories: [{ accessoryId: controller, quantity: 3 }] }),
	).toEqual(refused("excess_quantity"));
	session.userId = "t2171a-holder";
	expect(
		await receiptCorrection({ accessories: [{ accessoryId: controller, quantity: 2 }] }),
	).toEqual(refused("forbidden"));
	session.userId = "t2171a-owner";

	await ok(
		receiptCorrection({
			actualDate: "2026-11-11",
			condition: "worn",
			accessories: [
				{ accessoryId: controller, quantity: 2 },
				{ accessoryId: charger, quantity: 1 },
			],
		}),
	);
	view = await assignment(id);
	expect(view.outstanding).toBe(false);
	expect(lines(view).map((line) => line.receivedQuantity)).toEqual([2, 1]);
	// Rewritten in place, sharing the corrected receipt's date and condition.
	const rows = () =>
		view.accessoryReceipts.map(({ name, quantity, handoverId, actualDate, condition }) => ({
			name,
			quantity,
			handoverId,
			actualDate,
			condition,
		}));
	expect(rows()).toEqual([
		{
			name: "Controller",
			quantity: 2,
			handoverId: receipt.id,
			actualDate: "2026-11-11",
			condition: "worn",
		},
		{
			name: "Charger",
			quantity: 1,
			handoverId: receipt.id,
			actualDate: "2026-11-11",
			condition: "worn",
		},
	]);
	// A date-only correction moves the accessories with the item receipt.
	await ok(
		receiptCorrection({
			expectedRevision: view.revision,
			reason: "Wrong day",
			actualDate: "2026-11-12",
			condition: "good",
		}),
	);
	view = await assignment(id);
	expect(rows().map((row) => [row.actualDate, row.condition])).toEqual([
		["2026-11-12", "good"],
		["2026-11-12", "good"],
	]);
	const correction = view.corrections?.find(
		(c) => c.reason === "Both controllers and the charger were in the bag",
	);
	if (!correction) throw new Error("accessory correction missing");
	expect(correction.handoverId).toBe(receipt.id);
	expect(byName(correction.before)).toMatchObject({
		Controller: { quantity: 1 },
		Charger: { quantity: 0 },
	});
	expect(byName(correction.after)).toMatchObject({
		Controller: { quantity: 2 },
		Charger: { quantity: 1 },
	});

	// Back to none: everything is owed again; the snapshots keep what was recorded.
	await ok(
		receiptCorrection({
			expectedRevision: view.revision,
			reason: "Mixed up with another return",
			actualDate: "2026-11-12",
			accessories: [
				{ accessoryId: controller, quantity: 0 },
				{ accessoryId: charger, quantity: 0 },
			],
		}),
	);
	view = await assignment(id);
	expect(lines(view).map((line) => line.outstandingQuantity)).toEqual([2, 1]);
	expect(view.accessoryReceipts).toEqual([]);
	expect(
		byName(view.corrections?.find((c) => c.reason === "Mixed up with another return")?.before),
	).toMatchObject({
		Controller: { quantity: 2 },
		Charger: { quantity: 1 },
	});
});

it("refuses a correction that would leave an accessory recovery without its received units", async () => {
	// The console is back first: its accessories are recovered after it (#2192).
	const { id, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger lost",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
	});
	view = await assignment(id);
	// The charger was lost and recovered: the issue count cannot drop to nothing.
	expect(
		await attempt({
			...issueCorrection(view),
			accessories: [{ accessoryId: charger, quantity: 0 }],
		}),
	).toEqual(refused("excess_quantity"));
});

it("closes the item and its owed accessories in one decision", async () => {
	const { id, charger, controller } = await consoleIssued();
	const view = await assignment(id);
	expect(
		await attempt({
			kind: "close_return",
			assignmentId: id,
			expectedRevision: view.revision,
			outcome: "lost",
			reason: "Bag stolen",
			accessories: [
				{ accessoryId: charger, quantity: 1 },
				{ accessoryId: controller, quantity: 1 },
				{ accessoryId: charger, quantity: 1 },
			],
		}),
	).toEqual(refused("invalid_input"));
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Bag stolen",
		quantity: 1,
		accessories: [
			{ accessoryId: charger, quantity: 1 },
			{ accessoryId: controller, quantity: 2 },
		],
	});
	const closed = await assignment(id);
	expect(closed).toMatchObject({ outstanding: false, lostQuantity: 1, held: true });
	expect(closed.revision).toBe(view.revision + 1);
	expect(closed.exceptions.map((e) => [e.kind, e.quantity, e.reason])).toEqual([
		["lost", 1, "Bag stolen"],
	]);
	expect(closed.accessoryExceptions.map((e) => [e.name, e.kind, e.quantity])).toEqual([
		["Controller", "lost", 2],
		["Charger", "lost", 1],
	]);
});

const accessoryReceiptCorrection = (
	view: Awaited<ReturnType<typeof assignment>>,
	accessoryReceiptId: string,
	extra: Record<string, unknown> = {},
) =>
	attempt({
		kind: "correct_accessory_receipt",
		assignmentId: view.id,
		accessoryReceiptId,
		expectedRevision: view.revision,
		reason: "Recorded the wrong day",
		quantity: 1,
		actualDate: "2026-11-16",
		condition: "good",
		notes: "",
		...extra,
	});

it("corrects accessories received on their own, keeping before and after and replaying settlement", async () => {
	const { id, controller } = await consoleReturnedShort();
	let view = await assignment(id);
	await change({
		kind: "receive_accessories",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-15",
		condition: "worn",
		notes: "Came by post",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	view = await assignment(id);
	const later = view.accessoryReceipts.find((r) => r.handoverId === null);
	const withItem = view.accessoryReceipts.find((r) => r.handoverId !== null);
	if (!later || !withItem) throw new Error("accessory receipts missing");

	// Both controllers are back: one more would exceed what was handed out.
	expect(await accessoryReceiptCorrection(view, later.id, { quantity: 2 })).toEqual(
		refused("excess_quantity"),
	);
	expect(await accessoryReceiptCorrection(view, later.id, { actualDate: "2026-11-01" })).toEqual(
		refused("conflicting_history"),
	);
	expect(await accessoryReceiptCorrection(view, later.id, { actualDate: "2026-11-21" })).toEqual(
		refused("future_date"),
	);
	expect(
		await accessoryReceiptCorrection(view, later.id, { expectedRevision: view.revision - 1 }),
	).toEqual(refused("stale_revision"));
	expect(await accessoryReceiptCorrection(view, later.id, { reason: " " })).toEqual(
		refused("invalid_input"),
	);
	expect(await accessoryReceiptCorrection(view, crypto.randomUUID())).toEqual(refused("not_found"));
	// Accessories received with the item are corrected through their item receipt.
	expect(await accessoryReceiptCorrection(view, withItem.id)).toEqual(refused("not_found"));
	session.userId = "t2171a-holder";
	expect(await accessoryReceiptCorrection(view, later.id)).toEqual(refused("forbidden"));
	session.userId = "t2171a-owner";

	await ok(accessoryReceiptCorrection(view, later.id));
	view = await assignment(id);
	expect(view.accessoryReceipts.find((r) => r.id === later.id)).toMatchObject({
		quantity: 1,
		actualDate: "2026-11-16",
		condition: "good",
		notes: null,
	});
	const correction = view.corrections?.find((c) => c.reason === "Recorded the wrong day");
	expect(correction).toMatchObject({
		accessoryReceiptId: later.id,
		handoverId: null,
		exceptionId: null,
		actorName: "Person owner",
		before: {
			accessories: { [later.accessoryId]: { name: "Controller", quantity: 1 } },
			actualDate: "2026-11-15",
			condition: "worn",
			notes: "Came by post",
		},
		after: {
			accessories: { [later.accessoryId]: { name: "Controller", quantity: 1 } },
			actualDate: "2026-11-16",
			condition: "good",
			notes: null,
		},
	});

	// Received by mistake: brought to zero, the controller is owed again.
	await ok(
		accessoryReceiptCorrection(view, later.id, {
			quantity: 0,
			reason: "It was another console's controller",
		}),
	);
	view = await assignment(id);
	expect(view.accessoryReceipts.some((r) => r.id === later.id)).toBe(false);
	expect(lines(view)[0]).toMatchObject({ receivedQuantity: 1, outstandingQuantity: 1 });
	expect(
		view.corrections?.find((c) => c.reason === "It was another console's controller"),
	).toMatchObject({
		before: {
			accessories: {
				[later.accessoryId]: {
					name: "Controller",
					quantity: 1,
					// The removed receipt's original recorder and entry time stay in the history.
					recordedBy: "Person owner",
					recordedAt: expect.stringMatching(/^2026-11-20T10:00:00/),
				},
			},
		},
		after: { accessories: { [later.accessoryId]: { name: "Controller", quantity: 0 } } },
	});
	const zeroed = view.corrections?.find((c) => c.reason === "It was another console's controller");
	expect(zeroed?.before).not.toHaveProperty("recordedBy");
	expect(zeroed?.before).not.toHaveProperty("recordedAt");
});

it("corrects an accessory recovery against its decision, never before the decision", async () => {
	const { id, charger } = await consoleReturnedShort();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger lost",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
	});
	view = await assignment(id);
	const recovery = view.accessoryReceipts.find((r) => r.exceptionId !== null);
	if (!recovery) throw new Error("recovery missing");
	expect(await accessoryReceiptCorrection(view, recovery.id, { actualDate: "2026-11-19" })).toEqual(
		refused("conflicting_history"),
	);
	await ok(
		accessoryReceiptCorrection(view, recovery.id, { quantity: 0, actualDate: "2026-11-20" }),
	);
	view = await assignment(id);
	expect(view.accessoryExceptions[0]).toMatchObject({ receivedQuantity: 0, canReceive: true });
	expect(lines(view)[1]).toMatchObject({
		receivedQuantity: 0,
		lostQuantity: 1,
		outstandingQuantity: 0,
	});
	// A recovery's snapshot entry is keyed like an item-recovery correction's: line and decision.
	const decisionId = view.accessoryExceptions[0].id;
	const correction = view.corrections?.find((c) => c.accessoryReceiptId === recovery.id);
	expect(Object.keys(correction?.before.accessories ?? {})).toEqual([
		`${recovery.accessoryId}:${decisionId}`,
	]);
	expect(Object.values(correction?.after.accessories ?? {})).toEqual([
		{ name: "Charger", quantity: 0, exceptionId: decisionId },
	]);
});

it("refuses the actor's own accessory receipt corrections", async () => {
	const { id, controller } = await consoleReturnedShort(ids.owner);
	let view = await assignment(id);
	session.userId = "t2171a-admin";
	await change({
		kind: "receive_accessories",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-15",
		condition: "good",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	session.userId = "t2171a-owner";
	view = await assignment(id);
	const later = view.accessoryReceipts.find((r) => r.handoverId === null);
	if (!later) throw new Error("accessory receipt missing");
	expect(await accessoryReceiptCorrection(view, later.id)).toEqual(refused("self_receipt"));
});

it("refuses accessory data on quantity equipment as invalid input", async () => {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const shirts = await setup({
		kind: "create_type",
		name: "Shirt",
		trackingMode: "quantity",
		defaultReturnRequired: true,
	});
	const issued = await change({
		kind: "issue_quantity",
		typeId: shirts.id,
		expectedRevision: 1,
		quantity: 3,
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
	});
	let view = await assignment(issued.id);
	await change({
		kind: "receive_quantity",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		quantity: 1,
		actualDate: "2026-11-10",
		condition: "good",
	});
	view = await assignment(issued.id);
	const line = [{ accessoryId: crypto.randomUUID(), quantity: 1 }];
	for (const input of [
		{
			kind: "close_return",
			outcome: "lost",
			reason: "Lost",
			quantity: 1,
			accessories: line,
		},
		{
			kind: "receive_exception",
			actualDate: "2026-11-10",
			condition: "good",
			accessories: [{ exceptionId: crypto.randomUUID(), quantity: 1 }],
		},
		{
			...issueCorrection(view),
			quantity: 3,
			accessories: line,
		},
		{
			kind: "correct_receipt",
			handoverId: view.receipts[0].id,
			reason: "Count",
			quantity: 1,
			actualDate: "2026-11-10",
			condition: "good",
			accessories: line,
		},
		{
			kind: "correct_accessory_receipt",
			accessoryReceiptId: crypto.randomUUID(),
			reason: "Count",
			quantity: 1,
			actualDate: "2026-11-10",
			condition: "good",
			notes: "",
		},
	])
		expect(
			await attempt({ assignmentId: issued.id, expectedRevision: view.revision, ...input }),
		).toEqual(refused("invalid_input"));
	expect((await assignment(issued.id)).revision).toBe(view.revision);
});

it("corrects the accessories recovered with an item, within each decision, and never before it", async () => {
	const { id, charger } = await consoleIssued();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Left on the train",
		quantity: 1,
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		exceptionId: view.exceptions[0].id,
		quantity: 1,
		accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
	});
	view = await assignment(id);
	const [recovery] = view.receipts;
	const correctRecovery = (extra: Record<string, unknown>) =>
		attempt({
			kind: "correct_receipt",
			assignmentId: id,
			handoverId: recovery.id,
			expectedRevision: view.revision,
			reason: "The charger was not in the bag",
			quantity: 1,
			actualDate: "2026-11-20",
			condition: "good",
			...extra,
		});
	// Beyond its decision, or a line it did not recover.
	expect(
		await correctRecovery({
			accessories: [
				{ accessoryId: charger, exceptionId: view.accessoryExceptions[0].id, quantity: 2 },
			],
		}),
	).toEqual(refused("recovery_conflict"));
	expect(
		await correctRecovery({
			accessories: [{ accessoryId: view.accessories[0].id, quantity: 1 }],
		}),
	).toEqual(refused("recovery_conflict"));

	await ok(
		correctRecovery({
			accessories: [
				{ accessoryId: charger, exceptionId: view.accessoryExceptions[0].id, quantity: 0 },
			],
		}),
	);
	view = await assignment(id);
	expect(view.accessoryReceipts).toEqual([]);
	expect(view.accessoryExceptions[0]).toMatchObject({ receivedQuantity: 0, canReceive: true });
	expect(
		view.corrections?.find((c) => c.reason === "The charger was not in the bag"),
	).toSatisfy((c: { before: Record<string, unknown>; after: Record<string, unknown> }) => {
		expect(byName(c.before)).toEqual({
			Charger: {
				name: "Charger",
				quantity: 1,
				exceptionId: view.accessoryExceptions[0].id,
				// The removed recovery's original recorder and entry time stay in the history.
				recordedBy: "Person owner",
				recordedAt: expect.stringMatching(/^2026-11-20T10:00:00/),
			},
		});
		expect(byName(c.after)).toEqual({
			Charger: { name: "Charger", quantity: 0, exceptionId: view.accessoryExceptions[0].id },
		});
		return true;
	});
});

it("refuses moving an item recovery before the decision of an accessory recovered with it", async () => {
	const { id, charger } = await consoleIssued();
	let view = await assignment(id);
	// The item is lost first; the charger only a day later.
	clock.now = "2026-11-18T10:00:00Z";
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Left on the train",
		quantity: 1,
	});
	clock.now = "2026-11-19T10:00:00Z";
	view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Charger missing too",
		accessories: [{ accessoryId: charger, quantity: 1 }],
	});
	clock.now = "2026-11-20T10:00:00Z";
	view = await assignment(id);
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		exceptionId: view.exceptions[0].id,
		quantity: 1,
		accessories: [{ exceptionId: view.accessoryExceptions[0].id, quantity: 1 }],
	});
	view = await assignment(id);
	const correction = {
		kind: "correct_receipt",
		assignmentId: id,
		handoverId: view.receipts[0].id,
		expectedRevision: view.revision,
		reason: "Recovered earlier",
		quantity: 1,
		condition: "good",
	};
	// The item's own decision allows the 18th; the charger's does not.
	expect(await attempt({ ...correction, actualDate: "2026-11-18" })).toEqual(
		refused("conflicting_history"),
	);
	await ok(attempt({ ...correction, actualDate: "2026-11-19" }));
	view = await assignment(id);
	expect(view.accessoryReceipts[0].actualDate).toBe("2026-11-19");
});

/** A correction snapshot's accessory entries by name (names are unique per assignment). */
const byName = (values: Record<string, unknown> | undefined) =>
	Object.fromEntries(
		Object.values((values?.accessories ?? {}) as Record<string, { name: string }>).map((entry) => [
			entry.name,
			entry,
		]),
	);

it("corrects each recovery of one accessory line against its own decision (#2171 re-review)", async () => {
	const { id, controller } = await consoleIssued();
	let view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "lost",
		reason: "Bag stolen",
		quantity: 1,
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	view = await assignment(id);
	await change({
		kind: "close_return",
		assignmentId: id,
		expectedRevision: view.revision,
		outcome: "waived",
		reason: "Spare controller",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	view = await assignment(id);
	const loss = view.accessoryExceptions.find((e) => e.kind === "lost");
	const waiver = view.accessoryExceptions.find((e) => e.kind === "waived");
	if (!loss || !waiver) throw new Error("decisions missing");
	await change({
		kind: "receive_exception",
		assignmentId: id,
		expectedRevision: view.revision,
		actualDate: "2026-11-20",
		condition: "good",
		exceptionId: view.exceptions[0].id,
		quantity: 1,
		accessories: [
			{ exceptionId: loss.id, quantity: 1 },
			{ exceptionId: waiver.id, quantity: 1 },
		],
	});
	view = await assignment(id);
	expect(view.accessoryReceipts).toHaveLength(2);
	const correct = (accessories: unknown[]) =>
		attempt({
			kind: "correct_receipt",
			assignmentId: id,
			handoverId: view.receipts[0].id,
			expectedRevision: view.revision,
			reason: "The spare controller was not in the bag",
			quantity: 1,
			actualDate: "2026-11-20",
			condition: "good",
			accessories,
		});
	// Which recovery: the line alone is ambiguous.
	expect(await correct([{ accessoryId: controller, quantity: 0 }])).toEqual(
		refused("recovery_conflict"),
	);
	expect(
		await correct([
			{ accessoryId: controller, exceptionId: waiver.id, quantity: 0 },
			{ accessoryId: controller, exceptionId: waiver.id, quantity: 1 },
		]),
	).toEqual(refused("invalid_input"));
	// Each recovery is bounded by its own decision.
	expect(await correct([{ accessoryId: controller, exceptionId: loss.id, quantity: 2 }])).toEqual(
		refused("recovery_conflict"),
	);

	await ok(correct([{ accessoryId: controller, exceptionId: waiver.id, quantity: 0 }]));
	view = await assignment(id);
	expect(view.accessoryReceipts).toMatchObject([{ exceptionId: loss.id, quantity: 1 }]);
	expect(
		Object.fromEntries(view.accessoryExceptions.map((e) => [e.kind, e.receivedQuantity])),
	).toEqual({ lost: 1, waived: 0 });
	const correction = view.corrections?.find(
		(c) => c.reason === "The spare controller was not in the bag",
	);
	expect(Object.values(correction?.before.accessories ?? {})).toEqual([
		{
			name: "Controller",
			quantity: 1,
			exceptionId: waiver.id,
			recordedBy: "Person owner",
			recordedAt: expect.stringMatching(/^2026-11-20T10:00:00/),
		},
	]);
	expect(Object.values(correction?.after.accessories ?? {})).toEqual([
		{ name: "Controller", quantity: 0, exceptionId: waiver.id },
	]);
});

it("keeps accessory snapshots apart whatever the accessory names (#2171 re-review)", async () => {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const type = await setup({
		kind: "create_type",
		name: "Kit",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setup({
		kind: "set_type_accessories",
		id: type.id,
		expectedRevision: 1,
		accessories: [
			{ name: "Cable", quantity: 1 },
			{ name: "Cable:recordedBy", quantity: 2 },
		],
	});
	const item = await setup({ kind: "register_item", typeId: type.id, identifier: "KIT-01" });
	const issued = await change({
		kind: "issue_individual",
		itemId: item.id,
		expectedRevision: 1,
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		accessories: [
			{ name: "Cable", quantity: 1 },
			{ name: "Cable:recordedBy", quantity: 2 },
		],
	});
	let view = await assignment(issued.id);
	const [cable, tricky] = view.accessories.map((line) => line.id);
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		actualDate: "2026-11-10",
		condition: "good",
		accessories: [
			{ accessoryId: cable, quantity: 1 },
			{ accessoryId: tricky, quantity: 2 },
		],
	});
	view = await assignment(issued.id);
	await ok(
		attempt({
			kind: "correct_receipt",
			assignmentId: issued.id,
			handoverId: view.receipts[0].id,
			expectedRevision: view.revision,
			reason: "Neither came back",
			quantity: 1,
			actualDate: "2026-11-10",
			condition: "good",
			accessories: [
				{ accessoryId: cable, quantity: 0 },
				{ accessoryId: tricky, quantity: 0 },
			],
		}),
	);
	view = await assignment(issued.id);
	const correction = view.corrections?.find((c) => c.reason === "Neither came back");
	expect(byName(correction?.before)).toEqual({
		Cable: {
			name: "Cable",
			quantity: 1,
			recordedBy: "Person owner",
			recordedAt: expect.any(String),
		},
		"Cable:recordedBy": {
			name: "Cable:recordedBy",
			quantity: 2,
			recordedBy: "Person owner",
			recordedAt: expect.any(String),
		},
	});
	expect(byName(correction?.after)).toEqual({
		Cable: { name: "Cable", quantity: 0 },
		"Cable:recordedBy": { name: "Cable:recordedBy", quantity: 0 },
	});
});
