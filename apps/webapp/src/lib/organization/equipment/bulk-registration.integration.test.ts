import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { pdfPageTexts, pdfQrCodeTexts } from "./label-pdf.test.fixture";

const session = vi.hoisted(() => ({
	userId: "t2184-owner",
	organizationId: "t2184-org",
}));
const clock = vi.hoisted(() => ({ now: "2026-11-05T10:00:00Z" }));

vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/headers", async () =>
	(await import("@/test/integration-harness")).nextHeaders(),
);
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
vi.mock("@/lib/app-url", () => ({
	getDefaultAppBaseUrl: () => "https://app.z8.example",
}));
vi.mock("@/tolgee/server", () => ({
	getTranslate: async () => (_key: string, fallback: string) => fallback,
}));
vi.mock("@/lib/datetime/temporal-core", async (original) => {
	const actual =
		await original<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...actual,
		systemClock: { nowInstant: () => actual.parseInstant(clock.now) },
	};
});

const actions = await import("./actions");
const pool = integrationAdminPool();

async function clean() {
	await pool.query("drop trigger if exists t2184_fail_bulk on equipment_item");
	await pool.query("drop function if exists t2184_fail_bulk()");
	await pool.query("delete from organization where id like 't2184-%'");
	await pool.query('delete from "user" where id like $1', ["t2184-%"]);
}

