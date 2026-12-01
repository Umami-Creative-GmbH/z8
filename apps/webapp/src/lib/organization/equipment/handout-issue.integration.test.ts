/**
 * #2174 (spec #2165): `issue_handout` hands several pieces of equipment to one
 * employee on one date, all or nothing. Each line becomes its own assignment.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { pdfPageTexts } from "./label-pdf.test.fixture";

const session = vi.hoisted(() => ({
	userId: "t2174i-owner",
	organizationId: "t2174i-org",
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

const actions = await import("./actions");
const { cleanupEquipmentHistory } = await import("./retention");
const { db } = await import("@/db");
const pool = integrationAdminPool();
const ids = {
	holder: "21740000-0000-4000-8000-000000000001",
	other: "21740000-0000-4000-8000-000000000002",
	officer: "21740000-0000-4000-8000-000000000003",
};

async function clean() {
	await pool.query("delete from organization where id like 't2174i-%'");
	await pool.query('delete from "user" where id like $1', ["t2174i-%"]);
}
beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2174i-org','Handout Org','t2174i-org','Europe/Berlin',true,now())",
	);
	for (const [name, display, role, employeeId] of [
		["owner", "Olga Owner", "owner", null],
		["holder", "Jürgen Weiß", "member", ids.holder],
		["other", "Otto Other", "member", ids.other],
		["officer", "Anna Officer", "member", ids.officer],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2174i-${name}`, display, `${name}@t2174i.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2174i-org',$2,'approved',now())",
			[`t2174i-${name}`, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,'t2174i-org','employee',true,now())",
				[employeeId, `t2174i-${name}`],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2174i-owner";
	for (const table of [
		"equipment_officer_grant",
		"equipment_assignment",
		"equipment_handout",
		"equipment_command",
		"equipment_setup_command",
		"equipment_item_custody_history",
		"equipment_item",
		"equipment_type",
		"equipment_policy",
		"employee_departure",
	])
		await pool.query(`delete from ${table} where organization_id='t2174i-org'`);
});

async function ok<T>(
	result: Promise<
		| { success: true; data: { ok: true } & T }
		| { success: true; data: { ok: false } }
		| { success: false }
	>,
) {
	const outcome = await result;
	if (!outcome.success || !outcome.data.ok) throw new Error(JSON.stringify(outcome));
	return outcome.data;
}
const setup = (input: Record<string, unknown>) =>
	ok<{ id: string; revision: number }>(
		actions.changeEquipmentSetup({ requestId: crypto.randomUUID(), ...input }),
	);

/** A laptop type with the given items (each with a charger and a bag), and a shirt quantity type. */
async function register(identifiers: string[]) {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const laptop = await setup({
		kind: "create_type",
		name: "Notebook",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const shirts = await setup({
		kind: "create_type",
		name: "T-Shirt",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	await setup({
		kind: "set_type_accessories",
		id: laptop.id,
		expectedRevision: laptop.revision,
		accessories: [
			{ name: "Charger", quantity: 1 },
			{ name: "Bag", quantity: 1 },
		],
	});
	const items: string[] = [];
	for (const identifier of identifiers)
		items.push(
			(
				await setup({
					kind: "register_item",
					typeId: laptop.id,
					identifier,
					serialNumber: `SN-${identifier}`,
				})
			).id,
		);
	const {
		rows: [shirt],
	} = await pool.query("select revision from equipment_type where id=$1", [shirts.id]);
	return {
		items,
		laptopTypeId: laptop.id,
		shirtTypeId: shirts.id,
		shirtRevision: shirt.revision as number,
	};
}

const individual = (itemId: string, extra: Record<string, unknown> = {}) => ({
	kind: "individual",
	itemId,
	expectedRevision: 1,
	condition: "good",
	returnRequired: true,
	...extra,
});
const quantity = (
	typeId: string,
	expectedTypeRevision: number,
	extra: Record<string, unknown> = {},
) => ({
	kind: "quantity",
	typeId,
	expectedTypeRevision,
	quantity: 2,
	condition: "good",
	returnRequired: false,
	...extra,
});
const handout = (lines: unknown[], extra: Record<string, unknown> = {}) =>
	actions.changeEquipment({
		kind: "issue_handout",
		requestId: crypto.randomUUID(),
		employeeId: ids.holder,
		handoutDate: "2026-11-02",
		lines,
		...extra,
	});
async function employeeView(employeeId = ids.holder) {
	const result = await actions.getEmployeeEquipment(employeeId);
	if (!result.success) throw new Error(JSON.stringify(result));
	return result.data;
}

/** Every assignment and handout the holder has: a refused handout must leave none behind. */
async function issuedState() {
	const { rows } = await pool.query(
		"select (select count(*)::int from equipment_assignment where organization_id='t2174i-org') as assignments, (select count(*)::int from equipment_handout where organization_id='t2174i-org') as handouts",
	);
	return rows[0] as { assignments: number; handouts: number };
}

it("refuses the whole handout when one line is stale or unavailable, naming that line", async () => {
	const { items, shirtTypeId, shirtRevision } = await register(["LAP-01", "LAP-02", "LAP-03"]);
	// LAP-02 already went to someone else.
	await ok(
		actions.changeEquipment({
			kind: "issue_individual",
			requestId: crypto.randomUUID(),
			itemId: items[1],
			employeeId: ids.other,
			expectedRevision: 1,
			actualDate: "2026-11-01",
			condition: "good",
			returnRequired: true,
		}),
	);
	const shirtsUsed = shirtRevision;

	expect(
		await handout([
			individual(items[0] as string),
			quantity(shirtTypeId, shirtsUsed),
			individual(items[1] as string, { expectedRevision: 2 }),
		]),
	).toEqual({ success: true, data: { ok: false, reason: "item_unavailable", lineIndex: 2 } });
	expect(
		await handout([
			individual(items[0] as string),
			individual(items[2] as string, { expectedRevision: 7 }),
		]),
	).toEqual({ success: true, data: { ok: false, reason: "stale_revision", lineIndex: 1 } });
	// An accessory the item does not list.
	expect(
		await handout([
			quantity(shirtTypeId, shirtsUsed),
			individual(items[0] as string, { accessories: [{ name: "Mouse", quantity: 1 }] }),
		]),
	).toEqual({ success: true, data: { ok: false, reason: "accessory_mismatch", lineIndex: 1 } });
	// An item appears only once per handout.
	expect(await handout([individual(items[0] as string), individual(items[0] as string)])).toEqual({
		success: true,
		data: { ok: false, reason: "duplicate_item", lineIndex: 1 },
	});

	// An item's id in another letter case is still the same item.
	expect(
		await handout([individual(items[0] as string), individual((items[0] as string).toUpperCase())]),
	).toEqual({ success: true, data: { ok: false, reason: "duplicate_item", lineIndex: 1 } });
	// Invalid input in one line names that line; in the handout's own fields, none.
	expect(
		await handout([
			individual(items[0] as string),
			quantity(shirtTypeId, shirtsUsed, { quantity: 0 }),
		]),
	).toEqual({ success: true, data: { ok: false, reason: "invalid_input", lineIndex: 1 } });
	expect(await handout([individual(items[0] as string)], { handoutDate: "2026-02-30" })).toEqual({
		success: true,
		data: { ok: false, reason: "invalid_input" },
	});
	expect(await handout([])).toEqual({
		success: true,
		data: { ok: false, reason: "invalid_input" },
	});
	// A line's own deadline before the handout date is that line's refusal.
	expect(
		await handout([
			individual(items[0] as string),
			quantity(shirtTypeId, shirtsUsed, { returnRequired: true, explicitDeadline: "2026-11-01" }),
		]),
	).toEqual({ success: true, data: { ok: false, reason: "conflicting_history", lineIndex: 1 } });
	// Refusals concerning the whole handout name no line: a future handout date…
	expect(await handout([individual(items[0] as string)], { handoutDate: "2099-01-01" })).toEqual({
		success: true,
		data: { ok: false, reason: "future_date" },
	});
	// …and an organization without a retention policy.
	await pool.query("delete from equipment_policy where organization_id='t2174i-org'");
	expect(await handout([individual(items[0] as string)])).toEqual({
		success: true,
		data: { ok: false, reason: "policy_required" },
	});
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });

	// Nothing was issued: only the earlier single issue exists, and LAP-01 is still free.
	expect(await issuedState()).toEqual({ assignments: 1, handouts: 1 });
	await ok(handout([individual(items[0] as string)]));
});

it("replays the same handout for the same request, and only a request tombstone after retention", async () => {
	const { items, shirtTypeId, shirtRevision } = await register(["LAP-01"]);
	const requestId = crypto.randomUUID();
	const lines = [individual(items[0] as string), quantity(shirtTypeId, shirtRevision)];
	const first = await ok(handout(lines, { requestId }));

	// A double click or a retry after a timeout returns the same handout.
	expect(await handout(lines, { requestId })).toEqual({ success: true, data: first });
	expect(await issuedState()).toEqual({ assignments: 2, handouts: 1 });
	// The same request with another payload is a conflict.
	expect(await handout([individual(items[0] as string)], { requestId })).toEqual({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});

	// Retention removes the kept shirts line; the laptop is still owed.
	const shirts = first.assignments[1]?.assignmentId;
	await pool.query(
		"update equipment_assignment set last_activity_at=now() - interval '5 years' where id=$1",
		[shirts],
	);
	expect(await cleanupEquipmentHistory(db, "t2174i-org")).toEqual({ deletedCount: 1 });

	const {
		rows: [command],
	} = await pool.query(
		"select fingerprint, result from equipment_command where organization_id='t2174i-org' and request_id=$1",
		[requestId],
	);
	expect(command).toEqual({ fingerprint: null, result: null });
	expect(await handout(lines, { requestId })).toEqual({
		success: true,
		data: { ok: false, reason: "history_removed" },
	});
	// The handout keeps its retained line and its PDF says lines were removed.
	const printed = await actions.printEquipmentHandout({
		handoutId: first.handoutId,
		language: "en",
	});
	if (!printed.success) throw new Error(JSON.stringify(printed));
	const text = (await pdfPageTexts(Buffer.from(printed.data.pdf, "base64"))).join("");
	expect(text).toContain("LAP-01");
	expect(text).not.toContain("T-Shirt");
	expect(text).toMatch(/removed/i);
});

it("keeps a handout whose other line still owes an accessory when retention cleans one line", async () => {
	const { items } = await register(["LAP-01", "LAP-02"]);
	const requestId = crypto.randomUUID();
	const lines = [
		individual(items[0] as string, { accessories: [{ name: "Charger", quantity: 1 }] }),
		individual(items[1] as string),
	];
	const issued = await ok<{
		handoutId: string;
		assignments: { lineIndex: number; assignmentId: string; revision: number }[];
	}>(handout(lines, { requestId }));
	const [owing, returned] = issued.assignments as [
		(typeof issued.assignments)[number],
		(typeof issued.assignments)[number],
	];
	// LAP-01 comes back without its charger; LAP-02 comes back complete.
	for (const { assignmentId, revision } of [owing, returned])
		await ok(
			actions.changeEquipment({
				kind: "receive_individual",
				requestId: crypto.randomUUID(),
				assignmentId,
				expectedRevision: revision,
				actualDate: "2026-11-03",
				condition: "good",
			}),
		);
	await pool.query(
		"update equipment_assignment set last_activity_at=now() - interval '5 years' where organization_id='t2174i-org'",
	);

	expect(await cleanupEquipmentHistory(db, "t2174i-org")).toEqual({ deletedCount: 1 });

	expect(await handout(lines, { requestId })).toEqual({
		success: true,
		data: { ok: false, reason: "history_removed" },
	});
	// The PDF lists only the retained line and says lines were removed.
	const print = async () => {
		const printed = await actions.printEquipmentHandout({
			handoutId: issued.handoutId,
			language: "en",
		});
		if (!printed.success) throw new Error(JSON.stringify(printed));
		return (await pdfPageTexts(Buffer.from(printed.data.pdf, "base64"))).join("");
	};
	const text = await print();
	expect(text).toContain("LAP-01");
	expect(text).toContain("Charger");
	expect(text).not.toContain("LAP-02");
	expect(text).toMatch(/removed/i);
	// An officer covering the remaining line's holder prints it.
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 0,
			scope: "selected",
			teamIds: [],
			employeeIds: [ids.holder],
		}),
	);
	session.userId = "t2174i-officer";
	expect(await print()).toContain("LAP-01");
});

