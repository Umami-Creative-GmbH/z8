/**
 * #2173 (ADR 0016): equipment transfers carry accessories. The receipt leg records
 * what the first employee handed back, anything else stays owed by them, and the new
 * issue starts with what was handed back. Corrections amend both legs with a reason.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2173a-owner",
	organizationId: "t2173a-org",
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
const { accessorySettlementColumns, settle } = await import("./settlement");
const pool = integrationAdminPool();
const ids = {
	holder: "21730000-0000-4000-8000-000000000001",
	next: "21730000-0000-4000-8000-000000000002",
	owner: "21730000-0000-4000-8000-000000000003",
};

async function clean() {
	await pool.query("delete from audit_log where organization_id like 't2173a-%'");
	await pool.query("delete from organization where id like 't2173a-%'");
	await pool.query('delete from "user" where id like $1', ["t2173a-%"]);
}
beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values('t2173a-org','t2173a-org','t2173a-org','Europe/Berlin',true,now())",
	);
	for (const [name, role, employeeId] of [
		["owner", "owner", ids.owner],
		["holder", "member", ids.holder],
		["next", "member", ids.next],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$2,$3,now(),now())',
			[`t2173a-${name}`, `Person ${name}`, `${name}@t2173a.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,'t2173a-org',$2,'approved',now())",
			[`t2173a-${name}`, role],
		);
		await pool.query(
			"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,'t2173a-org','employee',true,now())",
			[employeeId, `t2173a-${name}`],
		);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2173a-owner";
	clock.now = "2026-11-20T10:00:00Z";
	for (const table of [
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
		await pool.query(`delete from ${table} where organization_id='t2173a-org'`);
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
	// Handed out as settled: `quantity` (#2171); `issuedQuantity` keeps the original count.
	view.accessories.map(({ name, quantity, receivedQuantity, outstandingQuantity }) => ({
		name,
		issuedQuantity: quantity,
		receivedQuantity,
		outstandingQuantity,
	}));

/** A console with two controllers and a charger, issued with all of them to the holder. */
async function issuedConsole() {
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
		employeeId: ids.holder,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		accessories: [
			{ name: "Controller", quantity: 2 },
			{ name: "Charger", quantity: 1 },
		],
	});
	const source = await assignment(issued.id);
	const [controller, charger] = source.accessories;
	return { itemId: item.id, source, controller: controller.id, charger: charger.id };
}
/** A correction snapshot's accessory entries by name (names are unique per assignment). */
const byName = (values: Record<string, unknown> | undefined) =>
	Object.fromEntries(
		Object.values((values?.accessories ?? {}) as Record<string, { name: string }>).map((entry) => [
			entry.name,
			entry,
		]),
	);
function transfer(
	source: Awaited<ReturnType<typeof assignment>>,
	receipt: Record<string, unknown> = {},
	issue: Record<string, unknown> = {},
) {
	return attempt({
		kind: "transfer_equipment",
		assignmentId: source.id,
		expectedRevision: source.revision,
		expectedIssuanceRevision: source.transfer?.expectedIssuanceRevision,
		employeeId: ids.next,
		quantity: 1,
		receipt: { actualDate: "2026-11-10", condition: "good", ...receipt },
		issue: { actualDate: "2026-11-10", condition: "good", returnRequired: true, ...issue },
	});
}

it("keeps accessories not handed back owed by the first employee and issues the rest", async () => {
	const { source, controller } = await issuedConsole();
	const moved = await ok(
		transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }),
	);

	const first = await assignment(source.id);
	expect(first).toMatchObject({ held: false, outstanding: true });
	expect(lines(first)).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 1, outstandingQuantity: 1 },
		{ name: "Charger", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 1 },
	]);
	expect(first.accessoryReceipts).toMatchObject([
		{ name: "Controller", quantity: 1, actualDate: "2026-11-10", handoverId: first.receipt?.id },
	]);

	// The new issue starts with what was handed back.
	expect(lines(await assignment(moved.id))).toEqual([
		{ name: "Controller", issuedQuantity: 1, receivedQuantity: 0, outstandingQuantity: 1 },
	]);
});