beforeAll(async () => {
	await clean();
	for (const org of ["t2184-org", "t2184-other"]) {
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
			[org],
		);
	}
	for (const [name, org, role] of [
		["owner", "org", "owner"],
		["other-owner", "other", "owner"],
	]) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2184-${name}`, `${name}@t2184.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2184-${name}`, `t2184-${org}`, role],
		);
	}
});

afterAll(clean);

beforeEach(async () => {
	session.userId = "t2184-owner";
	session.organizationId = "t2184-org";
	clock.now = "2026-11-05T10:00:00Z";
	await pool.query("drop trigger if exists t2184_fail_bulk on equipment_item");
	await pool.query("drop function if exists t2184_fail_bulk()");
	for (const org of ["t2184-org", "t2184-other"]) {
		await pool.query("delete from equipment_setup_command where organization_id=$1", [org]);
		await pool.query("delete from equipment_identifier_sequence where organization_id=$1", [org]);
		await pool.query("delete from equipment_item where organization_id=$1", [org]);
		await pool.query("delete from equipment_type where organization_id=$1", [org]);
		await pool.query("delete from equipment_policy where organization_id=$1", [org]);
	}
});

async function setupSingle(input: Record<string, unknown>) {
	const result = await actions.changeEquipmentSetup({
		requestId: crypto.randomUUID(),
		...input,
	});
	expect(result).toMatchObject({ success: true, data: { ok: true } });
	if (!result.success || !result.data.ok || !("id" in result.data))
		throw new Error("Expected single setup change to succeed");
	return result.data;
}

async function configurePolicy() {
	return setupSingle({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
}

it("refuses bulk registration without policy, on quantity/archived types, out-of-range counts, and past usable-until dates with zero side effects", async () => {
	const toner = await setupSingle({
		kind: "create_type",
		name: "Toner",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "TONER",
	});
	// Policy required first.
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_items_bulk",
			requestId: crypto.randomUUID(),
			typeId: toner.id,
			count: 3,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "policy_required" } });

	await configurePolicy();

	const shirts = await setupSingle({
		kind: "create_type",
		name: "Shirts",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	const archived = await setupSingle({
		kind: "create_type",
		name: "Old Type",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setupSingle({
		kind: "archive_type",
		id: archived.id,
		expectedRevision: archived.revision,
	});

	expect(
		await actions.changeEquipmentSetup({
			kind: "register_items_bulk",
			requestId: crypto.randomUUID(),
			typeId: shirts.id,
			count: 3,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "individual_required" } });

	expect(
		await actions.changeEquipmentSetup({
			kind: "register_items_bulk",
			requestId: crypto.randomUUID(),
			typeId: archived.id,
			count: 3,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "archived" } });

	for (const badCount of [0, -1, 101, 1.5]) {
		expect(
			await actions.changeEquipmentSetup({
				kind: "register_items_bulk",
				requestId: crypto.randomUUID(),
				typeId: toner.id,
				count: badCount,
			}),
		).toMatchObject({ success: true, data: { ok: false, reason: "invalid_input" } });
	}

	// Past usable-until date refused without consuming sequence or marking type used.
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_items_bulk",
			requestId: crypto.randomUUID(),
			typeId: toner.id,
			count: 5,
			usableUntilDate: "2026-11-04",
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "usable_until_in_past" } });

	expect(
		(await pool.query("select count(*)::int as c from equipment_item where organization_id='t2184-org'"))
			.rows[0].c,
	).toBe(0);
	expect(
		(await pool.query("select count(*)::int as c from equipment_identifier_sequence where organization_id='t2184-org'"))
			.rows[0].c,
	).toBe(0);
	expect(
		(await pool.query("select used_at from equipment_type where id=$1", [toner.id]))
			.rows[0].used_at,
	).toBeNull();
});

it("creates items atomically skipping collisions, copies accessories, replays identically, and prints labels for the exact batch", async () => {
	await configurePolicy();
	const toner = await setupSingle({
		kind: "create_type",
		name: "Toner Cartridge",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "TONER",
	});
	await setupSingle({
		kind: "set_type_accessories",
		id: toner.id,
		expectedRevision: toner.revision,
		accessories: [{ name: "Seal Clip", quantity: 2 }],
	});

	// Create manual active collision TONER-0002 and archived collision TONER-0004.
	await setupSingle({
		kind: "register_item",
		typeId: toner.id,
		identifier: "toner-0002",
	});
	const archivedCollision = await setupSingle({
		kind: "register_item",
		typeId: toner.id,
		identifier: "TONER-0004",
	});
	await setupSingle({
		kind: "archive_item",
		id: archivedCollision.id,
		expectedRevision: archivedCollision.revision,
	});

	const policyRevBefore = (
		await pool.query(
			"select revision from equipment_policy where organization_id='t2184-org'",
		)
	).rows[0].revision;

	const requestId = crypto.randomUUID();
	const bulkCommand = {
		kind: "register_items_bulk" as const,
		requestId,
		typeId: toner.id,
		count: 4,
		usableUntilDate: "2027-05-05",
	};
	const first = await actions.changeEquipmentSetup(bulkCommand);
	expect(first.success).toBe(true);
	if (!first.success || !first.data.ok) throw new Error("Expected bulk batch to succeed");
	expect(first.data.items.map((item) => item.identifier)).toEqual([
		"TONER-0001",
		"TONER-0003",
		"TONER-0005",
		"TONER-0006",
	]);

	// Policy revision was not bumped.
	expect(
		(
			await pool.query(
				"select revision from equipment_policy where organization_id='t2184-org'",
			)
		).rows[0].revision,
	).toBe(policyRevBefore);

	// Every item copied default accessories, stored usableUntilDate, and has null serialNumber.
	const dbItems = (
		await pool.query(
			"select id, identifier, serial_number, usable_until_date::text, accessories from equipment_item where organization_id='t2184-org' and id = any($1::uuid[]) order by identifier",
			[first.data.items.map((item) => item.id)],
		)
	).rows;
	expect(dbItems).toHaveLength(4);
	for (const row of dbItems) {
		expect(row.serial_number).toBeNull();
		expect(row.usable_until_date).toBe("2027-05-05");
		expect(row.accessories).toEqual([{ name: "Seal Clip", quantity: 2 }]);
	}

	// Exact replay returns the same batch without allocating more items or advancing the sequence.
	const replay = await actions.changeEquipmentSetup(bulkCommand);
	expect(replay).toEqual(first);
	expect(
		(
			await pool.query(
				"select last_value from equipment_identifier_sequence where organization_id='t2184-org' and prefix='TONER'",
			)
		).rows[0].last_value,
	).toBe(6);

	// Changing count or usableUntilDate on the same requestId returns request_conflict.
	expect(
		await actions.changeEquipmentSetup({ ...bulkCommand, count: 5 }),
	).toMatchObject({ success: true, data: { ok: false, reason: "request_conflict" } });
	expect(
		await actions.changeEquipmentSetup({ ...bulkCommand, usableUntilDate: null }),
	).toMatchObject({ success: true, data: { ok: false, reason: "request_conflict" } });

	// Omitted vs explicit null usableUntilDate share one canonical fingerprint.
	const undatedRequestId = crypto.randomUUID();
	const undatedFirst = await actions.changeEquipmentSetup({
		kind: "register_items_bulk",
		requestId: undatedRequestId,
		typeId: toner.id,
		count: 1,
	});
	const undatedReplay = await actions.changeEquipmentSetup({
		kind: "register_items_bulk",
		requestId: undatedRequestId,
		typeId: toner.id,
		count: 1,
		usableUntilDate: null,
	});
	expect(undatedReplay).toEqual(undatedFirst);

	// Label printing works directly with the newly created batch item IDs.
	const printed = await actions.printEquipmentLabels({
		itemIds: first.data.items.map((item) => item.id),
		layout: "sheet",
		startPosition: 1,
	});
	expect(printed.success).toBe(true);
	if (!printed.success) throw new Error("Expected label print to succeed");
	const pdf = Buffer.from(printed.data.pdf, "base64");
	expect(pdfQrCodeTexts(pdf).toSorted()).toEqual(
		first.data.items
			.map((item) => `https://app.z8.example/equipment/items/${item.id}`)
			.toSorted(),
	);
	const pageText = (await pdfPageTexts(pdf)).join("\n");
	for (const item of first.data.items) {
		expect(pageText).toContain(item.identifier);
	}
});

