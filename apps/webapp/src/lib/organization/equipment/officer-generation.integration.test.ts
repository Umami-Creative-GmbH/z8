import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2181-owner",
	organizationId: "t2181-org",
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

const ids = {
	employee: "21810000-0000-4000-8000-000000000001",
	officerEmployee: "21810000-0000-4000-8000-000000000002",
	period: "21810000-0000-4000-8000-000000000003",
};

async function clean() {
	await pool.query("delete from organization where id like 't2181-%'");
	await pool.query('delete from "user" where id like $1', ["t2181-%"]);
}

beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2181-org','t2181-org','t2181-org','UTC',true,now())",
	);
	for (const [name, role] of [
		["owner", "owner"],
		["officer", "member"],
		["holder", "member"],
	]) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2181-${name}`, `${name}@t2181.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2181-org',$2,'approved',now())",
			[`t2181-${name}`, role],
		);
	}
	await pool.query(
		"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,'t2181-holder','t2181-org','employee',true,now()),($2,'t2181-officer','t2181-org','employee',true,now())",
		[ids.employee, ids.officerEmployee],
	);
	await pool.query(
		"insert into employee_employment_period(id,organization_id,employee_id,status,started_at,start_provenance) values($1,'t2181-org',$2,'open','2024-01-01T00:00:00Z','recorded')",
		[ids.period, ids.employee],
	);
});

afterAll(clean);

beforeEach(async () => {
	session.userId = "t2181-owner";
	session.organizationId = "t2181-org";
	await pool.query("delete from equipment_assignment where organization_id='t2181-org'");
	await pool.query("delete from equipment_handout where organization_id='t2181-org'");
	await pool.query("delete from equipment_command where organization_id='t2181-org'");
	await pool.query("delete from equipment_setup_command where organization_id='t2181-org'");
	await pool.query("delete from equipment_officer_grant where organization_id='t2181-org'");
	await pool.query("delete from equipment_identifier_sequence where organization_id='t2181-org'");
	await pool.query("delete from equipment_item where organization_id='t2181-org'");
	await pool.query("delete from equipment_type where organization_id='t2181-org'");
	await pool.query("delete from equipment_policy where organization_id='t2181-org'");

	await setup({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
	// Grant whole-organization equipment officer authority to t2181-officer.
	const grant = await actions.changeEquipmentOfficerGrant({
		kind: "set_officer_grant",
		requestId: crypto.randomUUID(),
		expectedRevision: 0,
		employeeId: ids.officerEmployee,
		scope: "all",
		teamIds: [],
		employeeIds: [],
	});
	expect(grant).toMatchObject({ success: true, data: { ok: true } });
});

async function setup(input: Record<string, unknown>) {
	const result = await actions.changeEquipmentSetup({
		requestId: crypto.randomUUID(),
		...input,
	});
	expect(result).toMatchObject({ success: true, data: { ok: true } });
	if (!result.success || !result.data.ok) throw new Error("Expected setup command to succeed");
	return result.data;
}

async function overview() {
	const result = await actions.getEquipmentOverview();
	expect(result.success).toBe(true);
	if (!result.success) throw new Error("Expected overview read to succeed");
	return result.data;
}

it("generates identifiers in register_and_issue_individual with collision skipping, manual serials, previews, and idempotent replay", async () => {
	const toner = await setup({
		kind: "create_type",
		name: "Toner",
		trackingMode: "individual",
		defaultReturnRequired: false,
		identifierPrefix: "TONER",
	});
	await setup({
		kind: "set_type_accessories",
		id: toner.id,
		expectedRevision: toner.revision,
		accessories: [{ name: "Cap", quantity: 1 }],
	});
	const fallbackType = await setup({
		kind: "create_type",
		name: "Adapter",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});

	// Seed manual + archived collisions for TONER-0001 and TONER-0002.
	await setup({
		kind: "register_item",
		typeId: toner.id,
		identifier: "  toner-0001 ",
	});
	const archived = await setup({
		kind: "register_item",
		typeId: toner.id,
		identifier: "TONER-0002",
	});
	await setup({
		kind: "archive_item",
		id: archived.id,
		expectedRevision: archived.revision,
	});

	// Switch to equipment officer and check provisional previews in overview.
	session.userId = "t2181-officer";
	const before = await overview();
	expect(before.registrationTypes).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				id: toner.id,
				identifierPrefix: "TONER",
				nextIdentifierPreview: "TONER-0003",
			}),
			expect.objectContaining({
				id: fallbackType.id,
				identifierPrefix: null,
				nextIdentifierPreview: "EQ-0001",
			}),
		]),
	);

	// Register-and-issue with generated identifier + manual serial number + accessory.
	const requestId = crypto.randomUUID();
	const payload = {
		kind: "register_and_issue_individual" as const,
		requestId,
		expectedRevision: 0 as const,
		typeId: toner.id,
		identifierMode: "generate" as const,
		serialNumber: "MFG-T3",
		employeeId: ids.employee,
		actualDate: before.today,
		condition: "good" as const,
		returnRequired: false,
		accessories: [{ name: "Cap", quantity: 1 }],
	};
	const first = await actions.changeEquipment(payload);
	expect(first).toMatchObject({ success: true, data: { ok: true } });
	if (!first.success || !first.data.ok) throw new Error("Expected issue to succeed");

	// Retrying the same requestId replays original assignment without advancing sequence.
	const replay = await actions.changeEquipment(payload);
	expect(replay).toEqual(first);

	// Conflicting payload on same requestId returns request_conflict.
	expect(
		await actions.changeEquipment({
			...payload,
			identifierMode: "manual",
			identifier: "TONER-0003",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "request_conflict" },
	});

	// Fallback EQ prefix also generates cleanly.
	const eqIssued = await actions.changeEquipment({
		kind: "register_and_issue_individual",
		requestId: crypto.randomUUID(),
		expectedRevision: 0,
		typeId: fallbackType.id,
		identifierMode: "generate",
		employeeId: ids.employee,
		actualDate: before.today,
		condition: "good",
		returnRequired: true,
	});
	expect(eqIssued).toMatchObject({ success: true, data: { ok: true } });

	const after = await overview();
	expect(
		after.assignments.map((a) => ({
			identifier: a.identifier,
			serialNumber: a.serialNumber,
		})),
	).toEqual(
		expect.arrayContaining([
			{ identifier: "TONER-0003", serialNumber: "MFG-T3" },
			{ identifier: "EQ-0001", serialNumber: null },
		]),
	);

	// Sequence for TONER is at 3 (not 4), and refused request (future_date) does not advance it.
	expect(
		await actions.changeEquipment({
			kind: "register_and_issue_individual",
			requestId: crypto.randomUUID(),
			expectedRevision: 0,
			typeId: toner.id,
			identifierMode: "generate",
			employeeId: ids.employee,
			actualDate: "2099-01-01",
			condition: "good",
			returnRequired: false,
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "future_date" },
	});
	const seq = await pool.query(
		"select last_value from equipment_identifier_sequence where organization_id='t2181-org' and prefix='TONER'",
	);
	expect(seq.rows[0]?.last_value).toBe(3);
});

