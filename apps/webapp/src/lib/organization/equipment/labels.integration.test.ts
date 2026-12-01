/**
 * #2105: printing equipment labels. Only staff with authority over every
 * selected item get a PDF; its QR codes open the permanent item route and its
 * labels never name the holder.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { pdfPageTexts, pdfQrCodeTexts } from "./label-pdf.test.fixture";

const session = vi.hoisted(() => ({
	userId: "t2105i-owner",
	organizationId: "t2105i-org",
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

const actions = await import("./actions");
const pool = integrationAdminPool();
const ids = {
	holder: "21050000-0000-4000-8000-000000000001",
	other: "21050000-0000-4000-8000-000000000002",
	officer: "21050000-0000-4000-8000-000000000003",
	foreign: "21050000-0000-4000-8000-000000000004",
	missing: "21050000-0000-4000-8000-0000000000ff",
};
const refused = { success: false, code: "AuthorizationError" };

async function clean() {
	await pool.query("delete from organization where id like 't2105i-%'");
	await pool.query('delete from "user" where id like $1', ["t2105i-%"]);
}
beforeAll(async () => {
	await clean();
	for (const [org, name] of [
		["t2105i-org", "Bäckerei Müller GmbH"],
		["t2105i-other", "Other Org"],
	])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$2,$1,'Europe/Berlin',true,now())",
			[org, name],
		);
	for (const [name, org, role, employeeId] of [
		["owner", "t2105i-org", "owner", null],
		["holder", "t2105i-org", "member", ids.holder],
		["other", "t2105i-org", "member", ids.other],
		["officer", "t2105i-org", "member", ids.officer],
		["foreign", "t2105i-other", "owner", ids.foreign],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2105i-${name}`, `Person ${name}`, `${name}@t2105i.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2105i-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,$3,'employee',true,now())",
				[employeeId, `t2105i-${name}`, org],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2105i-owner";
	session.organizationId = "t2105i-org";
	for (const org of ["t2105i-org", "t2105i-other"])
		for (const table of [
			"equipment_officer_grant",
			"equipment_assignment",
			"equipment_command",
			"equipment_setup_command",
			"equipment_item",
			"equipment_type",
			"equipment_policy",
		])
			await pool.query(`delete from ${table} where organization_id=$1`, [org]);
	await pool.query("update organization set equipment_enabled=true where id like 't2105i-%'");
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

/** The signed-in owner's organization gets a laptop type with the given items, and a cable quantity type. */
async function register(identifiers: string[]) {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const laptop = await setup({
		kind: "create_type",
		name: "Notebook Größe M",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const cables = await setup({
		kind: "create_type",
		name: "USB cable",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	const items: string[] = [];
	for (const identifier of identifiers)
		items.push((await setup({ kind: "register_item", typeId: laptop.id, identifier })).id);
	return { items, quantityTypeId: cables.id };
}
const issue = (itemId: string, employeeId: string) =>
	change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision: 1,
		actualDate: "2026-11-01",
		condition: "good",
		returnRequired: true,
	});
const print = (itemIds: string[], layout: "sheet" | "single" = "sheet", startPosition = 1) =>
	actions.printEquipmentLabels({ itemIds, layout, startPosition });
const pdfOf = (result: Awaited<ReturnType<typeof print>>) => {
	if (!result.success) throw new Error(JSON.stringify(result));
	return Buffer.from(result.data.pdf, "base64");
};

it("prints the selected items' labels with QR codes of their locale-free item URLs and never the holder", async () => {
	const { items } = await register(["LAP-01", "LAP-02"]);
	await issue(items[0] as string, ids.holder);

	const result = await print(items);

	expect(result).toMatchObject({ success: true, data: { filename: "equipment-labels.pdf" } });
	const pdf = pdfOf(result);
	expect(pdfQrCodeTexts(pdf).toSorted()).toEqual(
		items.map((id) => `https://app.z8.example/equipment/items/${id}`).toSorted(),
	);
	const [text] = await pdfPageTexts(pdf);
	for (const shown of ["LAP-01", "LAP-02", "Notebook Größe M", "Bäckerei Müller GmbH"])
		expect(text).toContain(shown);
	expect(text).not.toContain("Person holder");
});

it("prints every authorized label in request order when the IDs arrive in mixed case", async () => {
	const { items } = await register(["LAP-01", "LAP-02", "LAP-03"]);
	const [first, second, third] = items as [string, string, string];

	const mixed = `${second.slice(0, 8).toUpperCase()}${second.slice(8)}`;
	const result = await print([third.toUpperCase(), first, mixed, third], "single");

	// One page per label, in the order requested; the repeated ID prints once.
	expect(await pdfPageTexts(pdfOf(result))).toEqual([
		expect.stringContaining("LAP-03"),
		expect.stringContaining("LAP-01"),
		expect.stringContaining("LAP-02"),
	]);
	expect(pdfQrCodeTexts(pdfOf(result)).toSorted()).toEqual(
		[third, first, second].map((id) => `https://app.z8.example/equipment/items/${id}`).toSorted(),
	);
});

it("refuses an identifier the label fonts cannot draw, naming the character", async () => {
	const { items } = await register(["LAP-01", "LAP 😀 02"]);

	expect(await print(items)).toMatchObject({
		success: false,
		code: "ValidationError",
		refusal: "unprintable_characters",
		details: { characters: ["U+1F600"] },
	});
});

it("names a single item's label file after its identifier", async () => {
	const { items } = await register(["LAP 07/Ü"]);
	expect(await print(items, "single")).toMatchObject({
		success: true,
		data: { filename: "equipment-label-lap-07-u.pdf" },
	});
});

it("refuses the whole print for another organization's, a missing or a quantity type's ID", async () => {
	const { items, quantityTypeId } = await register(["LAP-01"]);
	session.userId = "t2105i-foreign";
	session.organizationId = "t2105i-other";
	const foreign = await register(["FOREIGN-01"]);
	session.userId = "t2105i-owner";
	session.organizationId = "t2105i-org";

	for (const stray of [foreign.items[0] as string, ids.missing, quantityTypeId])
		expect(await print([items[0] as string, stray])).toMatchObject(refused);
	// The other organization's owner cannot print ours either.
	session.userId = "t2105i-foreign";
	session.organizationId = "t2105i-other";
	expect(await print(items)).toMatchObject(refused);
});

it("lets an officer print only items their scope covers", async () => {
	const { items } = await register(["LAP-01", "LAP-02"]);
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
	session.userId = "t2105i-officer";

	expect(pdfQrCodeTexts(pdfOf(await print([covered])))).toEqual([
		`https://app.z8.example/equipment/items/${covered}`,
	]);
	expect(await print([covered, outside])).toMatchObject(refused);
	// Employees without a grant print nothing, not even what they hold.
	session.userId = "t2105i-holder";
	expect(await print([outside])).toMatchObject(refused);
});

it("refuses while equipment tracking is off and rejects malformed requests", async () => {
	const { items } = await register(["LAP-01"]);
	expect(await print(items, "sheet", 25)).toMatchObject({
		success: false,
		code: "ValidationError",
	});
	expect(await print([])).toMatchObject({ success: false, code: "ValidationError" });
	expect(await print(["not-a-uuid"])).toMatchObject({ success: false, code: "ValidationError" });
	// Over the cap, the refusal names the limit instead of reading as a stale selection.
	const tooMany = Array.from(
		{ length: 241 },
		(_, index) => `21050000-0000-4000-8000-${String(index).padStart(12, "0")}`,
	);
	expect(await print(tooMany)).toMatchObject({
		success: false,
		code: "ValidationError",
		refusal: "too_many_labels",
		details: { max: 240 },
	});
	await pool.query("update organization set equipment_enabled=false where id='t2105i-org'");
	expect(await print(items)).toMatchObject(refused);
});

it("keeps printed equipment labels date-free even when an item has a usable-until date (#2185)", async () => {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
	const type = await setup({
		kind: "create_type",
		name: "Safety Helmet",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const item = await setup({
		kind: "register_item",
		typeId: type.id,
		identifier: "HLM-001",
		usableUntilDate: "2099-06-30",
	});

	for (const layout of ["sheet", "single"] as const) {
		const pdf = pdfOf(await print([item.id], layout));
		const text = (await pdfPageTexts(pdf)).join("");
		expect(text).toContain("HLM-001");
		expect(text).toContain("Safety Helmet");
		for (const forbidden of ["2099", "Jun 30", "30. Juni", "Usable until", "Nutzbar bis"])
			expect(text).not.toContain(forbidden);
	}
});
