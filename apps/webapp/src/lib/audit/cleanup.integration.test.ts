/**
 * #2061: what the audit log cleanup keeps of an on-call frame change past the retention period,
 * against a disposable PostgreSQL database.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import {
	loadOnCallFrameChanges,
	onCallFrameChangesOn,
	recordOnCallFrameChange,
} from "@/lib/statutory/on-call/frame-changes";
import { integrationAdminPool } from "@/test/integration-database";
import { deleteOldAuditLogs } from "./cleanup";

const ORG = "t2061c-org";
const USER = "t2061c-user";
const EMPLOYEE = "20610000-0000-4000-8000-000000000001";
const admin = integrationAdminPool();

async function cleanup() {
	await admin.query("delete from audit_log where organization_id = $1", [ORG]);
	await admin.query("delete from organization where id = $1", [ORG]);
	await admin.query('delete from "user" where id = $1', [USER]);
}

const recordChange = (from: string) =>
	recordOnCallFrameChange(db, {
		organizationId: ORG,
		employeeId: EMPLOYEE,
		actorUserId: USER,
		days: { from, until: "2026-12-01" },
		before: [],
		after: [{ weekday: 1, startMinute: 480, endMinute: 840 }],
	});
const age = () =>
	admin.query("update audit_log set timestamp = '2020-01-01' where organization_id = $1", [ORG]);
const entries = async () =>
	(
		await admin.query<{ metadata: string; changes: string | null; employee_id: string | null }>(
			"select metadata, changes, employee_id from audit_log where organization_id = $1 order by metadata",
			[ORG],
		)
	).rows;
const changesOn = async (day: string) =>
	onCallFrameChangesOn(
		(await loadOnCallFrameChanges(db, { organizationId: ORG, employeeIds: [EMPLOYEE] })).get(
			EMPLOYEE,
		),
		day,
	);

describe("audit log cleanup of on-call frame changes (PostgreSQL)", () => {
	beforeEach(async () => {
		await cleanup();
		await admin.query(
			`insert into organization (id, name, slug, timezone, created_at) values ($1, 'Acme GmbH', $1, 'Europe/Berlin', now())`,
			[ORG],
		);
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at) values ($1, 'Hr', 't2061c@example.test', now(), now())`,
			[USER],
		);
		await admin.query(
			`insert into employee (id, user_id, organization_id, role, is_active, updated_at)
			 values ($1, $2, $3, 'employee', true, now())`,
			[EMPLOYEE, USER, ORG],
		);
	});
	afterAll(cleanup);

	it("keeps an old one without the frames it changed, and a recent one whole", async () => {
		await recordChange("2026-01-01");
		await age();
		await recordChange("2026-02-01");
		const before = await changesOn("2026-03-01");
		expect(before).toHaveLength(2);

		expect(await deleteOldAuditLogs()).toBe(0);

		expect(await entries()).toEqual([
			{
				metadata: JSON.stringify({ from: "2026-01-01", until: "2026-12-01" }),
				changes: null,
				employee_id: EMPLOYEE,
			},
			{
				metadata: JSON.stringify({ from: "2026-02-01", until: "2026-12-01" }),
				changes: expect.stringContaining('"startMinute":480'),
				employee_id: EMPLOYEE,
			},
		]);
		// The agreement fingerprint reads the same changes as before.
		expect(await changesOn("2026-03-01")).toEqual(before);
	});

	it("deletes an old one of an employee who was deleted", async () => {
		await recordChange("2026-01-01");
		await age();
		// How deleting an employee leaves audit entries (`delete-non-admin.ts`).
		await admin.query("update audit_log set employee_id = null where organization_id = $1", [ORG]);
		await admin.query("delete from employee where id = $1", [EMPLOYEE]);

		expect(await deleteOldAuditLogs()).toBe(1);
		expect(await entries()).toEqual([]);
	});
});