it("lets staff lower the passed-on counts but never above what was handed back", async () => {
	const { source, controller, charger } = await issuedConsole();
	const handedBack = {
		accessories: [
			{ accessoryId: controller, quantity: 2 },
			{ accessoryId: charger, quantity: 1 },
		],
	};
	expect(
		await transfer(source, handedBack, { accessories: [{ name: "Controller", quantity: 3 }] }),
	).toEqual(refused("accessory_mismatch"));
	expect(
		await transfer(
			source,
			{ accessories: [{ accessoryId: controller, quantity: 1 }] },
			{ accessories: [{ name: "Charger", quantity: 1 }] },
		),
	).toEqual(refused("accessory_mismatch"));
	// A refused transfer leaves no trace on either leg.
	expect(await assignment(source.id)).toMatchObject({ held: true, revision: source.revision });

	// The charger stays with staff: the second employee gets the controllers only.
	const moved = await ok(
		transfer(source, handedBack, { accessories: [{ name: "controller", quantity: 2 }] }),
	);
	const first = await assignment(source.id);
	expect(first.outstanding).toBe(false);
	expect(lines(await assignment(moved.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);
});

it("amends the accessory counts of both transfer legs with a reason, keeping before and after", async () => {
	const { source, controller, charger } = await issuedConsole();
	const moved = await ok(
		transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }),
	);
	const first = await assignment(source.id);
	const second = await assignment(moved.id);
	const [passedOn] = second.accessories;
	// The correction form reads the new holder's lines from the source assignment.
	expect(first.correctionTransfers).toMatchObject([
		{
			destinationAssignmentId: second.id,
			accessories: [{ id: passedOn.id, name: "Controller", issuedQuantity: 1 }],
		},
	]);
	const correct = (receipt: unknown[], issue: unknown[]) =>
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: { actualDate: "2026-11-10", condition: "good", accessories: receipt },
			issue: { actualDate: "2026-11-10", condition: "good", accessories: issue },
			reason: "Both controllers and the charger were in the bag",
		});

	// The new holder can never hold more than was handed back.
	expect(await correct([], [{ accessoryId: passedOn.id, quantity: 2 }])).toEqual(
		refused("accessory_mismatch"),
	);
	expect(await correct([{ accessoryId: controller, quantity: 3 }], [])).toEqual(
		refused("excess_quantity"),
	);
	expect(await correct([{ accessoryId: passedOn.id, quantity: 1 }], [])).toEqual(
		refused("not_found"),
	);
	expect(await assignment(first.id)).toMatchObject({ revision: first.revision });

	await ok(
		correct(
			[
				{ accessoryId: controller, quantity: 2 },
				{ accessoryId: charger, quantity: 1 },
			],
			[{ accessoryId: passedOn.id, quantity: 2 }],
		),
	);
	const amendedFirst = await assignment(first.id);
	expect(amendedFirst.outstanding).toBe(false);
	expect(lines(amendedFirst)).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 2, outstandingQuantity: 0 },
		{ name: "Charger", issuedQuantity: 1, receivedQuantity: 1, outstandingQuantity: 0 },
	]);
	expect(amendedFirst.accessoryReceipts).toHaveLength(2);
	expect(amendedFirst.accessoryReceipts).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ name: "Controller", quantity: 2, handoverId: first.receipt?.id }),
			expect.objectContaining({ name: "Charger", quantity: 1, handoverId: first.receipt?.id }),
		]),
	);
	expect(amendedFirst.corrections).toMatchObject([
		{ reason: "Both controllers and the charger were in the bag" },
	]);
	const [sourceCorrection] = amendedFirst.corrections ?? [];
	expect(byName(sourceCorrection.before)).toEqual({
		Controller: { name: "Controller", quantity: 1 },
		Charger: { name: "Charger", quantity: 0 },
	});
	expect(byName(sourceCorrection.after)).toEqual({
		Controller: { name: "Controller", quantity: 2 },
		Charger: { name: "Charger", quantity: 1 },
	});

	const amendedSecond = await assignment(second.id);
	expect(lines(amendedSecond)).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);
	const [destinationCorrection] = amendedSecond.corrections ?? [];
	expect(byName(destinationCorrection.before)).toEqual({
		Controller: { name: "Controller", quantity: 1 },
	});
	expect(byName(destinationCorrection.after)).toEqual({
		Controller: { name: "Controller", quantity: 2 },
	});

	// Lowering what was handed back below what the new holder has is refused too.
	expect(
		await attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: amendedFirst.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: amendedSecond.revision,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: controller, quantity: 0 }],
			},
			issue: { actualDate: "2026-11-10", condition: "good" },
			reason: "No controllers after all",
		}),
	).toEqual(refused("accessory_mismatch"));
});