it("supports the maximum batch size of 100 and rolls back completely if a mid-batch failure occurs", async () => {
	await configurePolicy();
	const type = await setupSingle({
		kind: "create_type",
		name: "Sensor",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "SNS",
	});

	// Inject a trigger that aborts on the 2nd inserted row to verify full transaction rollback.
	await pool.query(`
		create function t2184_fail_bulk() returns trigger language plpgsql as $$
		begin
			if new.identifier = 'SNS-0002' then
				raise exception 'simulated mid-batch failure';
			end if;
			return new;
		end;
		$$;
		create trigger t2184_fail_bulk before insert on equipment_item
		for each row execute function t2184_fail_bulk();
	`);
	const failed = await actions.changeEquipmentSetup({
		kind: "register_items_bulk",
		requestId: crypto.randomUUID(),
		typeId: type.id,
		count: 3,
	});
	expect(failed.success).toBe(false);
	expect(
		(await pool.query("select count(*)::int as c from equipment_item where organization_id='t2184-org'"))
			.rows[0].c,
	).toBe(0);
	expect(
		(await pool.query("select count(*)::int as c from equipment_identifier_sequence where organization_id='t2184-org'"))
			.rows[0].c,
	).toBe(0);

	// Remove trigger and register exact cap of 100 items.
	await pool.query("drop trigger t2184_fail_bulk on equipment_item");
	await pool.query("drop function t2184_fail_bulk()");
	const maxBatch = await actions.changeEquipmentSetup({
		kind: "register_items_bulk",
		requestId: crypto.randomUUID(),
		typeId: type.id,
		count: 100,
		usableUntilDate: "2026-11-05",
	});
	expect(maxBatch.success).toBe(true);
	if (!maxBatch.success || !maxBatch.data.ok) throw new Error("Expected 100-item batch to succeed");
	expect(maxBatch.data.items).toHaveLength(100);
	expect(maxBatch.data.items[0]?.identifier).toBe("SNS-0001");
	expect(maxBatch.data.items[99]?.identifier).toBe("SNS-0100");
});
