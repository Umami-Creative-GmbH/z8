import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2182-owner",
	organizationId: "t2182-org",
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

const ids = {
	holder: "21820000-0000-4000-8000-000000000001",
	otherHolder: "21820000-0000-4000-8000-000000000002",
	officer: "21820000-0000-4000-8000-000000000003",
	owner: "21820000-0000-4000-8000-000000000004",
};

async function clean() {
	await pool.query("delete from organization where id like 't2182-%'");
	await pool.query('delete from "user" where id like $1', ["t2182-%"]);
}

beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2182-org','t2182-org','t2182-org','Europe/Berlin',true,now())",
	);
	for (const [name, role] of [
		["owner", "owner"],
		["holder", "member"],
		["other", "member"],
		["officer", "member"],
	]) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2182-${name}`, `${name}@t2182.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2182-org',$2,'approved',now())",
			[`t2182-${name}`, role],
		);
	}
	for (const [id, name] of [
		[ids.owner, "owner"],
		[ids.holder, "holder"],
		[ids.otherHolder, "other"],
		[ids.officer, "officer"],
	]) {
		await pool.query(
			"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,'t2182-org','employee',true,now())",
			[id, `t2182-${name}`],
		);
		await pool.query(
			"insert into employee_employment_period(id,organization_id,employee_id,status,started_at,start_provenance,created_at) values($1,'t2182-org',$2,'open','2024-01-01T00:00:00Z','recorded',now())",
			[crypto.randomUUID(), id],
		);
	}
});

afterAll(clean);

beforeEach(async () => {
	session.userId = "t2182-owner";
	session.organizationId = "t2182-org";
	clock.now = "2026-11-05T10:00:00Z";
	await pool.query("delete from equipment_assignment where organization_id='t2182-org'");
	await pool.query("delete from equipment_handout where organization_id='t2182-org'");
	await pool.query("delete from equipment_command where organization_id='t2182-org'");
	await pool.query("delete from equipment_setup_command where organization_id='t2182-org'");
	await pool.query("delete from equipment_identifier_sequence where organization_id='t2182-org'");
	await pool.query("delete from equipment_item_readiness_event where organization_id='t2182-org'");
	await pool.query("delete from equipment_item where organization_id='t2182-org'");
	await pool.query("delete from equipment_type where organization_id='t2182-org'");
	await pool.query("delete from equipment_officer_grant where organization_id='t2182-org'");
	await pool.query("delete from equipment_policy where organization_id='t2182-org'");
});

async function setupOk(input: Record<string, unknown>) {
	const result = await actions.changeEquipmentSetup({
		requestId: crypto.randomUUID(),
		...input,
	});
	expect(result).toMatchObject({ success: true, data: { ok: true } });
	if (!result.success || !result.data.ok)
		throw new Error("Expected setup change to succeed");
	return result.data;
}

async function equipmentOk(input: Record<string, unknown>) {
	const result = await actions.changeEquipment({
		requestId: crypto.randomUUID(),
		...input,
	});
	expect(result).toMatchObject({ success: true, data: { ok: true } });
	if (!result.success || !result.data.ok)
		throw new Error("Expected equipment change to succeed");
	return result.data;
}

async function overview() {
	const result = await actions.getEquipmentOverview({});
	expect(result.success).toBe(true);
	if (!result.success) throw new Error("Expected overview to succeed");
	return result.data;
}