it("keeps who recorded an accessory hand-back a transfer correction removes (#2171 review)", async () => {
	const { source, controller, charger } = await issuedConsole();
	// The charger is handed back but stays with the organization; only controllers pass on.
	const moved = await ok(
		transfer(
			source,
			{
				accessories: [
					{ accessoryId: controller, quantity: 2 },
					{ accessoryId: charger, quantity: 1 },
				],
			},
			{ accessories: [{ name: "Controller", quantity: 2 }] },
		),
	);
	const first = await assignment(source.id);
	const second = await assignment(moved.id);
	await ok(
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: charger, quantity: 0 }],
			},
			issue: { actualDate: "2026-11-10", condition: "good" },
			reason: "The charger was never handed back",
		}),
	);
	const amended = await assignment(first.id);
	expect(amended.accessoryReceipts.map((r) => r.name)).toEqual(["Controller"]);
	expect(lines(amended)[1]).toMatchObject({ name: "Charger", outstandingQuantity: 1 });
	expect(
		amended.corrections?.find((c) => c.reason === "The charger was never handed back"),
	).toMatchObject({
		before: {
			accessories: {
				[charger]: {
					name: "Charger",
					quantity: 1,
					recordedBy: "Person owner",
					recordedAt: expect.stringMatching(/^2026-11-20T10:00:00/),
				},
			},
		},
		after: { accessories: { [charger]: { name: "Charger", quantity: 0 } } },
	});
});

it("settles a hand-back corrected down, then up, as a fresh replay of the line's receipts and decisions (#2193)", async () => {
	const { source, controller } = await issuedConsole();
	// One controller is handed back and passed on; the other is lost, then found.
	const moved = await ok(
		transfer(
			source,
			{ accessories: [{ accessoryId: controller, quantity: 1 }] },
			{ accessories: [{ name: "Controller", quantity: 1 }] },
		),
	);
	let first = await assignment(source.id);
	await change({
		kind: "close_return",
		assignmentId: first.id,
		expectedRevision: first.revision,
		outcome: "lost",
		reason: "Left on the train",
		accessories: [{ accessoryId: controller, quantity: 1 }],
	});
	first = await assignment(source.id);
	const [decision] = first.accessoryExceptions;
	await change({
		kind: "receive_exception",
		assignmentId: first.id,
		expectedRevision: first.revision,
		actualDate: "2026-11-20",
		condition: "good",
		accessories: [{ exceptionId: decision.id, quantity: 1 }],
	});
	first = await assignment(source.id);
	let second = await assignment(moved.id);
	const [passedOn] = second.accessories;
	const correct = (quantity: number, reason: string) =>
		change({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: controller, quantity }],
			},
			issue: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: passedOn.id, quantity }],
			},
			reason,
		});
	const controllerLine = (view: Awaited<ReturnType<typeof assignment>>) => {
		const { receivedQuantity, lostQuantity, waivedQuantity, outstandingQuantity } =
			view.accessories[0];
		return { receivedQuantity, lostQuantity, waivedQuantity, outstandingQuantity };
	};
	// The stored counters equal `settle` replayed over the line's stored receipts and decisions.
	const expectStoredReplay = async () => {
		const scope = [session.organizationId, controller];
		const {
			rows: [line],
		} = await pool.query(
			`select l.quantity, a.return_required, l.received_quantity, l.lost_quantity,
				l.waived_quantity, l.exception_received_quantity
			from equipment_assignment_accessory l
			join equipment_assignment a on a.organization_id = l.organization_id and a.id = l.assignment_id
			where l.organization_id = $1 and l.id = $2`,
			scope,
		);
		const { rows: receipts } = await pool.query(
			"select quantity, exception_id from equipment_accessory_receipt where organization_id = $1 and accessory_id = $2",
			scope,
		);
		const { rows: decisions } = await pool.query(
			"select id, kind, quantity, received_quantity from equipment_accessory_exception where organization_id = $1 and accessory_id = $2",
			scope,
		);
		const replay = settle(
			{ quantity: line.quantity, returnRequired: line.return_required },
			receipts.map((r) => ({ quantity: r.quantity, exceptionId: r.exception_id })),
			decisions.map((d) => ({ id: d.id, kind: d.kind, quantity: d.quantity })),
		);
		if (!replay.ok) throw new Error(`stored line does not replay: ${replay.reason}`);
		expect({
			receivedQuantity: line.received_quantity,
			lostQuantity: line.lost_quantity,
			waivedQuantity: line.waived_quantity,
			exceptionReceivedQuantity: line.exception_received_quantity,
		}).toEqual(accessorySettlementColumns(replay.settlement));
		expect(Object.fromEntries(decisions.map((d) => [d.id, d.received_quantity]))).toEqual(
			Object.fromEntries(replay.recoveredByException),
		);
	};
	// Replayed: the recovery (1) and the hand-back (1) received, one lost, one recovered.
	expect(controllerLine(first)).toEqual({
		receivedQuantity: 2,
		lostQuantity: 1,
		waivedQuantity: 0,
		outstandingQuantity: 0,
	});

	await correct(0, "Nothing was handed back with the console");
	first = await assignment(source.id);
	second = await assignment(moved.id);
	// Replayed: only the recovery received; the lost controller recovered, the other owed.
	expect(controllerLine(first)).toEqual({
		receivedQuantity: 1,
		lostQuantity: 1,
		waivedQuantity: 0,
		outstandingQuantity: 1,
	});
	expect(first.accessoryExceptions).toMatchObject([{ id: decision.id, receivedQuantity: 1 }]);
	await expectStoredReplay();

	await correct(1, "One controller was in the bag after all");
	first = await assignment(source.id);
	expect(controllerLine(first)).toEqual({
		receivedQuantity: 2,
		lostQuantity: 1,
		waivedQuantity: 0,
		outstandingQuantity: 0,
	});
	expect(first.accessoryReceipts.map((r) => r.quantity).sort()).toEqual([1, 1]);
	expect(first.accessoryExceptions).toMatchObject([{ id: decision.id, receivedQuantity: 1 }]);
	await expectStoredReplay();
});

