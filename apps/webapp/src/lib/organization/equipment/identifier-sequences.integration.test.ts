import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2180-owner",
	organizationId: "t2180-org",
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
const pool = integrationAdminPool();

async function clean() {
	await pool.query("delete from organization where id like 't2180-%'");
	await pool.query('delete from "user" where id like $1', ["t2180-%"]);
}

beforeAll(async () => {
	await clean();
	for (const org of ["t2180-org", "t2180-other"]) {
		await pool.query(
			"insert into organization(id,name,slug,equipment_enabled,created_at) values($1,$1,$1,true,now())",
			[org],
		);
	}
	for (const [name, org, role] of [
		["owner", "org", "owner"],
		["other-owner", "other", "owner"],
	]) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2180-${name}`, `${name}@t2180.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2180-${name}`, `t2180-${org}`, role],
		);
	}
});

afterAll(clean);

beforeEach(async () => {
	session.userId = "t2180-owner";
	session.organizationId = "t2180-org";
	for (const org of ["t2180-org", "t2180-other"]) {
		await pool.query("delete from equipment_setup_command where organization_id=$1", [org]);
		await pool.query("delete from equipment_identifier_sequence where organization_id=$1", [org]);
		await pool.query("delete from equipment_item where organization_id=$1", [org]);
		await pool.query("delete from equipment_type where organization_id=$1", [org]);
		await pool.query("delete from equipment_policy where organization_id=$1", [org]);
	}
});

async function accepted(input: Record<string, unknown>) {
	const result = await actions.changeEquipmentSetup({
		requestId: crypto.randomUUID(),
		...input,
	});
	expect(result).toMatchObject({ success: true, data: { ok: true } });
	if (!result.success || !result.data.ok)
		throw new Error("Expected equipment setup command to succeed");
	return result.data;
}

async function setupView() {
	const result = await actions.getEquipmentSetup();
	expect(result.success).toBe(true);
	if (!result.success) throw new Error("Expected setup read to succeed");
	return result.data;
}

async function configurePolicy() {
	return accepted({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
}

it("validates, normalizes, renames, and clears custom prefixes on individual types and refuses them on quantity types", async () => {
	await configurePolicy();

	// Reject malformed prefixes (leading/trailing hyphens, spaces, non-ASCII including ß/ﬁ, >20 chars).
	for (const badPrefix of [
		"-TONER",
		"TONER-",
		"TO NER",
		"TONER_1",
		"TÖNER",
		"ß",
		"ﬁ",
		"A".repeat(21),
	]) {
		expect(
			await actions.changeEquipmentSetup({
				kind: "create_type",
				requestId: crypto.randomUUID(),
				name: "Bad prefix type",
				trackingMode: "individual",
				defaultReturnRequired: true,
				identifierPrefix: badPrefix,
			}),
		).toMatchObject({
			success: true,
			data: { ok: false, reason: "invalid_input" },
		});
	}

	// Refuse custom prefix on quantity types at create and update.
	expect(
		await actions.changeEquipmentSetup({
			kind: "create_type",
			requestId: crypto.randomUUID(),
			name: "Shirts",
			trackingMode: "quantity",
			defaultReturnRequired: false,
			identifierPrefix: "SHIRT",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "individual_required" },
	});

	const shirts = await accepted({
		kind: "create_type",
		name: "Shirts",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: shirts.id,
			expectedRevision: shirts.revision,
			name: "Shirts",
			trackingMode: "quantity",
			defaultReturnRequired: false,
			identifierPrefix: "SHIRT",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "individual_required" },
	});

	// Create an unused individual type with a normalized prefix (1-20 ASCII alphanumeric/internal hyphens).
	const draft = await accepted({
		kind: "create_type",
		name: "Cartridge",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "  toner-k1  ",
	});
	expect(await actions.getEquipmentSetupDetail({ kind: "type", id: draft.id })).toMatchObject({
		success: true,
		data: {
			kind: "type",
			record: {
				identifierPrefix: "TONER-K1",
				nextIdentifierPreview: "TONER-K1-0001",
			},
		},
	});

	// Switching an unused individual type with a prefix to quantity requires clearing its prefix.
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: draft.id,
			expectedRevision: draft.revision,
			name: "Cartridge",
			trackingMode: "quantity",
			defaultReturnRequired: false,
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "individual_required" },
	});

	// Register one generated item, then rename the prefix and verify existing items stay intact.
	const first = await accepted({
		kind: "register_item",
		typeId: draft.id,
		identifierMode: "generate",
		serialNumber: "MFG-001",
	});
	expect(first.identifier).toBe("TONER-K1-0001");

	const afterFirst = await setupView();
	const usedType = afterFirst.types.find((t) => t.id === draft.id)!;
	expect(usedType.nextIdentifierPreview).toBe("TONER-K1-0002");

	const renamed = await accepted({
		kind: "update_type",
		id: draft.id,
		expectedRevision: usedType.revision,
		name: "Cartridge",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "ink",
	});
	const second = await accepted({
		kind: "register_item",
		typeId: draft.id,
		identifierMode: "generate",
	});
	expect(second.identifier).toBe("INK-0001");

	// Clear prefix -> falls back to EQ without rewriting prior items.
	await accepted({
		kind: "update_type",
		id: draft.id,
		expectedRevision: renamed.revision,
		name: "Cartridge",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "   ",
	});
	const third = await accepted({
		kind: "register_item",
		typeId: draft.id,
		identifierMode: "generate",
	});
	expect(third.identifier).toBe("EQ-0001");

	const finalView = await setupView();
	expect(
		finalView.items.map((item) => ({
			id: item.id,
			identifier: item.identifier,
			serialNumber: item.serialNumber,
		})),
	).toEqual(
		expect.arrayContaining([
			{ id: first.id, identifier: "TONER-K1-0001", serialNumber: "MFG-001" },
			{ id: second.id, identifier: "INK-0001", serialNumber: null },
			{ id: third.id, identifier: "EQ-0001", serialNumber: null },
		]),
	);
	expect(finalView.types.find((t) => t.id === draft.id)).toMatchObject({
		identifierPrefix: null,
		nextIdentifierPreview: "EQ-0002",
	});
	expect(finalView.types.find((t) => t.id === shirts.id)).toMatchObject({
		identifierPrefix: null,
		nextIdentifierPreview: null,
	});
});

it("shares per-prefix counters across types, isolates organizations, and never bumps policy revision", async () => {
	const policy = await configurePolicy();
	expect(policy.revision).toBe(1);

	const blackToner = await accepted({
		kind: "create_type",
		name: "Black Toner",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "TONER",
	});
	const cyanToner = await accepted({
		kind: "create_type",
		name: "Cyan Toner",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "toner",
	});
	const laptop = await accepted({
		kind: "create_type",
		name: "Laptop",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const phone = await accepted({
		kind: "create_type",
		name: "Phone",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});

	const t1 = await accepted({
		kind: "register_item",
		typeId: blackToner.id,
		identifierMode: "generate",
	});
	const t2 = await accepted({
		kind: "register_item",
		typeId: cyanToner.id,
		identifierMode: "generate",
	});
	const e1 = await accepted({
		kind: "register_item",
		typeId: laptop.id,
		identifierMode: "generate",
	});
	const e2 = await accepted({
		kind: "register_item",
		typeId: phone.id,
		identifierMode: "generate",
	});

	expect(t1.identifier).toBe("TONER-0001");
	expect(t2.identifier).toBe("TONER-0002");
	expect(e1.identifier).toBe("EQ-0001");
	expect(e2.identifier).toBe("EQ-0002");

	// Generating identifiers never bumps equipment_policy.revision.
	const view = await setupView();
	expect(view.policy).toEqual({ retentionMonths: 24, revision: 1 });
	expect(view.types.find((t) => t.id === blackToner.id)?.nextIdentifierPreview).toBe("TONER-0003");
	expect(view.types.find((t) => t.id === cyanToner.id)?.nextIdentifierPreview).toBe("TONER-0003");

	// Another organization has its own independent counter for the same prefix.
	session.userId = "t2180-other-owner";
	session.organizationId = "t2180-other";
	await configurePolicy();
	const otherToner = await accepted({
		kind: "create_type",
		name: "Toner",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "TONER",
	});
	const otherFirst = await accepted({
		kind: "register_item",
		typeId: otherToner.id,
		identifierMode: "generate",
	});
	expect(otherFirst.identifier).toBe("TONER-0001");
});

it("skips manual, archived, and retired collisions case-insensitively and expands past 9999", async () => {
	await configurePolicy();
	const type = await accepted({
		kind: "create_type",
		name: "Safety Kit",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "SAFE",
	});

	// Pre-populate manual collisions with mixed case, spaces, archived, and retired items.
	await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "  safe-0001  ",
	});
	const archivedItem = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "SaFe-0002",
	});
	await accepted({
		kind: "archive_item",
		id: archivedItem.id,
		expectedRevision: archivedItem.revision,
	});
	const retiredItem = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "SAFE-0003",
	});
	await pool.query(
		"update equipment_item set status='retired' where organization_id='t2180-org' and id=$1",
		[retiredItem.id],
	);
	// Also add a non-numeric suffix with the same prefix to verify query casting safety.
	await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "SAFE-ALPHA",
	});
	await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "SAFE-0005",
	});

	// Provisional preview reflects collision skipping without mutating sequence.
	expect((await setupView()).types[0].nextIdentifierPreview).toBe("SAFE-0004");

	const gen1 = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
	});
	expect(gen1.identifier).toBe("SAFE-0004");

	// Next skips SAFE-0005 and lands on SAFE-0006.
	const gen2 = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
	});
	expect(gen2.identifier).toBe("SAFE-0006");

	// Advance counter to 9999 and verify natural expansion to 10000 while skipping manual 10000.
	await pool.query(
		"update equipment_identifier_sequence set last_value = 9998 where organization_id = 't2180-org' and prefix = 'SAFE'",
	);
	await accepted({
		kind: "register_item",
		typeId: type.id,
		identifier: "safe-10000",
	});
	const gen9999 = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
	});
	expect(gen9999.identifier).toBe("SAFE-9999");

	const gen10001 = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
	});
	expect(gen10001.identifier).toBe("SAFE-10001");
});

it("replays generated registrations idempotently without advancing the counter, detects conflicts, and handles concurrency", async () => {
	await configurePolicy();
	const type = await accepted({
		kind: "create_type",
		name: "Radio",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "RAD",
	});
	const otherType = await accepted({
		kind: "create_type",
		name: "Charger",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "CHG",
	});

	// Reject invalid combinations (generate mode with manual identifier, or manual without identifier).
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_item",
			requestId: crypto.randomUUID(),
			typeId: type.id,
			identifierMode: "generate",
			identifier: "RAD-9999",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "invalid_input" },
	});

	// Replay same requestId with identical generate payload returns the original item without advancing sequence.
	const requestId = crypto.randomUUID();
	const payload = {
		kind: "register_item",
		requestId,
		typeId: type.id,
		identifierMode: "generate",
		serialNumber: "SER-1",
	};
	const first = await actions.changeEquipmentSetup(payload);
	const replay = await actions.changeEquipmentSetup(payload);
	expect(first).toMatchObject({
		success: true,
		data: { ok: true, identifier: "RAD-0001", revision: 1 },
	});
	expect(replay).toEqual(first);

	// Conflicting payloads on the same requestId return request_conflict.
	for (const conflict of [
		{ ...payload, identifierMode: "manual", identifier: "RAD-0001" },
		{ ...payload, typeId: otherType.id },
		{ ...payload, serialNumber: "SER-2" },
	]) {
		expect(await actions.changeEquipmentSetup(conflict)).toMatchObject({
			success: true,
			data: { ok: false, reason: "request_conflict" },
		});
	}

	// Next fresh request gets RAD-0002 (proving replay and conflicts did not advance the sequence).
	const next = await accepted({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
	});
	expect(next.identifier).toBe("RAD-0002");

	// Concurrent generated registrations allocate distinct sequential identifiers cleanly.
	const concurrent = await Promise.all(
		Array.from({ length: 4 }, () =>
			actions.changeEquipmentSetup({
				kind: "register_item",
				requestId: crypto.randomUUID(),
				typeId: type.id,
				identifierMode: "generate",
			}),
		),
	);
	const generatedIds = concurrent
		.map((r) => (r.success && r.data.ok ? r.data.identifier : null))
		.sort();
	expect(generatedIds).toEqual(["RAD-0003", "RAD-0004", "RAD-0005", "RAD-0006"]);

	// Refused generation (archived type) does not advance the sequence.
	const currentType = (await setupView()).types.find((t) => t.id === type.id)!;
	await accepted({
		kind: "archive_type",
		id: type.id,
		expectedRevision: currentType.revision,
	});
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_item",
			requestId: crypto.randomUUID(),
			typeId: type.id,
			identifierMode: "generate",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "archived" },
	});
	const seqRow = await pool.query(
		"select last_value from equipment_identifier_sequence where organization_id = 't2180-org' and prefix = 'RAD'",
	);
	expect(seqRow.rows[0]?.last_value).toBe(6);
});

it("preserves pre-deployment manual register_item replay fingerprints and equates omitted vs explicit manual mode", async () => {
	await configurePolicy();
	const type = await accepted({
		kind: "create_type",
		name: "Monitor",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "MON",
	});

	// 1. Pre-deployment manual command row hashed without `identifierMode`.
	const legacyRequestId = crypto.randomUUID();
	const legacyItemId = crypto.randomUUID();
	const legacyChange = {
		kind: "register_item",
		requestId: legacyRequestId,
		typeId: type.id,
		identifier: "MON-LEGACY",
		serialNumber: "SN-OLD",
	};
	const legacyFingerprint = createHash("sha256")
		.update(JSON.stringify({ actor: "t2180-owner", change: legacyChange }))
		.digest("hex");
	await pool.query(
		"insert into equipment_setup_command(organization_id,request_id,fingerprint,result) values($1,$2,$3,$4::jsonb)",
		[
			"t2180-org",
			legacyRequestId,
			legacyFingerprint,
			JSON.stringify({ ok: true, id: legacyItemId, revision: 1 }),
		],
	);

	// Retrying with original payload (omitted identifierMode) and explicit manual mode both replay cleanly.
	expect(await actions.changeEquipmentSetup(legacyChange)).toEqual({
		success: true,
		data: { ok: true, id: legacyItemId, revision: 1 },
	});
	expect(
		await actions.changeEquipmentSetup({
			identifierMode: "manual",
			serialNumber: "SN-OLD",
			identifier: "MON-LEGACY",
			typeId: type.id,
			requestId: legacyRequestId,
			kind: "register_item",
		}),
	).toEqual({
		success: true,
		data: { ok: true, id: legacyItemId, revision: 1 },
	});
	// Switching the same requestId to generate mode conflicts.
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_item",
			requestId: legacyRequestId,
			typeId: type.id,
			identifierMode: "generate",
			serialNumber: "SN-OLD",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});

	// 2. Fresh manual registration replays identically across omitted vs explicit manual mode regardless of key order.
	const manualRequestId = crypto.randomUUID();
	const firstManual = await actions.changeEquipmentSetup({
		kind: "register_item",
		requestId: manualRequestId,
		typeId: type.id,
		identifier: "MON-M1",
	});
	const explicitManualReplay = await actions.changeEquipmentSetup({
		identifierMode: "manual",
		identifier: "MON-M1",
		typeId: type.id,
		requestId: manualRequestId,
		kind: "register_item",
	});
	expect(explicitManualReplay).toEqual(firstManual);
});
