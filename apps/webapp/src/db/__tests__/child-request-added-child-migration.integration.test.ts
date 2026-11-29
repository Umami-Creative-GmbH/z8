/**
 * Spec #2107 ("a child request keeps the child's id"): migration 0364 lets an approved
 * addition name the child its approval created, and backfills that id for additions
 * approved between 0363 and 0364 from their approval's audit row. Runs the migration
 * file against minimal tables in a scratch schema shaped as 0363 left them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const SCHEMA = "t2107_child_request_migration";
const admin = integrationAdminPool();
const migration = readFileSync(
	join(process.cwd(), "drizzle/0364_child_request_added_child.sql"),
	"utf8",
);

const ORG = "t2107-org";
const OTHER_ORG = "t2107-other-org";
const id = (n: number) => `21070000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ANNA = id(1);
const BEN = id(2);
const APPROVED = "personal_details.request_approved";

type Request = {
	n: number;
	organizationId?: string;
	employeeId?: string;
	action?: "add" | "correct" | "remove";
	status?: string;
	childId?: string | null;
};
type Audit = {
	organizationId?: string;
	employeeId?: string;
	action?: string;
	metadata: string | null;
};

async function withScratchTables<T>(
	seed: { requests: Request[]; audits: Audit[] },
	run: (client: PoolClient) => Promise<T>,
): Promise<T> {
	const client = await admin.connect();
	try {
		await client.query(`drop schema if exists ${SCHEMA} cascade`);
		await client.query(`create schema ${SCHEMA}`);
		await client.query(`set search_path to ${SCHEMA}, public`);
		// The shape check as migration 0363 created it: an addition names no child.
		await client.query(`
			create table personal_details_change_request (
				id uuid primary key, organization_id text not null, employee_id uuid not null,
				part text not null, status text not null, valid_from date, proposed jsonb,
				reason text, child_action text, child_id uuid,
				constraint "personalDetailsChangeRequest_shape_check" check (
					("part" <> 'child' and "child_action" is null and "child_id" is null
						and "valid_from" is not null and "proposed" is not null)
					or ("part" = 'child' and "valid_from" is null and (
						("child_action" is not distinct from 'add' and "child_id" is null and "proposed" is not null)
						or ("child_action" is not distinct from 'correct' and "child_id" is not null and "proposed" is not null)
						or ("child_action" is not distinct from 'remove' and "child_id" is not null and "proposed" is null and "reason" is not null)))));
			create table audit_log (
				id uuid primary key default gen_random_uuid(), organization_id text not null,
				entity_type text not null, entity_id text not null, action text not null,
				performed_by text not null, employee_id uuid, metadata text,
				timestamp timestamp default now() not null);
		`);
		for (const request of seed.requests) {
			const action = request.action ?? "add";
			await client.query(
				`insert into personal_details_change_request
					(id, organization_id, employee_id, part, status, proposed, reason, child_action, child_id)
					values ($1, $2, $3, 'child', $4, $5, $6, $7, $8)`,
				[
					id(request.n),
					request.organizationId ?? ORG,
					request.employeeId ?? ANNA,
					request.status ?? "approved",
					action === "remove" ? null : JSON.stringify({ firstName: "Mia" }),
					action === "remove" ? "Moved out" : null,
					action,
					request.childId ?? null,
				],
			);
		}
		for (const audit of seed.audits) {
			const employeeId = audit.employeeId ?? ANNA;
			await client.query(
				`insert into audit_log (organization_id, entity_type, entity_id, action, performed_by, employee_id, metadata)
					values ($1, 'employee', $2::text, $3, 'manager-user', $2::uuid, $4)`,
				[audit.organizationId ?? ORG, employeeId, audit.action ?? APPROVED, audit.metadata],
			);
		}
		return await run(client);
	} finally {
		await client.query("reset search_path");
		client.release();
	}
}

async function migrate(client: PoolClient) {
	for (const statement of migration.split("--> statement-breakpoint")) {
		await client.query(statement);
	}
}

async function childIds(client: PoolClient) {
	const { rows } = await client.query<{ id: string; child_id: string | null }>(
		"select id, child_id from personal_details_change_request order by id",
	);
	return Object.fromEntries(rows.map((row) => [row.id, row.child_id]));
}

/** The metadata the approval wrote on dev between 0363 and 0364. */
const approvalAudit = (requestN: number, childId: string | null) =>
	JSON.stringify({
		part: "child",
		childAction: "add",
		requestId: id(requestN),
		selfApproved: false,
		...(childId === null ? {} : { childId }),
	});