it("moves accessories handed back with the receipt to its corrected date and condition", async () => {
	const { source, controller, charger } = await issuedConsole();
	const moved = await ok(
		transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }),
	);
	const first = await assignment(source.id);
	const second = await assignment(moved.id);
	await ok(
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-08",
				condition: "worn",
				accessories: [{ accessoryId: charger, quantity: 1 }],
			},
			issue: { actualDate: "2026-11-09", condition: "good" },
			reason: "Handed over two days earlier, visibly used",
		}),
	);
	const amended = await assignment(first.id);
	expect(amended.receipt).toMatchObject({ actualDate: "2026-11-08", condition: "worn" });
	expect(amended.accessoryReceipts).toHaveLength(2);
	for (const row of amended.accessoryReceipts)
		expect(row).toMatchObject({
			handoverId: amended.receipt?.id,
			actualDate: "2026-11-08",
			condition: "worn",
		});
});

it("keeps accessories handed back with a transfer receipt on its date when correct_receipt amends it", async () => {
	const { source, controller } = await issuedConsole();
	await ok(transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }));
	const first = await assignment(source.id);
	const receipt = first.receipt;
	if (!receipt) throw new Error("receipt missing");
	await ok(
		attempt({
			kind: "correct_receipt",
			assignmentId: first.id,
			handoverId: receipt.id,
			expectedRevision: first.revision,
			quantity: 1,
			actualDate: receipt.actualDate,
			condition: "worn",
			reason: "The controller came back scuffed",
		}),
	);
	expect((await assignment(first.id)).accessoryReceipts).toMatchObject([
		{ handoverId: receipt.id, actualDate: "2026-11-10", condition: "worn" },
	]);
});

it("gives a hand-back a transfer correction adds the corrected receipt's notes, and none through correct_receipt (#2249)", async () => {
	const { source, controller, charger } = await issuedConsole();
	const moved = await ok(
		transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }),
	);
	let first = await assignment(source.id);
	const second = await assignment(moved.id);
	await ok(
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-10",
				condition: "good",
				notes: "Charger was in the side pocket",
				accessories: [{ accessoryId: charger, quantity: 1 }],
			},
			issue: { actualDate: "2026-11-10", condition: "good" },
			reason: "The charger came back too",
		}),
	);
	first = await assignment(source.id);
	expect(first.accessoryReceipts.find((r) => r.name === "Charger")).toMatchObject({
		quantity: 1,
		notes: "Charger was in the side pocket",
		actorId: "t2173a-owner",
	});

	// correct_receipt adds a hand-back without notes, whatever the receipt says.
	await ok(
		attempt({
			kind: "correct_receipt",
			assignmentId: first.id,
			handoverId: first.receipt?.id,
			expectedRevision: first.revision,
			quantity: 1,
			actualDate: "2026-11-10",
			condition: "good",
			notes: "Second controller found in the bag",
			accessories: [{ accessoryId: controller, quantity: 2 }],
			reason: "Both controllers came back",
		}),
	);
	const amended = await assignment(source.id);
	expect(amended.accessoryReceipts.find((r) => r.name === "Controller")).toMatchObject({
		quantity: 2,
		notes: null,
	});
});