it("allocates sequential identifiers atomically for multi-line handouts, rolls back on failure, and replays idempotently", async () => {
	const badge = await setup({
		kind: "create_type",
		name: "Badge",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "BDG",
	});
	const shirts = await setup({
		kind: "create_type",
		name: "Shirt",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	const unavailableItem = await setup({
		kind: "register_item",
		typeId: badge.id,
		identifier: "BDG-0002",
	});
	await pool.query(
		"update equipment_item set status='unavailable' where organization_id='t2181-org' and id=$1",
		[unavailableItem.id],
	);

	session.userId = "t2181-officer";
	const initial = await overview();

	// 1. Atomic rollback: two generated lines succeed before line 2 fails on unavailable item -> nothing commits.
	const failedHandout = await actions.changeEquipment({
		kind: "issue_handout",
		requestId: crypto.randomUUID(),
		employeeId: ids.employee,
		handoutDate: initial.today,
		lines: [
			{
				kind: "new_individual",
				typeId: badge.id,
				identifierMode: "generate",
				condition: "good",
				returnRequired: true,
			},
			{
				kind: "new_individual",
				typeId: badge.id,
				identifierMode: "generate",
				condition: "good",
				returnRequired: true,
			},
			{
				kind: "individual",
				itemId: unavailableItem.id,
				expectedRevision: unavailableItem.revision,
				condition: "good",
				returnRequired: true,
			},
		],
	});
	expect(failedHandout).toMatchObject({
		success: true,
		data: { ok: false, reason: "item_unavailable", lineIndex: 2 },
	});
	const seqAfterRollback = await pool.query(
		"select last_value from equipment_identifier_sequence where organization_id='t2181-org' and prefix='BDG'",
	);
	expect(seqAfterRollback.rows).toHaveLength(0);
	expect((await overview()).assignments).toHaveLength(0);

	// 2. Successful multi-line handout mixing manual new item (BDG-0001), two generated lines (skipping BDG-0001 and BDG-0002 -> BDG-0003, BDG-0004), and quantity line.
	const qtyType = initial.availableQuantityTypes.find((t) => t.id === shirts.id)!;
	const handoutReqId = crypto.randomUUID();
	const handoutPayload = {
		kind: "issue_handout" as const,
		requestId: handoutReqId,
		employeeId: ids.employee,
		handoutDate: initial.today,
		lines: [
			{
				kind: "new_individual" as const,
				typeId: badge.id,
				identifier: "BDG-0001",
				serialNumber: "SN-MAN",
				condition: "good" as const,
				returnRequired: true,
			},
			{
				kind: "new_individual" as const,
				typeId: badge.id,
				identifierMode: "generate" as const,
				serialNumber: "SN-GEN1",
				condition: "good" as const,
				returnRequired: true,
			},
			{
				kind: "new_individual" as const,
				typeId: badge.id,
				identifierMode: "generate" as const,
				condition: "worn" as const,
				returnRequired: false,
			},
			{
				kind: "quantity" as const,
				typeId: qtyType.id,
				expectedTypeRevision: qtyType.revision,
				quantity: 2,
				condition: "good" as const,
				returnRequired: false,
			},
		],
	};
	const first = await actions.changeEquipment(handoutPayload);
	expect(first).toMatchObject({
		success: true,
		data: {
			ok: true,
			handoutId: expect.any(String),
			assignments: [
				{ lineIndex: 0, assignmentId: expect.any(String), revision: 1 },
				{ lineIndex: 1, assignmentId: expect.any(String), revision: 1 },
				{ lineIndex: 2, assignmentId: expect.any(String), revision: 1 },
				{ lineIndex: 3, assignmentId: expect.any(String), revision: 1 },
			],
		},
	});

	// Replay returns the exact same handout result without advancing sequence again.
	const replay = await actions.changeEquipment(handoutPayload);
	expect(replay).toEqual(first);

	const seqRow = await pool.query(
		"select last_value from equipment_identifier_sequence where organization_id='t2181-org' and prefix='BDG'",
	);
	expect(seqRow.rows[0]?.last_value).toBe(4);

	const after = await overview();
	expect(
		after.assignments
			.filter((a) => a.trackingMode === "individual")
			.map((a) => ({ identifier: a.identifier, serialNumber: a.serialNumber })),
	).toEqual(
		expect.arrayContaining([
			{ identifier: "BDG-0001", serialNumber: "SN-MAN" },
			{ identifier: "BDG-0003", serialNumber: "SN-GEN1" },
			{ identifier: "BDG-0004", serialNumber: null },
		]),
	);
});

it("supports opt-in generation in register_historical_individual, preserves pre-deployment manual replay, and keeps update_item manual-only", async () => {
	const keyType = await setup({
		kind: "create_type",
		name: "Key",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "KEY",
	});
	// Manual collision at KEY-0001.
	const existing = await setup({
		kind: "register_item",
		typeId: keyType.id,
		identifier: "key-0001",
	});

	session.userId = "t2181-officer";
	const histReqId = crypto.randomUUID();
	const histPayload = {
		kind: "register_historical_individual" as const,
		requestId: histReqId,
		expectedRevision: 0 as const,
		typeId: keyType.id,
		identifierMode: "generate" as const,
		serialNumber: "KEY-SERIAL",
		employeeId: ids.employee,
		employmentPeriodId: ids.period,
		actualDate: null,
		condition: "unknown" as const,
		returnRequired: true,
	};
	const first = await actions.changeEquipment(histPayload);
	expect(first).toMatchObject({ success: true, data: { ok: true } });
	expect(await actions.changeEquipment(histPayload)).toEqual(first);

	const after = await overview();
	expect(after.assignments).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				identifier: "KEY-0002",
				serialNumber: "KEY-SERIAL",
			}),
		]),
	);

	// Pre-deployment manual register_and_issue_individual fingerprint (without identifierMode) replays cleanly.
	const legacyReqId = crypto.randomUUID();
	const legacyAssignmentId = first.success && first.data.ok ? first.data.id : "";
	const legacyChange = {
		kind: "register_and_issue_individual",
		requestId: legacyReqId,
		expectedRevision: 0,
		actualDate: after.today,
		condition: "good",
		typeId: keyType.id,
		identifier: "KEY-LEGACY",
		employeeId: ids.employee,
		returnRequired: true,
	};
	const legacyHash = createHash("sha256")
		.update(JSON.stringify({ actor: "t2181-officer", change: legacyChange }))
		.digest("hex");
	await pool.query(
		"insert into equipment_command(organization_id,request_id,fingerprint,result) values('t2181-org',$1,$2,$3::jsonb)",
		[legacyReqId, legacyHash, JSON.stringify({ ok: true, id: legacyAssignmentId, revision: 1 })],
	);
	expect(
		await actions.changeEquipment({
			...legacyChange,
			identifierMode: "manual",
		}),
	).toEqual({
		success: true,
		data: { ok: true, id: legacyAssignmentId, revision: 1 },
	});

	// Item maintenance (`update_item`) rejects identifierMode and keeps identifier edits manual-only.
	session.userId = "t2181-owner";
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			expectedRevision: existing.revision,
			itemId: existing.id,
			typeId: keyType.id,
			identifierMode: "generate",
			identifier: "KEY-9999",
			serialNumber: "",
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "invalid_input" },
	});
});