async function configurePolicy() {
	return setupOk({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
}

it("manages default equipment lifespan on individual types, refuses it on quantity types, and never alters existing items", async () => {
	await configurePolicy();

	// Quantity types refuse defaultLifespan on create and update.
	expect(
		await actions.changeEquipmentSetup({
			kind: "create_type",
			requestId: crypto.randomUUID(),
			name: "Gloves",
			trackingMode: "quantity",
			defaultReturnRequired: false,
			defaultLifespan: { value: 90, unit: "days" },
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "individual_required" } });

	const gloves = await setupOk({
		kind: "create_type",
		name: "Gloves",
		trackingMode: "quantity",
		defaultReturnRequired: false,
	});
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: gloves.id,
			expectedRevision: gloves.revision,
			name: "Gloves",
			trackingMode: "quantity",
			defaultReturnRequired: false,
			defaultLifespan: { value: 6, unit: "months" },
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "individual_required" } });

	// Individual type supports days and months; switching unused type with lifespan to quantity requires clearing it.
	const helmet = await setupOk({
		kind: "create_type",
		name: "Safety Helmet",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "HLM",
		defaultLifespan: { value: 36, unit: "months" },
	});
	expect(await actions.getEquipmentSetup()).toMatchObject({
		success: true,
		data: {
			timezone: "Europe/Berlin",
			today: "2026-11-05",
			types: expect.arrayContaining([
				expect.objectContaining({
					id: helmet.id,
					defaultLifespan: { value: 36, unit: "months" },
				}),
			]),
		},
	});
	expect(
		await actions.changeEquipmentSetup({
			kind: "update_type",
			requestId: crypto.randomUUID(),
			id: helmet.id,
			expectedRevision: helmet.revision,
			name: "Safety Helmet",
			trackingMode: "quantity",
			defaultReturnRequired: true,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "individual_required" } });

	// Register an item with an explicit usable-until date.
	const registered = await setupOk({
		kind: "register_item",
		typeId: helmet.id,
		identifier: "HLM-0001",
		usableUntilDate: "2029-11-05",
	});

	// Updating or clearing the type's default lifespan never modifies existing items.
	const afterRegister = await actions.getEquipmentSetupDetail({
		kind: "type",
		id: helmet.id,
	});
	if (!afterRegister.success || !afterRegister.data || afterRegister.data.kind !== "type")
		throw new Error("Expected type detail");
	const updated = await setupOk({
		kind: "update_type",
		id: helmet.id,
		expectedRevision: afterRegister.data.record.revision,
		name: "Safety Helmet",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "HLM",
		defaultLifespan: { value: 180, unit: "days" },
	});
	await setupOk({
		kind: "update_type",
		id: helmet.id,
		expectedRevision: updated.revision,
		name: "Safety Helmet",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "HLM",
		defaultLifespan: null,
	});
	const itemDetail = await actions.getEquipmentSetupDetail({
		kind: "item",
		id: registered.id,
	});
	expect(itemDetail).toMatchObject({
		success: true,
		data: {
			kind: "item",
			record: {
				id: registered.id,
				usableUntilDate: "2029-11-05",
				pastUsableUntil: false,
			},
		},
	});

	// Direct database CHECK constraint rejects half-null, out-of-range, invalid-unit, and quantity lifespans.
	for (const [mode, val, unit] of [
		["individual", 30, null],
		["individual", null, "days"],
		["individual", 0, "days"],
		["individual", 36501, "days"],
		["individual", 1201, "months"],
		["individual", 10, "years"],
		["quantity", 30, "days"],
	] as const) {
		await expect(
			pool.query(
				"insert into equipment_type(id,organization_id,name,tracking_mode,default_return_required,default_lifespan_value,default_lifespan_unit,created_by,updated_by) values($1,'t2182-org','Check Test',$2,true,$3,$4,'t2182-owner','t2182-owner')",
				[crypto.randomUUID(), mode, val, unit],
			),
		).rejects.toThrow(/equipment_type_default_lifespan_check/);
	}
	// Exact upper bounds (36,500 days and 1,200 months) are accepted on individual types.
	for (const [val, unit] of [
		[36500, "days"],
		[1200, "months"],
	] as const) {
		await expect(
			pool.query(
				"insert into equipment_type(id,organization_id,name,tracking_mode,default_return_required,default_lifespan_value,default_lifespan_unit,created_by,updated_by) values($1,'t2182-org','Bound OK','individual',true,$2,$3,'t2182-owner','t2182-owner')",
				[crypto.randomUUID(), val, unit],
			),
		).resolves.toBeDefined();
	}
});