it("refuses a transfer correction leg by leg: each leg's item before its accessories, the mismatch last (#2249)", async () => {
	const { source, controller } = await issuedConsole();
	const moved = await ok(
		transfer(source, { accessories: [{ accessoryId: controller, quantity: 1 }] }),
	);
	const first = await assignment(source.id);
	const second = await assignment(moved.id);
	const [passedOn] = second.accessories;
	const unknown = crypto.randomUUID();
	const correct = (
		revisions: { source?: number; destination?: number },
		receipt: unknown[],
		issue: unknown[],
	) =>
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: revisions.source ?? first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: revisions.destination ?? second.revision,
			quantity: 1,
			receipt: { actualDate: "2026-11-10", condition: "good", accessories: receipt },
			issue: { actualDate: "2026-11-10", condition: "good", accessories: issue },
			reason: "Refusal order",
		});
	const staleDestination = { destination: second.revision + 5 };
	const staleSource = { source: first.revision + 5 };

	// Issue leg: its item refusal beats its accessory refusal.
	expect(await correct(staleDestination, [], [{ accessoryId: unknown, quantity: 1 }])).toEqual(
		refused("stale_revision"),
	);
	// The receipt leg's accessory refusal beats the issue leg's item refusal.
	expect(await correct(staleDestination, [{ accessoryId: unknown, quantity: 1 }], [])).toEqual(
		refused("not_found"),
	);
	// An item refusal on either leg beats the cross-leg mismatch.
	const mismatch = [{ accessoryId: passedOn.id, quantity: 2 }];
	expect(await correct({}, [], mismatch)).toEqual(refused("accessory_mismatch"));
	expect(await correct(staleSource, [], mismatch)).toEqual(refused("stale_revision"));
	expect(await correct(staleDestination, [], mismatch)).toEqual(refused("stale_revision"));
	// Refused corrections leave no trace on either leg.
	expect(await assignment(first.id)).toMatchObject({ revision: first.revision });
	expect(await assignment(second.id)).toMatchObject({ revision: second.revision });
});

it("refuses lowering the actor's own accessories as the new holder", async () => {
	const { source, controller } = await issuedConsole();
	const moved = await ok(
		attempt({
			kind: "transfer_equipment",
			assignmentId: source.id,
			expectedRevision: source.revision,
			expectedIssuanceRevision: source.transfer?.expectedIssuanceRevision,
			employeeId: ids.owner,
			quantity: 1,
			receipt: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: controller, quantity: 2 }],
			},
			issue: { actualDate: "2026-11-10", condition: "good", returnRequired: true },
		}),
	);
	const first = await assignment(source.id);
	const mine = await assignment(moved.id);
	const correct = (quantity: number) =>
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: mine.id,
			expectedDestinationRevision: mine.revision,
			quantity: 1,
			receipt: { actualDate: "2026-11-10", condition: "good" },
			issue: {
				actualDate: "2026-11-10",
				condition: "good",
				accessories: [{ accessoryId: mine.accessories[0].id, quantity }],
			},
			reason: "I only got one controller",
		});
	expect(await correct(1)).toEqual(refused("self_exception"));
	expect(lines(await assignment(mine.id))).toEqual([
		{ name: "Controller", issuedQuantity: 2, receivedQuantity: 0, outstandingQuantity: 2 },
	]);
});

it("refuses accessory amendments on a quantity transfer correction", async () => {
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
	const source = await assignment(issued.id);
	const moved = await ok(transfer(source));
	const first = await assignment(source.id);
	const second = await assignment(moved.id);
	const correct = (receipt: Record<string, unknown>, issue: Record<string, unknown>) =>
		attempt({
			kind: "correct_transfer",
			assignmentId: first.id,
			expectedRevision: first.revision,
			destinationAssignmentId: second.id,
			expectedDestinationRevision: second.revision,
			quantity: 1,
			receipt: { actualDate: "2026-11-10", condition: "good", ...receipt },
			issue: { actualDate: "2026-11-10", condition: "good", ...issue },
			reason: "Shirts have no accessories",
		});
	expect(await correct({ accessories: [] }, {})).toEqual(refused("invalid_input"));
	expect(await correct({}, { accessories: [] })).toEqual(refused("invalid_input"));
	expect(await assignment(first.id)).toMatchObject({ revision: first.revision });
});

it("refuses accessory counts on quantity transfers", async () => {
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
	const source = await assignment(issued.id);
	expect(
		await transfer(source, { accessories: [{ accessoryId: crypto.randomUUID(), quantity: 1 }] }),
	).toEqual(refused("invalid_input"));
	expect(await transfer(source, {}, { accessories: [{ name: "Charger", quantity: 1 }] })).toEqual(
		refused("invalid_input"),
	);
});
