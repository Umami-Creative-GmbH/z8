/**
 * The employee picker that leads a holder of the severe disability permission to the severe
 * disability card (#2160, spec #2062). It names the organization's employees and nothing else:
 * no allowance, balance or record data, and nothing that tells who has a record.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { listSevereDisabilityPickerEmployees } from "./picker";
import { recordSevereDisabilityPeriod } from "./severe-disability";

const { db } = await import("@/db");

describe("severe disability employee picker", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let hr: SeededEmployee;
	let withRecord: SeededEmployee;
	let withoutRecord: SeededEmployee;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		hr = await fixture.seedEmployee({ organizationId });
		withRecord = await fixture.seedEmployee({ organizationId });
		withoutRecord = await fixture.seedEmployee({ organizationId });
		await rename(admin, "Ada Admin");
		await rename(hr, "Hanna HR");
		await rename(withRecord, "Rita Record");
		await rename(withoutRecord, "Nora None");
		await grantPermission(hr);
	});

	async function rename(target: SeededEmployee, name: string) {
		await fixture.pool.query(`update "user" set name = $2 where id = $1`, [target.userId, name]);
	}

	async function grantPermission(holder: SeededEmployee) {
		const roleId = randomUUID();
		await fixture.pool.query(
			`insert into custom_role (id, organization_id, name, created_by, updated_at)
			 values ($1, $2, $3, $4, now())`,
			[roleId, organizationId, `HR ${roleId}`, admin.userId],
		);
		await fixture.pool.query(
			`insert into custom_role_permission (custom_role_id, action, subject)
			 values ($1, 'manage', 'SevereDisabilityStatus')`,
			[roleId],
		);
		await fixture.pool.query(
			`insert into employee_custom_role (employee_id, custom_role_id, assigned_by)
			 values ($1, $2, $3)`,
			[holder.employeeId, roleId, admin.userId],
		);
	}

	function pick(actor: SeededEmployee) {
		return listSevereDisabilityPickerEmployees(
			{ organizationId, actorUserId: actor.userId },
			{ database: db },
		);
	}

	it("lists nothing to someone without the permission", async () => {
		const manager = await fixture.seedEmployee({ organizationId });
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		await expect(pick(manager)).resolves.toBeNull();
		await expect(pick(withoutRecord)).resolves.toBeNull();
	});

	it("lists nothing once the holder's custom role is deactivated", async () => {
		await fixture.pool.query(
			`update custom_role set is_active = false
			 where id in (select custom_role_id from employee_custom_role where employee_id = $1)`,
			[hr.employeeId],
		);
		await expect(pick(hr)).resolves.toBeNull();
	});

	it("names the organization's employees, sorted by name, to a holder", async () => {
		const otherOrganizationId = await fixture.createOrganization();
		await fixture.seedEmployee({ organizationId: otherOrganizationId });

		const entries = await pick(hr);

		expect(entries?.map((entry) => entry.name)).toEqual([
			"Ada Admin",
			"Hanna HR",
			"Nora None",
			"Rita Record",
		]);
		expect(entries?.find((entry) => entry.name === "Rita Record")).toEqual({
			employeeId: withRecord.employeeId,
			name: "Rita Record",
			employeeNumber: null,
			shortId: null,
		});
	});

	it("never falls back to the email address for an employee without a name", async () => {
		await fixture.pool.query(
			`update "user" set name = '', first_name = null, last_name = null where id = $1`,
			[withoutRecord.userId],
		);
		const { rows } = await fixture.pool.query<{ email: string }>(
			`select email from "user" where id = $1`,
			[withoutRecord.userId],
		);
		const entries = await pick(hr);

		expect(JSON.stringify(entries)).not.toContain(rows[0].email);
		expect(entries?.find((entry) => entry.employeeId === withoutRecord.employeeId)).toEqual({
			employeeId: withoutRecord.employeeId,
			name: "",
			employeeNumber: null,
			shortId: withoutRecord.employeeId.slice(0, 8),
		});
	});

	it("shows the whole ID of namesakes whose IDs start alike", async () => {
		const prefix = "abcdef01";
		const ids = [`${prefix}${randomUUID().slice(8)}`, `${prefix}${randomUUID().slice(8)}`];
		// Seeded by hand for their IDs, so removed by hand: the fixture deletes only its own users.
		const userIds = ids.map(() => randomUUID());
		onTestFinished(async () => {
			await fixture.pool.query(`delete from "user" where id = any($1)`, [userIds]);
		});
		for (const [index, id] of ids.entries()) {
			const userId = userIds[index];
			await fixture.pool.query(
				`insert into "user" (id, name, email, created_at, updated_at)
				 values ($1, 'Sam Same', $2, now(), now())`,
				[userId, `${userId}@picker.test`],
			);
			await fixture.pool.query(
				`insert into employee (id, user_id, organization_id, updated_at) values ($1, $2, $3, now())`,
				[id, userId, organizationId],
			);
		}

		const namesakes = (await pick(hr))?.filter((entry) => entry.name === "Sam Same");

		expect(namesakes?.map((entry) => entry.shortId).sort()).toEqual([...ids].sort());
	});

	it("tells namesakes apart by personnel number, else by the start of their ID", async () => {
		await rename(withoutRecord, "Rita Record");
		// A blank personnel number is no number.
		await fixture.pool.query(`update employee set employee_number = '   ' where id = $1`, [
			withoutRecord.employeeId,
		]);
		const third = await fixture.seedEmployee({ organizationId });
		await rename(third, "rita record");
		await fixture.pool.query(`update employee set employee_number = 'P-3' where id = $1`, [
			third.employeeId,
		]);

		const namesakes = (await pick(hr))?.filter(
			(entry) => entry.name.toLowerCase() === "rita record",
		);

		expect(namesakes).toHaveLength(3);
		expect(new Set(namesakes?.map((entry) => entry.employeeNumber ?? entry.shortId)).size).toBe(3);
		expect(namesakes?.find((entry) => entry.employeeId === third.employeeId)).toMatchObject({
			employeeNumber: "P-3",
			shortId: null,
		});
		// Eight characters unless the two random IDs happen to start alike; either way their own.
		for (const seeded of [withRecord, withoutRecord]) {
			const entry = namesakes?.find((candidate) => candidate.employeeId === seeded.employeeId);
			expect(entry?.employeeNumber).toBeNull();
			expect(entry?.shortId && seeded.employeeId.startsWith(entry.shortId)).toBe(true);
		}
	});

	it("offers only the current roster, like every picker", async () => {
		await fixture.pool.query(`update employee set is_active = false where id = $1`, [
			withoutRecord.employeeId,
		]);
		const entries = await pick(hr);
		expect(entries?.map((entry) => entry.name)).toEqual(["Ada Admin", "Hanna HR", "Rita Record"]);
	});

	it("serializes only names and identifiers, the same whether or not an employee has a record", async () => {
		await fixture.pool.query(`update employee set employee_number = 'P-7' where id = $1`, [
			withRecord.employeeId,
		]);
		const before = JSON.stringify(await pick(hr));

		await recordSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: hr.userId,
				employeeId: withRecord.employeeId,
				validFrom: "2026-01-01",
				validUntil: null,
			},
			{ database: db },
		);
		const after = JSON.stringify(await pick(hr));

		expect(after).toBe(before);
		for (const entry of JSON.parse(after) as Record<string, unknown>[]) {
			expect(Object.keys(entry).sort()).toEqual([
				"employeeId",
				"employeeNumber",
				"name",
				"shortId",
			]);
		}
		expect(after).not.toMatch(/allowance|balance|days|disabilit|valid/i);
	});

	it("lists for an org admin too, who holds the permission by role", async () => {
		await expect(pick(admin)).resolves.toHaveLength(4);
	});
});