it("lets an officer hand out only to employees in their scope", async () => {
	const { items, shirtTypeId, shirtRevision } = await register(["LAP-01", "LAP-02"]);
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 0,
			scope: "selected",
			teamIds: [],
			employeeIds: [ids.holder],
		}),
	);
	session.userId = "t2174i-officer";
	const requestId = crypto.randomUUID();
	const lines = [individual(items[0] as string), quantity(shirtTypeId, shirtRevision)];

	expect(await handout(lines, { employeeId: ids.other })).toEqual({
		success: true,
		data: { ok: false, reason: "forbidden" },
	});
	const issued = await ok(handout(lines, { requestId }));
	expect(issued).toMatchObject({ assignments: [{ lineIndex: 0 }, { lineIndex: 1 }] });

	// Once the holder leaves their scope, even a replay discloses nothing.
	session.userId = "t2174i-owner";
	await ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision: 1,
			scope: "selected",
			teamIds: [],
			employeeIds: [ids.other],
		}),
	);
	session.userId = "t2174i-officer";
	expect(await handout(lines, { requestId })).toEqual({
		success: true,
		data: { ok: false, reason: "forbidden" },
	});
	expect(await issuedState()).toEqual({ assignments: 2, handouts: 1 });
});

it("issues an item once when a handout races a single issue of it", async () => {
	const { items } = await register(["LAP-01", "LAP-02"]);

	const [byHandout, single] = await Promise.all([
		handout([individual(items[1] as string), individual(items[0] as string)]),
		actions.changeEquipment({
			kind: "issue_individual",
			requestId: crypto.randomUUID(),
			itemId: items[0],
			employeeId: ids.other,
			expectedRevision: 1,
			actualDate: "2026-11-02",
			condition: "good",
			returnRequired: true,
		}),
	]);

	const handoutWon = byHandout.success && byHandout.data.ok;
	const singleWon = single.success && single.data.ok;
	expect([handoutWon, singleWon].filter(Boolean)).toHaveLength(1);
	if (handoutWon)
		expect(single).toMatchObject({ success: true, data: { ok: false, reason: "stale_revision" } });
	else
		expect(byHandout).toEqual({
			success: true,
			data: { ok: false, reason: "stale_revision", lineIndex: 1 },
		});
	// The loser left nothing behind: LAP-02 is issued only if the handout won.
	expect(await issuedState()).toEqual(
		handoutWon ? { assignments: 2, handouts: 1 } : { assignments: 1, handouts: 1 },
	);
});

