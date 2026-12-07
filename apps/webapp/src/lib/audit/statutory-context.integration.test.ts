/**
 * #2208: an audit row on statutory context never names the employee (#2122). `AuditTrail.record`
 * refuses one that would, and the change it belongs to rolls back, against a disposable PostgreSQL
 * database.
 */

import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { organization } from "@/db/auth-schema";
import { AuditAction } from "@/lib/audit-logger";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";

const { db } = await import("@/db");
const { AuditTrail } = await import("@/lib/audit-trail");

const RECORD_ID = "22080000-0000-4000-8000-000000000001";

describe("statutory context audit rows (#2208)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2208-audit");

	beforeEach(fx.cleanup);
	afterAll(fx.cleanup);

	/** Renames the organization and records a statutory context entry in one transaction. */
	async function change(withEmployeeId: boolean) {
		const org = await fx.organization("a");
		const employee = await fx.employee(org, "employee");
		const { organizationId } = employee;
		const written = db.transaction(async (tx) => {
			await tx
				.update(organization)
				.set({ name: "Changed" })
				.where(eq(organization.id, organizationId));
			await new AuditTrail().record(tx, {
				organizationId,
				action: AuditAction.STATUTORY_PROTECTION_RECORD_CREATED,
				actorUserId: employee.userId,
				targetType: "statutory_context",
				targetId: RECORD_ID,
				employeeId: withEmployeeId ? employee.employeeId : null,
			});
		});
		const stored = async () => ({
			names: (await admin.query("select name from organization where id = $1", [organizationId]))
				.rows,
			entries: (
				await admin.query(
					"select entity_id, employee_id from audit_log where organization_id = $1 and entity_type = 'statutory_context'",
					[organizationId],
				)
			).rows,
		});
		return { written, stored, employeeId: employee.employeeId };
	}

	it("rolls back a change whose entry names the employee, without repeating their id", async () => {
		const { written, stored, employeeId } = await change(true);
		const error = await written.then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect(String(error)).toContain("statutory_context");
		expect(String(error)).not.toContain(employeeId);
		const { names, entries } = await stored();
		expect(names).not.toEqual([{ name: "Changed" }]);
		expect(entries).toEqual([]);
	});

	it("commits a change whose entry names only the record", async () => {
		const { written, stored } = await change(false);
		await written;
		expect(await stored()).toEqual({
			names: [{ name: "Changed" }],
			entries: [{ entity_id: RECORD_ID, employee_id: null }],
		});
	});
});