it("refuses past usable-until dates on non-historical registration without consuming sequences and preserves legacy replay compatibility", async () => {
	await configurePolicy();
	const type = await setupOk({
		kind: "create_type",
		name: "Battery Pack",
		trackingMode: "individual",
		defaultReturnRequired: true,
		identifierPrefix: "BAT",
	});

	// Past date refused on setup register_item without allocating sequence or marking type used.
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_item",
			requestId: crypto.randomUUID(),
			typeId: type.id,
			identifierMode: "generate",
			usableUntilDate: "2026-11-04",
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "usable_until_in_past" } });
	expect(
		(
			await pool.query(
				"select count(*)::int as c from equipment_identifier_sequence where organization_id='t2182-org'",
			)
		).rows[0].c,
	).toBe(0);
	expect(
		(await pool.query("select used_at from equipment_type where id=$1", [type.id]))
			.rows[0].used_at,
	).toBeNull();

	// Today itself is accepted (inclusive).
	const todayItem = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifierMode: "generate",
		usableUntilDate: "2026-11-05",
	});
	expect(todayItem.identifier).toBe("BAT-0001");

	// Past date refused on register_and_issue_individual and issue_handout inline registration.
	expect(
		await actions.changeEquipment({
			kind: "register_and_issue_individual",
			requestId: crypto.randomUUID(),
			typeId: type.id,
			identifierMode: "generate",
			usableUntilDate: "2026-11-04",
			expectedRevision: 0,
			employeeId: ids.holder,
			actualDate: "2026-11-05",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline: null,
		}),
	).toMatchObject({ success: true, data: { ok: false, reason: "usable_until_in_past" } });

	expect(
		await actions.changeEquipment({
			kind: "issue_handout",
			requestId: crypto.randomUUID(),
			employeeId: ids.holder,
			handoutDate: "2026-11-05",
			lines: [
				{
					kind: "new_individual",
					typeId: type.id,
					identifierMode: "generate",
					usableUntilDate: "2026-11-04",
					condition: "good",
					notes: "",
					returnRequired: true,
					explicitDeadline: null,
				},
			],
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "usable_until_in_past", lineIndex: 0 },
	});

	// Pre-deployment manual registration fingerprint compatibility (usableUntilDate omitted vs null).
	const legacyRequestId = crypto.randomUUID();
	const legacyFingerprint = createHash("sha256")
		.update(
			JSON.stringify({
				actor: "t2182-owner",
				change: {
					kind: "register_item",
					requestId: legacyRequestId,
					typeId: type.id,
					identifier: "BAT-LEGACY",
				},
			}),
		)
		.digest("hex");
	await pool.query(
		"insert into equipment_setup_command(organization_id,request_id,fingerprint,result) values('t2182-org',$1,$2,$3)",
		[
			legacyRequestId,
			legacyFingerprint,
			JSON.stringify({ ok: true, id: crypto.randomUUID(), revision: 1 }),
		],
	);
	expect(
		await actions.changeEquipmentSetup({
			kind: "register_item",
			requestId: legacyRequestId,
			typeId: type.id,
			identifier: "BAT-LEGACY",
			usableUntilDate: null,
		}),
	).toMatchObject({ success: true, data: { ok: true, revision: 1 } });
});

