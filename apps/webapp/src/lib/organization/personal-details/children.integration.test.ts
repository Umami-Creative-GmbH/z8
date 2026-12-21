/**
 * Employees' children on PostgreSQL (#2109, spec #2107, ADR 0015): each child is
 * its own record with only its current values. Deciders add, correct and remove
 * children directly; the employee is told of every change without the child's
 * name or date of birth, and the audit log never holds them.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/organization/personal-details
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import type { ChildChanges, ChildInput } from "./child";
import { addChild, correctChild, readPersonalDetails, removeChild } from "./personal-details";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

const LENA: ChildInput = {
	firstName: "Lena",
	lastName: "Mustermann",
	dateOfBirth: "2019-04-03",
	gender: "female",
};
const BEN: ChildInput = { firstName: "Ben", dateOfBirth: "2023-08-15" };

/** What must never appear in a notification, an email or the audit log. */
const CHILD_VALUES = [
	"Lena",
	"Mustermann",
	"2019-04-03",
	"Ben",
	"2023-08-15",
	"Lenna",
	"2019-04-30",
];

describe("employees' children", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;
	// 28 November 2026, 00:30 in Berlin, still the 27th in UTC.
	const clock = { nowInstant: () => parseInstant("2026-11-27T23:30:00Z") };

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		vi.mocked(sendEmail).mockClear();
		organizationId = await fixture.createOrganization();
		await fixture.pool.query("update organization set timezone = 'Europe/Berlin' where id = $1", [
			organizationId,
		]);
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	function add(target: SeededEmployee, value: ChildInput, actor: SeededEmployee = admin) {
		return addChild(
			{ organizationId, actorUserId: actor.userId, employeeId: target.employeeId, value },
			{ clock },
		);
	}

	function correct(
		target: SeededEmployee,
		childId: string,
		changes: ChildChanges,
		actor: SeededEmployee = admin,
	) {
		return correctChild(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				childId,
				changes,
			},
			{ clock },
		);
	}

	function remove(
		target: SeededEmployee,
		childId: string,
		reason: string | null = "recorded_by_mistake",
		actor: SeededEmployee = admin,
	) {
		return removeChild(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				childId,
				reason: reason as "recorded_by_mistake",
			},
			{ clock },
		);
	}

	/** Closes the person's open stint and opens one of `kind` from `day`, as a conversion does. */
	async function convert(person: SeededEmployee, kind: "employee" | "contractor", day: string) {
		const at = `${day}T00:00:00Z`;
		await fixture.pool.query(
			`update employee_employment_period set status = 'closed', ended_at = $2
			 where employee_id = $1 and status = 'open'`,
			[person.employeeId, at],
		);
		await fixture.pool.query(
			`insert into employee_employment_period
			 (organization_id, employee_id, status, started_at, start_provenance, engagement_kind)
			 values ($1, $2, 'open', $3, 'recorded', $4)`,
			[organizationId, person.employeeId, at, kind],
		);
		await fixture.pool.query("update employee set engagement_kind = $2 where id = $1", [
			person.employeeId,
			kind,
		]);
	}

	async function childrenSeenBy(viewer: SeededEmployee, target: SeededEmployee = worker) {
		const details = await readPersonalDetails(
			{ organizationId, actorUserId: viewer.userId, employeeId: target.employeeId },
			{ clock },
		);
		return details ? details.children : undefined;
	}

	it("lets an org admin add children, which the employee and the admin see in full, youngest last", async () => {
		const { childId: ben } = await add(worker, BEN);
		const { childId: lena } = await add(worker, LENA);

		const expected = [
			{
				id: lena,
				firstName: "Lena",
				lastName: "Mustermann",
				dateOfBirth: "2019-04-03",
				gender: "female",
			},
			{ id: ben, firstName: "Ben", lastName: null, dateOfBirth: "2023-08-15", gender: null },
		];
		expect(await childrenSeenBy(worker)).toEqual(expected);
		expect(await childrenSeenBy(admin)).toEqual(expected);
	});

	it("corrects one child only, leaving its siblings as they are", async () => {
		const { childId: lena } = await add(worker, LENA);
		const { childId: ben } = await add(worker, BEN);

		await correct(worker, lena, { ...LENA, firstName: "Lenna", gender: null });

		expect(await childrenSeenBy(admin)).toEqual([
			{
				id: lena,
				firstName: "Lenna",
				lastName: "Mustermann",
				dateOfBirth: "2019-04-03",
				gender: null,
			},
			expect.objectContaining({ id: ben, firstName: "Ben", dateOfBirth: "2023-08-15" }),
		]);
		await expect(
			correct(worker, lena, { ...LENA, firstName: "Lenna", gender: "" }),
		).rejects.toMatchObject({ code: "child_unchanged" });
	});

	it("corrects only the fields named, keeping another decider's correction made since the form was opened", async () => {
		const { childId: lena } = await add(worker, LENA);
		await correct(worker, lena, { dateOfBirth: "2019-04-30" });

		await correct(worker, lena, { firstName: "Lenna" });

		expect(await childrenSeenBy(admin)).toEqual([
			{ id: lena, ...LENA, firstName: "Lenna", dateOfBirth: "2019-04-30" },
		]);
		await expect(correct(worker, lena, { firstName: "" })).rejects.toMatchObject({
			code: "invalid_input",
			details: { fields: { firstName: "first_name_required" } },
		});
	});

	it("removes one child only, and only with a reason", async () => {
		const { childId: lena } = await add(worker, LENA);
		const { childId: ben } = await add(worker, BEN);

		await expect(remove(worker, lena, null)).rejects.toMatchObject({
			code: "invalid_input",
			details: { fields: { reason: "reason_required" } },
		});
		await remove(worker, lena, "duplicate");

		expect((await childrenSeenBy(worker))?.map((child) => child.id)).toEqual([ben]);
		await expect(remove(worker, lena)).rejects.toMatchObject({ code: "child_not_found" });
		await expect(correct(worker, lena, LENA)).rejects.toMatchObject({ code: "child_not_found" });
	});

	it("takes a date of birth up to today in the organization's timezone, and refuses an invalid child", async () => {
		// Already the 28th in Berlin, still the 27th in UTC.
		await expect(add(worker, { firstName: "Mia", dateOfBirth: "2026-11-28" })).resolves.toEqual({
			childId: expect.any(String),
		});
		await expect(
			add(worker, { firstName: " ", dateOfBirth: "2026-11-29", gender: "diverse" }),
		).rejects.toMatchObject({
			code: "invalid_input",
			details: {
				fields: {
					firstName: "first_name_required",
					dateOfBirth: "date_of_birth_future",
					gender: "gender_invalid",
				},
			},
		});
		expect(await childrenSeenBy(admin)).toHaveLength(1);
	});

	it("never touches another employee's or another organization's child", async () => {
		const colleague = await fixture.seedEmployee({ organizationId });
		const { childId } = await add(colleague, LENA);

		await expect(correct(worker, childId, BEN)).rejects.toMatchObject({ code: "child_not_found" });
		await expect(remove(worker, childId)).rejects.toMatchObject({ code: "child_not_found" });
		expect(await childrenSeenBy(admin, colleague)).toHaveLength(1);
	});

	describe("who sees and changes children", () => {
		async function payrollHolder(covered: SeededEmployee | null) {
			const holder = await fixture.seedEmployee({ organizationId });
			const grantId = randomUUID();
			await fixture.pool.query(
				`insert into payroll_access_grant (id, organization_id, payroll_employee_id, scope, created_by, updated_at)
				 values ($1, $2, $3, 'specific', $4, now())`,
				[grantId, organizationId, holder.employeeId, admin.userId],
			);
			if (covered) {
				await fixture.pool.query(
					"insert into payroll_access_employee (organization_id, grant_id, employee_id, created_by) values ($1, $2, $3, $4)",
					[organizationId, grantId, covered.employeeId, admin.userId],
				);
			}
			return holder;
		}

		async function withRole(role: "manager" | "workforce_admin" | "personnel_file_officer") {
			const viewer = await fixture.seedEmployee({ organizationId });
			if (role === "manager") {
				await fixture.pool.query("update employee set role = 'manager' where id = $1", [
					viewer.employeeId,
				]);
				await fixture.pool.query(
					"insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by) values ($1, $2, $3, true, $4)",
					[randomUUID(), worker.employeeId, viewer.employeeId, admin.userId],
				);
			} else if (role === "workforce_admin") {
				await fixture.pool.query("update employee set role = 'admin' where id = $1", [
					viewer.employeeId,
				]);
			} else {
				await fixture.pool.query(
					`insert into personnel_file_officer_grant (organization_id, officer_employee_id, scope, categories, created_by)
					 values ($1, $2, 'all', array['contract','payslip','certificate','sick_note','other'], $3)`,
					[organizationId, viewer.employeeId, admin.userId],
				);
			}
			return viewer;
		}

		it("lets a payroll access holder covering the employee add, correct and remove", async () => {
			const holder = await payrollHolder(worker);
			const { childId } = await add(worker, LENA, holder);
			await correct(worker, childId, BEN, holder);
			expect((await childrenSeenBy(holder))?.map((child) => child.firstName)).toEqual(["Ben"]);
			await remove(worker, childId, "other", holder);
			expect(await childrenSeenBy(holder)).toEqual([]);
		});

		it("shows nothing to a manager, a workforce admin, a personnel file officer, an uncovered payroll access holder or another organization, and lets none of them change", async () => {
			await add(worker, LENA);
			const viewers = [
				await withRole("manager"),
				await withRole("workforce_admin"),
				await withRole("personnel_file_officer"),
				await payrollHolder(null),
			];
			const otherOrganization = organizationId;
			organizationId = await fixture.createOrganization();
			const outsider = await fixture.seedEmployee({ organizationId, role: "admin" });
			organizationId = otherOrganization;

			for (const viewer of viewers) {
				expect(await childrenSeenBy(viewer)).toBeUndefined();
				await expect(add(worker, BEN, viewer)).rejects.toMatchObject({ code: "not_found" });
			}
			expect(
				await readPersonalDetails(
					{ organizationId, actorUserId: outsider.userId, employeeId: worker.employeeId },
					{ clock },
				),
			).toBeNull();
			await expect(add(worker, BEN, outsider)).rejects.toMatchObject({ code: "not_found" });
		});

		it("lets the employee change their own children only by request", async () => {
			await expect(add(worker, LENA, worker)).rejects.toMatchObject({ code: "own_details" });
		});
	});

	describe("External Contractors", () => {
		it("have no children: they are refused, and earlier records show again once they are an employee again", async () => {
			const { childId } = await add(worker, LENA);
			await convert(worker, "contractor", "2026-07-01");

			expect(await childrenSeenBy(worker)).toBeNull();
			expect(await childrenSeenBy(admin)).toBeNull();
			await expect(add(worker, BEN)).rejects.toMatchObject({ code: "external_contractor" });
			await expect(remove(worker, childId)).rejects.toMatchObject({ code: "external_contractor" });

			await convert(worker, "employee", "2026-10-01");
			expect((await childrenSeenBy(worker))?.map((child) => child.id)).toEqual([childId]);
		});
	});

	describe("the employee is told, and the audit log records", () => {
		async function notificationsOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				type: string;
				message: string;
				metadata: unknown;
			}>(
				`select type, message, metadata from notification
				 where user_id = $1 and organization_id = $2 order by created_at`,
				[employee.userId, organizationId],
			);
			return rows;
		}

		async function auditOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				action: string;
				performed_by: string;
				metadata: string | null;
				changes: string | null;
			}>(
				`select action, performed_by, metadata, changes from audit_log
				 where organization_id = $1 and employee_id = $2 and action like 'personal_details.%'
				 order by timestamp`,
				[organizationId, employee.employeeId],
			);
			return rows.map((row) => ({
				action: row.action,
				performedBy: row.performed_by,
				changes: row.changes,
				metadata: row.metadata ? JSON.parse(row.metadata) : null,
			}));
		}

		function emailsTo(employee: SeededEmployee) {
			return vi
				.mocked(sendEmail)
				.mock.calls.map(([message]) => message)
				.filter((message) => message.to === `${employee.userId}@lifecycle.test`);
		}

		it("every added, corrected and removed child, naming no child and no date of birth", async () => {
			const { childId } = await add(worker, LENA);
			await correct(worker, childId, { ...LENA, firstName: "Lenna", dateOfBirth: "2019-04-30" });
			await remove(worker, childId, "recorded_by_mistake");

			const notices = await notificationsOf(worker);
			expect(notices.map((row) => [row.type, row.message])).toEqual([
				["personal_details_changed", expect.stringMatching(/child was added/)],
				["personal_details_changed", expect.stringMatching(/child .* was corrected/)],
				["personal_details_changed", expect.stringMatching(/child was removed/)],
			]);
			expect(emailsTo(worker)).toHaveLength(3);
			expect(await auditOf(worker)).toEqual([
				{
					action: "personal_details.child_added",
					performedBy: admin.userId,
					changes: null,
					metadata: { part: "child", childId },
				},
				{
					action: "personal_details.child_corrected",
					performedBy: admin.userId,
					changes: null,
					metadata: { part: "child", childId, fields: ["firstName", "dateOfBirth"] },
				},
				{
					action: "personal_details.child_removed",
					performedBy: admin.userId,
					changes: null,
					metadata: { part: "child", childId, reason: "recorded_by_mistake" },
				},
			]);
			const text = JSON.stringify([notices, emailsTo(worker), await auditOf(worker)]);
			for (const value of CHILD_VALUES) expect(text).not.toContain(value);
		});
	});
});