it("issues individual and quantity lines as one handout, each its own assignment", async () => {
	const { items, shirtTypeId, shirtRevision } = await register(["LAP-01", "LAP-02"]);

	const issued = await ok<{
		handoutId: string;
		assignments: { lineIndex: number; assignmentId: string; revision: number }[];
	}>(
		handout([
			individual(items[0] as string, {
				explicitDeadline: "2027-03-31",
				notes: "With sticker",
				accessories: [{ name: "Charger", quantity: 1 }],
			}),
			quantity(shirtTypeId, shirtRevision, { quantity: 3 }),
			// Several quantity lines of one type are allowed, whatever the letter case of its id.
			quantity(shirtTypeId.toUpperCase(), shirtRevision, { quantity: 1, condition: "worn" }),
			individual(items[1] as string),
		]),
	);

	expect(issued.assignments.map((a) => a.lineIndex)).toEqual([0, 1, 2, 3]);
	expect(new Set(issued.assignments.map((a) => a.assignmentId)).size).toBe(4);
	const view = await employeeView();
	const byId = new Map(view.assignments.map((a) => [a.id, a]));
	for (const { assignmentId } of issued.assignments)
		expect(byId.get(assignmentId)?.handoutId).toBe(issued.handoutId);
	const [laptop, shirts, worn, second] = issued.assignments.map((a) => byId.get(a.assignmentId));
	expect(laptop).toMatchObject({
		quantity: 1,
		returnRequired: true,
		explicitDeadline: "2027-03-31",
	});
	expect(laptop?.accessories.map((a) => [a.name, a.issuedQuantity])).toEqual([["Charger", 1]]);
	expect(shirts).toMatchObject({ quantity: 3, returnRequired: false });
	expect(worn).toMatchObject({ quantity: 1 });
	expect(second?.accessories).toEqual([]);

	// The PDF lists every line in handout order, with the accessories that went out.
	const printed = await actions.printEquipmentHandout({
		handoutId: issued.handoutId,
		language: "en",
	});
	if (!printed.success) throw new Error(JSON.stringify(printed));
	const text = (await pdfPageTexts(Buffer.from(printed.data.pdf, "base64"))).join("");
	const first = text.indexOf("LAP-01");
	const shirt = text.indexOf("T-Shirt");
	const last = text.indexOf("LAP-02");
	expect(first).toBeGreaterThan(-1);
	expect(first).toBeLessThan(shirt);
	expect(shirt).toBeLessThan(last);
	expect(text).toContain("Charger");
	// Unticked accessories did not go out.
	expect(text).not.toContain("Bag");
	expect(text).not.toMatch(/removed/i);
});