it("enforces organization-local midnight expiry on live issuance and transfers without mutating status or letting clear_item bypass expiry", async () => {
	await configurePolicy();
	const type = await setupOk({
		kind: "create_type",
		name: "First Aid Kit",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	const kit = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifier: "FAK-01",
		usableUntilDate: "2026-11-05",
	});

	// 2026-11-05T22:59:59Z is 2026-11-05 23:59:59 in Europe/Berlin (still usable).
	clock.now = "2026-11-05T22:59:59Z";
	const beforeMidnight = await overview();
	expect(beforeMidnight.today).toBe("2026-11-05");
	expect(beforeMidnight.availableItems.map((i) => i.id)).toContain(kit.id);
	const issued = await equipmentOk({
		kind: "issue_individual",
		itemId: kit.id,
		expectedRevision: kit.revision,
		employeeId: ids.holder,
		actualDate: "2026-11-05",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: "2026-11-20",
	});

	// 2026-11-05T23:00:00Z is 2026-11-06 00:00:00 in Europe/Berlin (past usable-until date!).
	clock.now = "2026-11-05T23:00:00Z";
	const afterMidnight = await overview();
	expect(afterMidnight.today).toBe("2026-11-06");
	const heldAssignment = afterMidnight.assignments.find((a) => a.id === issued.id);
	expect(heldAssignment).toMatchObject({
		usableUntilDate: "2026-11-05",
		pastUsableUntil: true,
		transfer: undefined,
	});

	// Transfer is refused with item_past_usable_until while the item stays held by original holder.
	const itemRevAfterIssue = (
		await pool.query("select revision, status from equipment_item where id=$1", [kit.id])
	).rows[0];
	expect(itemRevAfterIssue.status).toBe("available");
	expect(
		await actions.changeEquipment({
			kind: "transfer_equipment",
			requestId: crypto.randomUUID(),
			assignmentId: issued.id,
			expectedRevision: issued.revision,
			expectedIssuanceRevision: itemRevAfterIssue.revision,
			employeeId: ids.otherHolder,
			quantity: 1,
			receipt: { actualDate: "2026-11-06", condition: "good", notes: "" },
			issue: {
				actualDate: "2026-11-06",
				condition: "good",
				notes: "",
				returnRequired: true,
				explicitDeadline: null,
			},
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "item_past_usable_until" },
	});

	// Physical receipt as damaged still works normally even when past usable-until date.
	await equipmentOk({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: issued.revision,
		actualDate: "2026-11-06",
		condition: "damaged",
		notes: "Latch cracked",
	});

	// Clear the damage — status returns to 'available', yet live issuance remains blocked!
	const damagedItem = (await overview()).readinessItems.find((i) => i.id === kit.id);
	expect(damagedItem).toMatchObject({
		status: "unavailable",
		pastUsableUntil: true,
		canClear: true,
	});
	const cleared = await equipmentOk({
		kind: "clear_item",
		itemId: kit.id,
		expectedRevision: damagedItem!.revision,
	});

	const afterClear = await overview();
	expect(afterClear.availableItems).toEqual([]);
	expect(afterClear.readinessItems.find((i) => i.id === kit.id)).toMatchObject({
		status: "available",
		pastUsableUntil: true,
		expiringSoon: false,
	});
	expect(
		await actions.changeEquipment({
			kind: "issue_individual",
			requestId: crypto.randomUUID(),
			itemId: kit.id,
			expectedRevision: cleared.revision,
			employeeId: ids.otherHolder,
			actualDate: "2026-11-06",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline: null,
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "item_past_usable_until" },
	});
	expect(
		await actions.changeEquipment({
			kind: "issue_handout",
			requestId: crypto.randomUUID(),
			employeeId: ids.otherHolder,
			handoutDate: "2026-11-06",
			lines: [
				{
					kind: "individual",
					itemId: kit.id,
					expectedRevision: cleared.revision,
					condition: "good",
					notes: "",
					returnRequired: true,
					explicitDeadline: null,
				},
			],
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "item_past_usable_until", lineIndex: 0 },
	});

	// Only the explicit clearance event exists; expiry never created readiness events.
	const events = (
		await pool.query(
			"select kind from equipment_item_readiness_event where item_id=$1 order by item_revision",
			[kit.id],
		)
	).rows;
	expect(events).toEqual([{ kind: "clearance" }]);
});

