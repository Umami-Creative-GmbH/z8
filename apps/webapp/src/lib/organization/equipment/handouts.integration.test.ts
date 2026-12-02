/**
 * #2168 (spec #2165): every issue belongs to an equipment handout, and any
 * handout prints as a receipt PDF (Übergabeprotokoll) for those allowed to see
 * every one of its retained lines.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { pdfPageTexts } from "./label-pdf.test.fixture";

const session = vi.hoisted(() => ({
	userId: "t2168i-owner",
	organizationId: "t2168i-org",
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
	holder: "21680000-0000-4000-8000-000000000001",
	other: "21680000-0000-4000-8000-000000000002",
	officer: "21680000-0000-4000-8000-000000000003",
	foreign: "21680000-0000-4000-8000-000000000004",
	missing: "21680000-0000-4000-8000-0000000000ff",
};
const refused = { success: false, code: "AuthorizationError" };

async function clean() {
	await pool.query("delete from organization where id like 't2168i-%'");
	await pool.query('delete from "user" where id like $1', ["t2168i-%"]);
}
beforeAll(async () => {
	await clean();
	for (const [org, name] of [
		["t2168i-org", "Müller"],
		["t2168i-other", "Other Org"],
	])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$2,$1,'Europe/Berlin',true,now())",
			[org, name],
		);
	await pool.query(
		"insert into organization_profile(organization_id,legal_company_name,address_line_1,postal_code,city,country) values('t2168i-org','Bäckerei Müller GmbH','Hauptstraße 5','10115','Berlin','DE')",
	);
	for (const [name, display, org, role, employeeId, number] of [
		["owner", "Olga Owner", "t2168i-org", "owner", null, null],
		["holder", "Jürgen Weiß", "t2168i-org", "member", ids.holder, "P-0042"],
		["other", "Otto Other", "t2168i-org", "member", ids.other, null],
		["officer", "Anna Officer", "t2168i-org", "member", ids.officer, null],
		["foreign", "Fritz Foreign", "t2168i-other", "owner", ids.foreign, null],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2168i-${name}`, display, `${name}@t2168i.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2168i-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,employee_number,updated_at) values($1,$2,$3,'employee',true,$4,now())",
				[employeeId, `t2168i-${name}`, org, number],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2168i-owner";
	session.organizationId = "t2168i-org";
	for (const org of ["t2168i-org", "t2168i-other"])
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
		])
			await pool.query(`delete from ${table} where organization_id=$1`, [org]);
	await pool.query("update organization set equipment_enabled=true where id like 't2168i-%'");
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

/** The signed-in owner's organization gets a laptop type with the given items, and a shirt quantity type. */
async function register(identifiers: string[]) {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const laptop = await setup({
		kind: "create_type",
		name: "Notebook Größe M",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const shirts = await setup({
		kind: "create_type",
		name: "T-Shirt",
		trackingMode: "quantity",
		defaultReturnRequired: false,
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
	return { items, laptopTypeId: laptop.id, shirtTypeId: shirts.id };
}
const issue = (itemId: string, employeeId = ids.holder, extra: Record<string, unknown> = {}) =>
	change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision: 1,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		explicitDeadline: "2027-03-31",
		...extra,
	});
async function assignment(id: string) {
	const result = await actions.getEquipmentAssignment(id);
	if (!result.success) throw new Error(JSON.stringify(result));
	const view = result.data.assignments.find((a) => a.id === id);
	if (!view) throw new Error(`Assignment ${id} not readable`);
	return view;
}
async function handoutOf(assignmentId: string) {
	const { handoutId } = await assignment(assignmentId);
	if (!handoutId) throw new Error(`Assignment ${assignmentId} has no handout`);
	return handoutId;
}
const print = (handoutId: string, language: "de" | "en" = "en") =>
	actions.printEquipmentHandout({ handoutId, language });
async function printed(handoutId: string, language: "de" | "en" = "en") {
	const result = await print(handoutId, language);
	if (!result.success) throw new Error(JSON.stringify(result));
	return {
		filename: result.data.filename,
		text: (await pdfPageTexts(Buffer.from(result.data.pdf, "base64"))).join(""),
	};
}

it("prints a single issue's handout with the organization's legal identity, the people, the date and the line", async () => {
	const { items } = await register(["LAP-01"]);
	const issued = await issue(items[0] as string);
	const handoutId = await handoutOf(issued.id);

	const { filename, text } = await printed(handoutId);

	expect(filename).toMatch(/^equipment-handout-[0-9a-f]{8}\.pdf$/);
	for (const shown of [
		"Equipment handout",
		"Bäckerei Müller GmbH",
		"Hauptstraße 5",
		"10115 Berlin",
		"Jürgen Weiß",
		"P-0042",
		"Olga Owner",
		"Nov 2, 2026",
		"Notebook Größe M",
		"LAP-01",
		"SN-LAP-01",
		"Mar 31, 2027",
		"Europe/Berlin",
		handoutId.slice(0, 8).toUpperCase(),
	])
		expect(text).toContain(shown);
	expect(text).not.toContain("corrected later");
	// German on request, whatever the printer's own language.
	const german = (await printed(handoutId, "de")).text;
	expect(german).toContain("Übergabedatum");
	expect(german).toContain("2. Nov. 2026");
	expect(german).not.toContain("Equipment handout");
});

it("falls back to the organization's display name without a legal profile", async () => {
	session.userId = "t2168i-foreign";
	session.organizationId = "t2168i-other";
	const { shirtTypeId } = await register([]);
	const issued = await change({
		kind: "issue_quantity",
		typeId: shirtTypeId,
		employeeId: ids.foreign,
		expectedRevision: 1,
		quantity: 3,
		actualDate: "2026-11-02",
		condition: "worn",
		returnRequired: false,
	});

	const { text } = await printed(await handoutOf(issued.id));
	for (const shown of ["Other Org", "Fritz Foreign", "T-Shirt", "Worn", "Keep"])
		expect(text).toContain(shown);
	expect(text).not.toContain("Personnel number");
});

it("gives every single-issue path its own one-line handout", async () => {
	const { items, laptopTypeId, shirtTypeId } = await register(["LAP-01", "LAP-02", "LAP-03"]);
	const [first, second, third] = items as [string, string, string];
	const issuedIndividual = await issue(first);
	const issuedQuantity = await change({
		kind: "issue_quantity",
		typeId: shirtTypeId,
		employeeId: ids.holder,
		expectedRevision: 1,
		quantity: 2,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: false,
	});
	const registered = await change({
		kind: "register_and_issue_individual",
		typeId: laptopTypeId,
		identifier: "LAP-NEW",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
	});
	const historical = {
		employeeId: ids.holder,
		actualDate: null,
		condition: "unknown",
		returnRequired: true,
	};
	const historicalIndividual = await change({
		kind: "record_historical_individual",
		...historical,
		itemId: second,
		expectedRevision: 1,
	});
	const historicalQuantity = await change({
		kind: "record_historical_quantity",
		...historical,
		typeId: shirtTypeId,
		// The type's first issue marked it used.
		expectedRevision: 2,
		quantity: 1,
	});
	const historicalRegistered = await change({
		kind: "register_historical_individual",
		...historical,
		typeId: laptopTypeId,
		identifier: "LAP-OLD",
		expectedRevision: 0,
	});
	const before = await issue(third, ids.other);
	const transferred = await change({
		kind: "transfer_equipment",
		assignmentId: before.id,
		expectedRevision: before.revision,
		employeeId: ids.holder,
		quantity: 1,
		expectedIssuanceRevision: 2,
		receipt: { actualDate: "2026-11-03", condition: "good" },
		issue: { actualDate: "2026-11-03", condition: "good", returnRequired: true },
	});

	const shown: [string, string][] = [
		[issuedIndividual.id, "LAP-01"],
		[issuedQuantity.id, "T-Shirt"],
		[registered.id, "LAP-NEW"],
		[historicalIndividual.id, "LAP-02"],
		[historicalQuantity.id, "T-Shirt"],
		[historicalRegistered.id, "LAP-OLD"],
		[transferred.id, "LAP-03"],
	];
	const handouts = new Set<string>();
	for (const [assignmentId, line] of shown) {
		const handoutId = await handoutOf(assignmentId);
		handouts.add(handoutId);
		expect((await printed(handoutId)).text).toContain(line);
	}
	expect(handouts.size).toBe(shown.length);
	// The transfer's receipt leg does not move the first holder's handout.
	expect(await handoutOf(before.id)).not.toBe(await handoutOf(transferred.id));
	// A historical entry with an unknown date prints it as unknown.
	expect((await printed(await handoutOf(historicalQuantity.id))).text).toContain("Unknown");
});

it("prints the original issue values and marks a line corrected later", async () => {
	const { items } = await register(["LAP-01"]);
	const issued = await issue(items[0] as string);
	const handoutId = await handoutOf(issued.id);
	await change({
		kind: "correct_issue",
		assignmentId: issued.id,
		expectedRevision: issued.revision,
		reason: "Scratched lid noticed on the same day",
		quantity: 1,
		actualDate: "2026-11-02",
		condition: "damaged",
		notes: "",
		returnRequired: true,
		explicitDeadline: "2027-03-31",
		employmentPeriodId: null,
	});

	const { text } = await printed(handoutId);
	expect(text).toContain("Good");
	expect(text).not.toContain("Damaged");
	expect(text).toContain("corrected later, see Z8");
});

it("marks a line corrected later when only an accessory's handed-out count was corrected", async () => {
	const { laptopTypeId } = await register([]);
	const {
		rows: [type],
	} = await pool.query("select revision from equipment_type where id=$1", [laptopTypeId]);
	await setup({
		kind: "set_type_accessories",
		id: laptopTypeId,
		expectedRevision: type.revision,
		accessories: [{ name: "Charger", quantity: 2 }],
	});
	const item = await setup({
		kind: "register_item",
		typeId: laptopTypeId,
		identifier: "LAP-01",
		serialNumber: "SN-LAP-01",
	});
	const issued = await issue(item.id, ids.holder, {
		accessories: [{ name: "Charger", quantity: 2 }],
	});
	const handoutId = await handoutOf(issued.id);
	const view = await assignment(issued.id);
	const charger = view.accessories[0];
	if (!charger) throw new Error("The charger was not handed out");
	expect((await printed(handoutId)).text).not.toContain("corrected later");

	await change({
		kind: "correct_issue",
		assignmentId: issued.id,
		expectedRevision: view.revision,
		reason: "Only one charger was in the box",
		quantity: 1,
		actualDate: "2026-11-02",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: "2027-03-31",
		employmentPeriodId: null,
		accessories: [{ accessoryId: charger.id, quantity: 1 }],
	});

	const { text } = await printed(handoutId);
	expect(text).toContain("corrected later, see Z8");
	// The receipt keeps what was handed over, not the corrected count.
	expect(text).toContain("2 × Charger");
	expect(text).not.toContain("1 × Charger");
});

it("lets owners, covering officers and the employee themselves print, and refuses everyone else", async () => {
	const { items } = await register(["LAP-01", "LAP-02"]);
	const mine = await handoutOf((await issue(items[0] as string, ids.holder)).id);
	const theirs = await handoutOf((await issue(items[1] as string, ids.other)).id);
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

	expect(await print(mine)).toMatchObject({ success: true });
	// An officer whose scope covers every line.
	session.userId = "t2168i-officer";
	expect(await print(mine)).toMatchObject({ success: true });
	expect(await print(theirs)).toMatchObject(refused);
	// The employee their own handout, nobody else's.
	session.userId = "t2168i-holder";
	expect(await print(mine)).toMatchObject({ success: true });
	expect(await print(theirs)).toMatchObject(refused);
	session.userId = "t2168i-other";
	expect(await print(mine)).toMatchObject(refused);
	// Another organization, a missing handout and equipment switched off.
	session.userId = "t2168i-foreign";
	session.organizationId = "t2168i-other";
	expect(await print(mine)).toMatchObject(refused);
	session.userId = "t2168i-owner";
	session.organizationId = "t2168i-org";
	expect(await print(ids.missing)).toMatchObject(refused);
	expect(await actions.printEquipmentHandout({ handoutId: mine, language: "fr" })).toMatchObject({
		success: false,
		code: "ValidationError",
	});
	await pool.query("update organization set equipment_enabled=false where id='t2168i-org'");
	expect(await print(mine)).toMatchObject(refused);
});

it("refuses a name the PDF fonts cannot draw, naming the character", async () => {
	const { items } = await register(["LAP 😀 01"]);
	const handoutId = await handoutOf((await issue(items[0] as string)).id);

	expect(await print(handoutId)).toMatchObject({
		success: false,
		code: "ValidationError",
		refusal: "unprintable_characters",
		details: { characters: ["U+1F600"] },
	});
});

/** Assignments from before this feature: no handout and no recorded handout line. */
async function forgetHandouts() {
	await pool.query(
		"update equipment_assignment set handout_id=null, handout_line=null where organization_id='t2168i-org'",
	);
	await pool.query("delete from equipment_handout where organization_id='t2168i-org'");
}
/** Applies migration 0381 twice: a replay creates nothing more. */
async function backfill() {
	const migration = readFileSync(join(process.cwd(), "drizzle/0381_equipment_handout.sql"), "utf8");
	for (let run = 0; run < 2; run++)
		for (const statement of migration.split("--> statement-breakpoint"))
			await pool.query(statement);
}

it("reprints what was handed over after the type is renamed and the item is corrected", async () => {
	const { items, laptopTypeId } = await register(["LAP-01"]);
	const handoutId = await handoutOf((await issue(items[0] as string)).id);
	const {
		rows: [type],
	} = await pool.query("select revision from equipment_type where id=$1", [laptopTypeId]);
	await setup({
		kind: "update_type",
		id: laptopTypeId,
		expectedRevision: type.revision,
		name: "Workstation",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	// An identifier and serial number correction (#2167) changes the item itself, even while issued.
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: items[0],
			// The issue advanced the item's revision.
			expectedRevision: 2,
			typeId: laptopTypeId,
			identifier: "LAP-99",
			serialNumber: "SN-NEW",
		}),
	).toMatchObject({ success: true, data: { ok: true } });

	const { text } = await printed(handoutId);
	for (const shown of ["Notebook Größe M", "LAP-01", "SN-LAP-01"]) expect(text).toContain(shown);
	for (const hidden of ["Workstation", "LAP-99", "SN-NEW"]) expect(text).not.toContain(hidden);
});

it("prints the registered address under the display name when no legal name is set", async () => {
	await pool.query(
		"update organization_profile set legal_company_name='' where organization_id='t2168i-org'",
	);
	try {
		const { items } = await register(["LAP-01"]);
		const { text } = await printed(await handoutOf((await issue(items[0] as string)).id));
		for (const shown of ["Müller", "Hauptstraße 5", "10115 Berlin", "DE"])
			expect(text).toContain(shown);
		expect(text).not.toContain("Bäckerei");
	} finally {
		await pool.query(
			"update organization_profile set legal_company_name='Bäckerei Müller GmbH' where organization_id='t2168i-org'",
		);
	}
});

it("backfills a line's original terms from its earliest correction, even when the clock recorded them out of order", async () => {
	const { items } = await register(["LAP-01"]);
	const issued = await issue(items[0] as string);
	const correct = (expectedRevision: number, explicitDeadline: string) =>
		change({
			kind: "correct_issue",
			assignmentId: issued.id,
			expectedRevision,
			reason: "Return date agreed again",
			quantity: 1,
			actualDate: "2026-11-02",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline,
			employmentPeriodId: null,
		});
	const first = await correct(issued.revision, "2027-04-30");
	await correct(first.revision, "2027-05-31");
	// Clock skew: the later correction carries the earlier timestamp.
	await pool.query(
		"update equipment_correction set recorded_at = recorded_at - expected_revision * interval '1 hour' where organization_id='t2168i-org'",
	);
	await forgetHandouts();

	await backfill();

	const { text } = await printed(await handoutOf(issued.id));
	expect(text).toContain("Mar 31, 2027");
	for (const later of ["Apr 30, 2027", "May 31, 2027"]) expect(text).not.toContain(later);
	expect(text).toContain("corrected later, see Z8");
});

it("backfills one handout per assignment that existed before handouts, from its original issue", async () => {
	const { items } = await register(["LAP-01"]);
	const issued = await issue(items[0] as string);
	await forgetHandouts();
	expect((await assignment(issued.id)).handoutId).toBeNull();

	await backfill();

	const handoutId = await handoutOf(issued.id);
	const { text } = await printed(handoutId);
	for (const shown of ["Jürgen Weiß", "Olga Owner", "Nov 2, 2026", "LAP-01"])
		expect(text).toContain(shown);
	const { rows } = await pool.query(
		"select count(*)::int as n from equipment_handout where organization_id='t2168i-org'",
	);
	expect(rows[0].n).toBe(1);
});

it("deletes a handout with its last retained assignment", async () => {
	const { items } = await register(["LAP-01"]);
	const issued = await issue(items[0] as string, ids.holder, {
		returnRequired: false,
		explicitDeadline: null,
	});
	const handoutId = await handoutOf(issued.id);
	await pool.query(
		"update equipment_assignment set last_activity_at=now() - interval '5 years' where organization_id='t2168i-org'",
	);

	expect(await cleanupEquipmentHistory(db, "t2168i-org")).toEqual({ deletedCount: 1 });

	expect(await print(handoutId)).toMatchObject(refused);
	const { rows } = await pool.query(
		"select count(*)::int as n from equipment_handout where id=$1",
		[handoutId],
	);
	expect(rows[0].n).toBe(0);
});

it("snapshots usableUntilDate across all individual issuance paths, keeps reprints immutable after item edits, and omits it on legacy handouts (#2185)", async () => {
	const { laptopTypeId, shirtTypeId } = await register([]);
	const dated = (identifier: string, usableUntilDate: string | null) =>
		setup({
			kind: "register_item",
			typeId: laptopTypeId,
			identifier,
			serialNumber: `SN-${identifier}`,
			...(usableUntilDate ? { usableUntilDate } : {}),
		});
	const singleItem = await dated("UU-SINGLE", "2099-06-30");
	const undatedItem = await dated("UU-UNDATED", null);
	const handoutExistingItem = await dated("UU-HANDOUT", "2099-07-15");
	const transferItem = await dated("UU-TRANSFER", "2099-08-20");
	const historicalItem = await dated("UU-HIST", "2099-05-10");

	const singleIssued = await issue(singleItem.id);
	const undatedIssued = await issue(undatedItem.id);
	const regAndIssue = await change({
		kind: "register_and_issue_individual",
		typeId: laptopTypeId,
		identifier: "UU-REG",
		usableUntilDate: "2099-06-15",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
	});
	const multiHandoutOutcome = await actions.changeEquipment({
		requestId: crypto.randomUUID(),
		kind: "issue_handout",
		employeeId: ids.holder,
		handoutDate: "2026-11-02",
		lines: [
			{
				kind: "individual",
				itemId: handoutExistingItem.id,
				expectedRevision: 1,
				condition: "good",
				returnRequired: true,
			},
			{
				kind: "new_individual",
				typeId: laptopTypeId,
				identifier: "UU-HANDOUT-NEW",
				usableUntilDate: "2099-07-25",
				condition: "good",
				returnRequired: true,
			},
			{
				kind: "quantity",
				typeId: shirtTypeId,
				expectedTypeRevision: 1,
				quantity: 2,
				condition: "good",
				returnRequired: false,
			},
		],
	});
	if (!multiHandoutOutcome.success || !multiHandoutOutcome.data.ok)
		throw new Error(JSON.stringify(multiHandoutOutcome));
	const [handoutExistingAssignment, handoutNewAssignment, handoutQuantityAssignment] =
		multiHandoutOutcome.data.assignments;
	if (!handoutExistingAssignment || !handoutNewAssignment || !handoutQuantityAssignment)
		throw new Error("Missing multi-line handout assignments");
	const transferBefore = await issue(transferItem.id, ids.other);
	const transferred = await change({
		kind: "transfer_equipment",
		assignmentId: transferBefore.id,
		expectedRevision: transferBefore.revision,
		employeeId: ids.holder,
		quantity: 1,
		expectedIssuanceRevision: 2,
		receipt: { actualDate: "2026-11-03", condition: "good" },
		issue: { actualDate: "2026-11-03", condition: "good", returnRequired: true },
	});
	const histExisting = await change({
		kind: "record_historical_individual",
		itemId: historicalItem.id,
		expectedRevision: 1,
		employeeId: ids.holder,
		actualDate: "2026-11-01",
		condition: "unknown",
		returnRequired: true,
	});
	const histReg = await change({
		kind: "register_historical_individual",
		typeId: laptopTypeId,
		identifier: "UU-HIST-NEW",
		usableUntilDate: "2099-05-20",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: null,
		condition: "unknown",
		returnRequired: true,
	});

	const snapshotOf = async (assignmentId: string) => {
		const {
			rows: [row],
		} = await pool.query("select handout_line from equipment_assignment where id=$1", [assignmentId]);
		return row.handout_line as Record<string, unknown>;
	};
	expect(await snapshotOf(singleIssued.id)).toMatchObject({ usableUntilDate: "2099-06-30" });
	expect(await snapshotOf(undatedIssued.id)).toMatchObject({ usableUntilDate: null });
	expect("usableUntilDate" in (await snapshotOf(undatedIssued.id))).toBe(true);
	expect(await snapshotOf(regAndIssue.id)).toMatchObject({ usableUntilDate: "2099-06-15" });
	expect(await snapshotOf(handoutExistingAssignment.assignmentId)).toMatchObject({
		usableUntilDate: "2099-07-15",
	});
	expect(await snapshotOf(handoutNewAssignment.assignmentId)).toMatchObject({
		usableUntilDate: "2099-07-25",
	});
	expect("usableUntilDate" in (await snapshotOf(handoutQuantityAssignment.assignmentId))).toBe(
		false,
	);
	expect(await snapshotOf(transferred.id)).toMatchObject({ usableUntilDate: "2099-08-20" });
	expect(await snapshotOf(histExisting.id)).toMatchObject({ usableUntilDate: "2099-05-10" });
	expect(await snapshotOf(histReg.id)).toMatchObject({ usableUntilDate: "2099-05-20" });

	const singleHandoutId = await handoutOf(singleIssued.id);
	const englishBefore = (await printed(singleHandoutId, "en")).text;
	expect(englishBefore).toContain("Usable until:");
	expect(englishBefore).toContain("Jun 30, 2099");
	const germanBefore = (await printed(singleHandoutId, "de")).text;
	expect(germanBefore).toContain("Nutzbar bis:");
	expect(germanBefore).toContain("30. Juni 2099");

	const multiText = (await printed(multiHandoutOutcome.data.handoutId, "en")).text;
	expect(multiText).toContain("Jul 15, 2099");
	expect(multiText).toContain("Jul 25, 2099");

	// Later item usable-until corrections never alter the handout reprint or mark it corrected.
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: singleItem.id,
			expectedRevision: 2,
			typeId: laptopTypeId,
			identifier: "UU-SINGLE",
			serialNumber: "SN-UU-SINGLE",
			usableUntilDate: "2099-09-15",
			reason: "Manufacturer extended certification",
		}),
	).toMatchObject({ success: true, data: { ok: true } });
	const afterEdit = (await printed(singleHandoutId, "en")).text;
	expect(afterEdit).toContain("Jun 30, 2099");
	expect(afterEdit).not.toContain("Sep 15, 2099");
	expect(afterEdit).not.toContain("corrected later");

	// Clearing the item's live usable-until date also leaves the reprint unchanged.
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: singleItem.id,
			expectedRevision: 3,
			typeId: laptopTypeId,
			identifier: "UU-SINGLE",
			serialNumber: "SN-UU-SINGLE",
			usableUntilDate: null,
			reason: "No longer subject to expiry",
		}),
	).toMatchObject({ success: true, data: { ok: true } });
	expect((await printed(singleHandoutId, "en")).text).toContain("Jun 30, 2099");

	// Undated items omit the usable-until field cleanly, even if a live date is set later.
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: undatedItem.id,
			expectedRevision: 2,
			typeId: laptopTypeId,
			identifier: "UU-UNDATED",
			serialNumber: "SN-UU-UNDATED",
			usableUntilDate: "2099-10-01",
		}),
	).toMatchObject({ success: true, data: { ok: true } });
	const undatedText = (await printed(await handoutOf(undatedIssued.id), "en")).text;
	expect(undatedText).not.toContain("Usable until");
	expect(undatedText).not.toContain("Oct 1, 2099");

	// Pre-feature legacy handouts (without usableUntilDate in handout_line, or without handout_line at all)
	// omit it cleanly even when the live item has a usable-until date.
	await pool.query(
		"update equipment_assignment set handout_line = handout_line - 'usableUntilDate' where id=$1",
		[histExisting.id],
	);
	const legacyText = (await printed(await handoutOf(histExisting.id), "en")).text;
	expect(legacyText).toContain("UU-HIST");
	expect(legacyText).not.toContain("Usable until");
	expect(legacyText).not.toContain("May 10, 2099");

	await pool.query("update equipment_assignment set handout_line = null where id=$1", [
		histReg.id,
	]);
	const preSnapshotText = (await printed(await handoutOf(histReg.id), "en")).text;
	expect(preSnapshotText).toContain("UU-HIST-NEW");
	expect(preSnapshotText).not.toContain("Usable until");
	expect(preSnapshotText).not.toContain("May 20, 2099");
});
