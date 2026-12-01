import { sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import {
	accessorySettlement,
	outstandingQuantity,
	outstandingSql,
	owesReturn,
	owesReturnSql,
	type ReturnSettlement,
	settle,
	settlementColumns,
} from "./settlement";
import { REFUSED_CASES, SETTLED_CASES } from "./settlement.test-fixture";

const { db } = await import("@/db");
const pool = integrationAdminPool();
const ORG = "t1591-org";
const TYPE = "15910000-0000-4000-8000-000000000001";
const id = (n: number) => `15910000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`;

async function cleanup() {
	await pool.query("delete from organization where id = $1", [ORG]);
}
beforeEach(async () => {
	await cleanup();
	await pool.query(
		"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
		[ORG],
	);
	await pool.query(
		"insert into equipment_type(id,organization_id,name,tracking_mode,default_return_required) values($1,$2,'Shirts','quantity',true)",
		[TYPE, ORG],
	);
});
afterAll(cleanup);

function insert(n: number, s: ReturnSettlement) {
	const c = settlementColumns(s);
	return pool.query(
		"insert into equipment_assignment(id,organization_id,type_id,quantity,return_required,received_quantity,lost_quantity,waived_quantity,exception_received_quantity,received) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
		[
			id(n),
			ORG,
			TYPE,
			s.quantity,
			s.returnRequired,
			c.receivedQuantity,
			c.lostQuantity,
			c.waivedQuantity,
			c.exceptionReceivedQuantity,
			c.received,
		],
	);
}

it("computes the same outstanding return in SQL as settle() does", async () => {
	const expected = new Map<string, number>();
	for (const [n, { terms, receipts, exceptions }] of SETTLED_CASES.entries()) {
		const result = settle(terms, receipts, exceptions);
		if (!result.ok) throw new Error(result.reason);
		await insert(n, result.settlement);
		expected.set(id(n), outstandingQuantity(result.settlement));
	}
	const rows = await db.execute<{ id: string; outstanding: number }>(sql`
		SELECT a.id, ${outstandingSql("a")}::integer AS outstanding
		FROM equipment_assignment a WHERE a.organization_id = ${ORG}
	`);
	expect(new Map(rows.rows.map((r) => [r.id, r.outstanding]))).toEqual(expected);
});

it("decides an owed return in SQL as owesReturn() does, accessory lines included (#2172)", async () => {
	type Line = {
		quantity: number;
		received: number;
		lost: number;
		waived: number;
		recovered: number;
	};
	const line = (quantity: number, counts: Partial<Omit<Line, "quantity">> = {}): Line => ({
		quantity,
		received: 0,
		lost: 0,
		waived: 0,
		recovered: 0,
		...counts,
	});
	const cases: { returnRequired: boolean; itemReceived: boolean; lines: Line[] }[] = [
		{ returnRequired: true, itemReceived: false, lines: [] },
		{ returnRequired: true, itemReceived: true, lines: [] },
		{ returnRequired: true, itemReceived: true, lines: [line(2)] },
		{ returnRequired: true, itemReceived: true, lines: [line(2, { received: 1 })] },
		{ returnRequired: true, itemReceived: true, lines: [line(2, { received: 2 })] },
		{ returnRequired: true, itemReceived: true, lines: [line(2, { received: 1, lost: 1 })] },
		{ returnRequired: true, itemReceived: true, lines: [line(2, { waived: 2 })] },
		{ returnRequired: true, itemReceived: true, lines: [line(2, { lost: 1, waived: 1 })] },
		// A recovery of a lost accessory counts once: still settled, never owed twice.
		{
			returnRequired: true,
			itemReceived: true,
			lines: [line(1, { lost: 1, received: 1, recovered: 1 })],
		},
		{
			returnRequired: true,
			itemReceived: true,
			lines: [line(2, { lost: 1, received: 1, recovered: 1 })],
		},
		{ returnRequired: true, itemReceived: true, lines: [line(1, { received: 1 }), line(1)] },
		{
			returnRequired: true,
			itemReceived: true,
			lines: [line(1, { received: 1 }), line(3, { waived: 3 })],
		},
		{ returnRequired: true, itemReceived: false, lines: [line(1, { received: 1 })] },
		// Issued to keep owes nothing, item or accessories.
		{ returnRequired: false, itemReceived: false, lines: [line(2)] },
		{ returnRequired: false, itemReceived: true, lines: [line(2, { received: 1 })] },
	];
	const expected = new Map<string, boolean>();
	for (const [n, c] of cases.entries()) {
		const item: ReturnSettlement = {
			quantity: 1,
			returnRequired: c.returnRequired,
			received: c.itemReceived ? 1 : 0,
			lost: 0,
			waived: 0,
			recovered: 0,
		};
		await insert(n, item);
		for (const [position, l] of c.lines.entries())
			await pool.query(
				"insert into equipment_assignment_accessory(organization_id,assignment_id,position,name,issued_quantity,quantity,received_quantity,lost_quantity,waived_quantity,exception_received_quantity) values($1,$2,$3,$4,$5,$5,$6,$7,$8,$9)",
				[
					ORG,
					id(n),
					position,
					`Part ${position}`,
					l.quantity,
					l.received,
					l.lost,
					l.waived,
					l.recovered,
				],
			);
		expected.set(
			id(n),
			owesReturn(
				item,
				c.lines.map((l) =>
					accessorySettlement(
						{
							quantity: l.quantity,
							receivedQuantity: l.received,
							lostQuantity: l.lost,
							waivedQuantity: l.waived,
							exceptionReceivedQuantity: l.recovered,
						},
						item,
					),
				),
			),
		);
	}
	// Independent of the code: only these cases still owe something.
	expect([...expected.values()]).toEqual([
		true,
		false,
		true,
		true,
		false,
		false,
		false,
		false,
		false,
		true,
		true,
		false,
		true,
		false,
		false,
	]);
	const rows = await db.execute<{ id: string; owes: boolean }>(sql`
		SELECT a.id, ${owesReturnSql("a")} AS owes
		FROM equipment_assignment a WHERE a.organization_id = ${ORG}
	`);
	expect(new Map(rows.rows.map((r) => [r.id, r.owes]))).toEqual(expected);
});

it.each(REFUSED_CASES)(
	"rejects invalid stored assignment totals: $name",
	async ({ terms, counts }) => {
		await expect(insert(0, { ...terms, ...counts })).rejects.toThrow(
			/equipment_assignment_(settlement|received_quantity)_check/,
		);
	},
);

it("lets the database refuse a received flag that disagrees with the receipts", async () => {
	await expect(
		pool.query(
			"insert into equipment_assignment(id,organization_id,type_id,quantity,return_required,received_quantity,received) values($1,$2,$3,2,true,2,false)",
			[id(0), ORG, TYPE],
		),
	).rejects.toThrow(/equipment_assignment_received_check/);
});