it("keeps held expired items fully functional for custody, accessories, return closure, and recovery", async () => {
	await configurePolicy();
	const type = await setupOk({
		kind: "create_type",
		name: "Gas Detector",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setupOk({
		kind: "set_type_accessories",
		id: type.id,
		expectedRevision: type.revision,
		accessories: [{ name: "Calibration Cap", quantity: 1 }],
	});

	const issued = await equipmentOk({
		kind: "register_and_issue_individual",
		typeId: type.id,
		identifier: "GD-01",
		usableUntilDate: "2026-11-05",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: "2026-11-05",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: "2026-11-10",
		accessories: [{ name: "Calibration Cap", quantity: 1 }],
	});

	// Advance past usable-until date while held.
	clock.now = "2026-11-08T10:00:00Z";
	const staffView = await overview();
	const assignment = staffView.assignments.find((a) => a.id === issued.id)!;
	expect(assignment).toMatchObject({
		held: true,
		outstanding: true,
		effectiveDeadline: "2026-11-10",
		usableUntilDate: "2026-11-05",
		pastUsableUntil: true,
		canReceive: true,
		canCloseException: true,
	});

	// Holder sees usable-until date read-only on personal equipment.
	session.userId = "t2182-holder";
	const personal = await actions.getMyEquipment();
	expect(personal).toMatchObject({
		success: true,
		data: {
			assignments: [
				expect.objectContaining({
					id: issued.id,
					usableUntilDate: "2026-11-05",
					pastUsableUntil: true,
				}),
			],
		},
	});
	session.userId = "t2182-owner";

	// Close as lost, then physically recover both the item and its owed accessory!
	const closed = await equipmentOk({
		kind: "close_return",
		assignmentId: issued.id,
		expectedRevision: assignment.revision,
		outcome: "lost",
		quantity: 1,
		accessories: [
			{ accessoryId: assignment.accessories[0].id, quantity: 1 },
		],
		reason: "Reported missing on site",
	});
	const afterClose = (await overview()).assignments.find((a) => a.id === issued.id)!;
	const itemException = afterClose.exceptions[0];
	const accException = afterClose.accessoryExceptions![0];
	await equipmentOk({
		kind: "receive_exception",
		assignmentId: issued.id,
		expectedRevision: closed.revision,
		exceptionId: itemException.id,
		quantity: 1,
		accessories: [
			{
				exceptionId: accException.id,
				quantity: 1,
			},
		],
		actualDate: "2026-11-08",
		condition: "good",
		notes: "Found in van",
	});
	const afterRecovery = (await overview()).assignments.find((a) => a.id === issued.id)!;
	expect(afterRecovery).toMatchObject({
		held: false,
		outstanding: false,
		physicallyReceivedQuantity: 1,
		recoveredQuantity: 1,
	});
});

it("enforces historical usable-until date rules for known and unknown dates", async () => {
	await configurePolicy();
	const type = await setupOk({
		kind: "create_type",
		name: "Harness",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});

	// Historical registration refuses actualDate > usableUntilDate.
	expect(
		await actions.changeEquipment({
			kind: "register_historical_individual",
			requestId: crypto.randomUUID(),
			typeId: type.id,
			identifier: "HAR-BAD",
			usableUntilDate: "2025-05-01",
			expectedRevision: 0,
			employeeId: ids.holder,
			actualDate: "2025-05-02",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline: null,
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "conflicting_history" },
	});

	// Historical registration allows past usableUntilDate when actualDate <= usableUntilDate.
	await equipmentOk({
		kind: "register_historical_individual",
		typeId: type.id,
		identifier: "HAR-OK",
		usableUntilDate: "2025-05-01",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: "2025-05-01",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});

	// Historical registration allows past usableUntilDate when actualDate is unknown (null).
	await equipmentOk({
		kind: "register_historical_individual",
		typeId: type.id,
		identifier: "HAR-UNK",
		usableUntilDate: "2025-05-01",
		expectedRevision: 0,
		employeeId: ids.holder,
		actualDate: null,
		condition: "unknown",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});

	// Pre-registered item that later expires: historical handover requires actualDate <= usableUntilDate and allows unknown date.
	clock.now = "2025-01-10T10:00:00Z";
	const preRegistered = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifier: "HAR-PRE",
		usableUntilDate: "2025-06-01",
	});
	clock.now = "2026-11-05T10:00:00Z";

	// Excluded from live availableItems, still present in historicalItems!
	const view = await overview();
	expect(view.availableItems.map((i) => i.id)).not.toContain(preRegistered.id);
	expect(view.historicalItems?.map((i) => i.id)).toContain(preRegistered.id);

	expect(
		await actions.changeEquipment({
			kind: "record_historical_individual",
			requestId: crypto.randomUUID(),
			itemId: preRegistered.id,
			expectedRevision: preRegistered.revision,
			employeeId: ids.otherHolder,
			actualDate: "2025-06-02",
			condition: "good",
			notes: "",
			returnRequired: true,
			explicitDeadline: null,
		}),
	).toMatchObject({
		success: true,
		data: { ok: false, reason: "conflicting_history" },
	});

	await equipmentOk({
		kind: "record_historical_individual",
		itemId: preRegistered.id,
		expectedRevision: preRegistered.revision,
		employeeId: ids.otherHolder,
		actualDate: "2025-05-15",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});
});

