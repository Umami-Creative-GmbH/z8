import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t1572-owner",
	organizationId: "t1572-org",
}));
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

const actions = await import("./actions");
const pool = integrationAdminPool();
const setEnabled = (enabled: boolean) =>
	pool.query(
		"update organization set equipment_enabled=$1 where id='t1572-org'",
		[enabled],
	);
async function clean() {
	await pool.query("delete from organization where id like 't1572-%'");
	await pool.query('delete from "user" where id like $1', ["t1572-%"]);
}
beforeAll(async () => {
	await clean();
	await pool.query(
		"insert into organization(id,name,slug,equipment_enabled,created_at) values('t1572-org','t1572-org','t1572-org',true,now())",
	);
	await pool.query(
		`insert into "user"(id,name,email,created_at,updated_at) values('t1572-owner','t1572-owner','owner@t1572.example.test',now(),now())`,
	);
	await pool.query(
		"insert into member(id,user_id,organization_id,role,status,created_at) values('t1572-owner','t1572-owner','t1572-org','owner','approved',now())",
	);
});
afterAll(clean);
beforeEach(() => setEnabled(true));

it("refuses every equipment read and command while switched off, and keeps the records (#1572)", async () => {
	expect(
		await actions.changeEquipmentSetup({
			kind: "configure_policy",
			requestId: crypto.randomUUID(),
			expectedRevision: 0,
			retentionMonths: 24,
		}),
	).toMatchObject({ success: true, data: { ok: true } });

	await setEnabled(false);
	const refused = { success: false, code: "AuthorizationError" };
	expect(await actions.getEquipmentSetup()).toMatchObject(refused);
	expect(await actions.getEquipmentOverview({})).toMatchObject(refused);
	expect(await actions.getMyEquipment()).toMatchObject(refused);
	expect(await actions.getEquipmentOfficerGrants()).toMatchObject(refused);
	expect(
		await actions.changeEquipmentSetup({
			kind: "configure_policy",
			requestId: crypto.randomUUID(),
			expectedRevision: 1,
			retentionMonths: 36,
		}),
	).toMatchObject(refused);
	expect(
		(
			await pool.query(
				"select retention_months from equipment_policy where organization_id='t1572-org'",
			)
		).rows,
	).toEqual([{ retention_months: 24 }]);

	await setEnabled(true);
	expect(await actions.getEquipmentSetup()).toMatchObject({
		success: true,
		data: { policy: { retentionMonths: 24 } },
	});
});

it("counts an assignment whose only outstanding return is an accessory for the switch-off warning (#2172)", async () => {
	const holderId = "21720000-0000-4000-8000-000000000001";
	await pool.query(
		`insert into "user"(id,name,email,created_at,updated_at) values('t1572-holder','t1572-holder','holder@t1572.example.test',now(),now())`,
	);
	await pool.query(
		"insert into member(id,user_id,organization_id,role,status,created_at) values('t1572-holder','t1572-holder','t1572-org','member','approved',now())",
	);
	await pool.query(
		"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,'t1572-holder','t1572-org','employee',true,now())",
		[holderId],
	);
	const ok = async (result: Promise<unknown>) => {
		const outcome = (await result) as { success: boolean; data?: { ok: boolean; id: string } };
		if (!outcome.success || !outcome.data?.ok) throw new Error(JSON.stringify(outcome));
		return outcome.data;
	};
	const setup = (input: Record<string, unknown>) =>
		ok(actions.changeEquipmentSetup({ requestId: crypto.randomUUID(), ...input }));
	const change = (input: Record<string, unknown>) =>
		ok(actions.changeEquipment({ requestId: crypto.randomUUID(), ...input }));
	const { countOutstandingEquipmentReturns } = await import("./lifecycle");
	const { db } = await import("@/db");
	const before = await countOutstandingEquipmentReturns(db, "t1572-org");

	const type = await setup({
		kind: "create_type",
		name: "Tablet",
		trackingMode: "individual",
		defaultReturnRequired: true,
	});
	await setup({
		kind: "set_type_accessories",
		id: type.id,
		expectedRevision: 1,
		accessories: [{ name: "Pen", quantity: 1 }],
	});
	const item = await setup({ kind: "register_item", typeId: type.id, identifier: "TAB-01" });
	const issued = await change({
		kind: "issue_individual",
		itemId: item.id,
		expectedRevision: 1,
		employeeId: holderId,
		actualDate: "2026-11-02",
		condition: "good",
		returnRequired: true,
		accessories: [{ name: "Pen", quantity: 1 }],
	});
	expect(await countOutstandingEquipmentReturns(db, "t1572-org")).toBe(before + 1);
	const view = await actions.getEquipmentAssignment(issued.id);
	if (!view.success) throw new Error(JSON.stringify(view));
	await change({
		kind: "receive_individual",
		assignmentId: issued.id,
		expectedRevision: view.data.assignments[0].revision,
		actualDate: "2026-11-02",
		condition: "good",
	});
	// The tablet is back, the pen is still owed.
	expect(await countOutstandingEquipmentReturns(db, "t1572-org")).toBe(before + 1);
});