describe("0364 child request added child", () => {
	afterAll(async () => {
		await admin.query(`drop schema if exists ${SCHEMA} cascade`);
	});

	it("names the child of an addition approved before 0364 from its approval's audit row", async () => {
		const child = id(101);
		await withScratchTables(
			{ requests: [{ n: 10 }], audits: [{ metadata: approvalAudit(10, child) }] },
			async (client) => {
				await migrate(client);
				expect(await childIds(client)).toEqual({ [id(10)]: child });
			},
		);
	});

	it("skips an approval row whose metadata is not a JSON object and still names the others", async () => {
		const child = id(161);
		await withScratchTables(
			{
				requests: [{ n: 16 }],
				audits: [
					{ metadata: "not json" },
					{ metadata: "[1, 2]" },
					// Valid JSON that jsonb can't hold: the number overflows numeric.
					{ metadata: '{"extra":1e200000}' },
					{ metadata: approvalAudit(16, child) },
				],
			},
			async (client) => {
				await migrate(client);
				expect(await childIds(client)).toEqual({ [id(16)]: child });
			},
		);
	});

	it("leaves the id unknown without exactly one matching approval in the request's organization and employee", async () => {
		await withScratchTables(
			{
				requests: [
					// No audit row.
					{ n: 10 },
					// Two approval rows for one request: ambiguous.
					{ n: 11 },
					// Its only approval row is another organization's.
					{ n: 12 },
					// Its only approval row is about another employee.
					{ n: 13 },
					// The audit row names no child.
					{ n: 14 },
					// A rejected addition names no child.
					{ n: 15, status: "rejected" },
					// The audit row's child is no uuid.
					{ n: 17 },
				],
				audits: [
					{ metadata: approvalAudit(11, id(111)) },
					{ metadata: approvalAudit(11, id(112)) },
					{ organizationId: OTHER_ORG, metadata: approvalAudit(12, id(121)) },
					{ employeeId: BEN, metadata: approvalAudit(13, id(131)) },
					{ metadata: approvalAudit(14, null) },
					{ action: "personal_details.request_rejected", metadata: approvalAudit(15, id(151)) },
					{ metadata: approvalAudit(17, "not-a-uuid") },
					// Other audit rows' metadata is not necessarily JSON.
					{ action: "something.else", metadata: "not json" },
					{ action: "something.else", metadata: null },
				],
			},
			async (client) => {
				await migrate(client);
				expect(await childIds(client)).toEqual({
					[id(10)]: null,
					[id(11)]: null,
					[id(12)]: null,
					[id(13)]: null,
					[id(14)]: null,
					[id(15)]: null,
					[id(17)]: null,
				});
			},
		);
	});

	it("keeps the child of corrections, removals and additions approved after 0364, and is idempotent", async () => {
		const corrected = id(201);
		const removed = id(202);
		const added = id(203);
		await withScratchTables(
			{
				requests: [
					{ n: 20, action: "correct", childId: corrected },
					{ n: 21, action: "remove", childId: removed },
					{ n: 22 },
				],
				audits: [{ metadata: approvalAudit(20, id(299)) }, { metadata: approvalAudit(22, added) }],
			},
			async (client) => {
				await migrate(client);
				const backfilled = await childIds(client);
				expect(backfilled).toEqual({
					[id(20)]: corrected,
					[id(21)]: removed,
					[id(22)]: added,
				});

				await migrate(client);
				expect(await childIds(client)).toEqual(backfilled);
			},
		);
	});

	it("runs on empty tables", async () => {
		await withScratchTables({ requests: [], audits: [] }, async (client) => {
			await migrate(client);
			await migrate(client);
			expect(await childIds(client)).toEqual({});
		});
	});
});