it("computes expiringSoon and pastUsableUntil flags and honors officer scope", async () => {
	await configurePolicy();
	const type = await setupOk({
		kind: "create_type",
		name: "Respirator",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});

	// Register three items: expiring in 15 days (covered holder), expiring in 45 days (uncovered holder), and past date (covered holder).
	const soon = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifier: "RSP-SOON",
		usableUntilDate: "2026-11-20",
	});
	const far = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifier: "RSP-FAR",
		usableUntilDate: "2026-12-20",
	});
	const past = await setupOk({
		kind: "register_item",
		typeId: type.id,
		identifier: "RSP-PAST",
		usableUntilDate: "2026-11-05",
	});

	await equipmentOk({
		kind: "issue_individual",
		itemId: soon.id,
		expectedRevision: soon.revision,
		employeeId: ids.holder,
		actualDate: "2026-11-05",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});
	await equipmentOk({
		kind: "issue_individual",
		itemId: far.id,
		expectedRevision: far.revision,
		employeeId: ids.otherHolder,
		actualDate: "2026-11-05",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});
	await equipmentOk({
		kind: "issue_individual",
		itemId: past.id,
		expectedRevision: past.revision,
		employeeId: ids.holder,
		actualDate: "2026-11-05",
		condition: "good",
		notes: "",
		returnRequired: true,
		explicitDeadline: null,
	});

	// Grant limited-scope officer coverage over `ids.holder` only.
	await actions.changeEquipmentOfficerGrant({
		kind: "set_officer_grant",
		requestId: crypto.randomUUID(),
		expectedRevision: 0,
		employeeId: ids.officer,
		scope: "selected",
		teamIds: [],
		employeeIds: [ids.holder],
	});

	// Advance one day so `RSP-PAST` expires while `RSP-SOON` stays within 30 days.
	clock.now = "2026-11-06T10:00:00Z";
	const ownerView = await overview();
	expect(ownerView.readinessItems).toHaveLength(3);
	expect(ownerView.readinessItems.find((i) => i.id === soon.id)).toMatchObject({
		expiringSoon: true,
		pastUsableUntil: false,
	});
	expect(ownerView.readinessItems.find((i) => i.id === far.id)).toMatchObject({
		expiringSoon: false,
		pastUsableUntil: false,
	});
	expect(ownerView.readinessItems.find((i) => i.id === past.id)).toMatchObject({
		expiringSoon: false,
		pastUsableUntil: true,
	});

	// Scoped officer sees ONLY items covered by their grant (never `RSP-FAR`).
	session.userId = "t2182-officer";
	const officerView = await overview();
	expect(officerView.readinessItems.map((i) => i.identifier)).toEqual([
		"RSP-PAST",
		"RSP-SOON",
	]);
});
