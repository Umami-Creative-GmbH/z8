/**
 * The severe disability status record on PostgreSQL (#2138, spec #2062): HR with the dedicated
 * permission records, for one employee, the periods in which a recognised severe disability
 * (§ 208 SGB IX) applies. Nobody else learns that the record exists; every write is audited with
 * dates only.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/severe-disability
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { holdsSevereDisabilityPermission } from "./access";
import {
	changeSevereDisabilityPeriod,
	hiddenAuditEntityTypesFor,
	readSevereDisabilityStatus,
	recordSevereDisabilityPeriod,
	removeSevereDisabilityPeriod,
	severeDisabilityPeriodsInLeaveYear,
} from "./severe-disability";

const { db } = await import("@/db");
const { absencesCollector } = await import("@/lib/personal-data-export/collectors/absences");
const { auditLogCollector } = await import("@/lib/personal-data-export/collectors/audit-log");

describe("severe disability status", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	/** A line manager of `worker`: employee role manager, without the permission. */
	async function seedManager(): Promise<SeededEmployee> {
		const manager = await fixture.seedEmployee({ organizationId });
		await fixture.pool.query(`update employee set role = 'manager' where id = $1`, [
			manager.employeeId,
		]);
		await fixture.pool.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[worker.employeeId, manager.employeeId, admin.userId],
		);
		return manager;
	}

	/** Grants `holder` the permission through an active custom role. */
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

	function record(
		actor: SeededEmployee,
		validFrom: string,
		validUntil: string | null,
		target: SeededEmployee = worker,
	) {
		return recordSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				validFrom,
				validUntil,
			},
			{ database: db },
		);
	}

	function read(actor: SeededEmployee, target: SeededEmployee = worker) {
		return readSevereDisabilityStatus(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
			},
			{ database: db },
		);
	}

	function periodsOf(view: Awaited<ReturnType<typeof read>>) {
		return view?.periods.map(({ validFrom, validUntil }) => ({ validFrom, validUntil }));
	}

	async function auditOf() {
		const { rows } = await fixture.pool.query<{
			action: string;
			entity_type: string;
			entity_id: string;
			employee_id: string | null;
			performed_by: string;
			metadata: string | null;
			changes: string | null;
		}>(
			`select action, entity_type, entity_id, employee_id, performed_by, metadata, changes
			 from audit_log where organization_id = $1 order by timestamp, action`,
			[organizationId],
		);
		return rows;
	}

	it("lets an org admin record a period, also one starting in the past, and read it", async () => {
		await record(admin, "2024-03-01", null);

		const view = await read(admin);
		expect(periodsOf(view)).toEqual([{ validFrom: "2024-03-01", validUntil: null }]);
		expect(view?.periods[0]).toMatchObject({ createdBy: admin.userId, updatedBy: admin.userId });
	});

	it("names the employee whose record it is, for a holder who arrives by link", async () => {
		await fixture.pool.query(`update "user" set name = 'Wanda Worker' where id = $1`, [
			worker.userId,
		]);
		await expect(read(admin)).resolves.toMatchObject({ employeeName: "Wanda Worker" });
	});

	it("lets an owner record one too", async () => {
		const owner = await fixture.seedEmployee({ organizationId, role: "owner" });
		await record(owner, "2026-01-01", "2026-12-31");
		expect(periodsOf(await read(owner))).toEqual([
			{ validFrom: "2026-01-01", validUntil: "2026-12-31" },
		]);
	});

	it("lets HR record it through a custom role with the permission", async () => {
		const hr = await fixture.seedEmployee({ organizationId });
		await grantPermission(hr);
		await record(hr, "2026-01-01", null);
		expect(periodsOf(await read(hr))).toEqual([{ validFrom: "2026-01-01", validUntil: null }]);
	});

	it("refuses a period whose end lies before its start", async () => {
		await expect(record(admin, "2026-05-01", "2026-04-30")).rejects.toMatchObject({
			code: "invalid_dates",
		});
		await expect(record(admin, "2026-02-30", null)).rejects.toMatchObject({
			code: "invalid_dates",
		});
		expect(periodsOf(await read(admin))).toEqual([]);
	});

	describe("overlap", () => {
		it("is rejected by the database for one employee's periods", async () => {
			await record(admin, "2026-01-01", "2026-06-30");
			const insert = (validFrom: string, validUntil: string | null) =>
				fixture.pool.query(
					`insert into employee_severe_disability_period
					 (organization_id, employee_id, valid_from, valid_until, created_by, updated_by)
					 values ($1, $2, $3, $4, $5, $5)`,
					[organizationId, worker.employeeId, validFrom, validUntil, admin.userId],
				);

			// The last eligible day is inclusive.
			await expect(insert("2026-06-30", null)).rejects.toMatchObject({ code: "23P01" });
			// An open-ended period overlaps everything after its start.
			await expect(insert("2025-01-01", null)).rejects.toMatchObject({ code: "23P01" });
			await expect(insert("2026-07-01", null)).resolves.toBeDefined();
		});

		it("is refused by the module, naming the overlap", async () => {
			await record(admin, "2026-01-01", null);
			await expect(record(admin, "2025-06-01", "2026-01-01")).rejects.toMatchObject({
				code: "overlap",
			});
			expect(periodsOf(await read(admin))).toEqual([{ validFrom: "2026-01-01", validUntil: null }]);
		});

		it("allows periods of two employees on the same days", async () => {
			const other = await fixture.seedEmployee({ organizationId });
			await record(admin, "2026-01-01", null);
			await record(admin, "2026-01-01", null, other);
			expect(periodsOf(await read(admin, other))).toEqual([
				{ validFrom: "2026-01-01", validUntil: null },
			]);
		});
	});

	it("lets HR change and delete a period", async () => {
		const { id } = await record(admin, "2026-01-01", null);
		await changeSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: worker.employeeId,
				periodId: id,
				validFrom: "2025-10-01",
				validUntil: "2026-09-30",
			},
			{ database: db },
		);
		expect(periodsOf(await read(admin))).toEqual([
			{ validFrom: "2025-10-01", validUntil: "2026-09-30" },
		]);

		await removeSevereDisabilityPeriod(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: worker.employeeId,
				periodId: id,
			},
			{ database: db },
		);
		expect(periodsOf(await read(admin))).toEqual([]);
	});

	it("refuses a change that would overlap another period, keeping both", async () => {
		await record(admin, "2025-01-01", "2025-12-31");
		const { id } = await record(admin, "2026-01-01", null);
		await expect(
			changeSevereDisabilityPeriod(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					periodId: id,
					validFrom: "2025-12-01",
					validUntil: null,
				},
				{ database: db },
			),
		).rejects.toMatchObject({ code: "overlap" });
		expect(periodsOf(await read(admin))).toEqual([
			{ validFrom: "2025-01-01", validUntil: "2025-12-31" },
			{ validFrom: "2026-01-01", validUntil: null },
		]);
	});

	describe("access", () => {
		it("hides the record and its history from a manager without the permission", async () => {
			const manager = await seedManager();
			await record(admin, "2026-01-01", null);

			await expect(read(manager)).resolves.toBeNull();
			await expect(
				holdsSevereDisabilityPermission(db, { organizationId, userId: manager.userId }),
			).resolves.toBe(false);
		});

		it("refuses every write of a manager without the permission and records nothing", async () => {
			const manager = await seedManager();
			const { id } = await record(admin, "2026-01-01", "2026-06-30");
			const before = await auditOf();

			await expect(record(manager, "2027-01-01", null)).rejects.toMatchObject({
				code: "not_allowed",
			});
			await expect(
				changeSevereDisabilityPeriod(
					{
						organizationId,
						actorUserId: manager.userId,
						employeeId: worker.employeeId,
						periodId: id,
						validFrom: "2026-01-01",
						validUntil: null,
					},
					{ database: db },
				),
			).rejects.toMatchObject({ code: "not_allowed" });
			await expect(
				removeSevereDisabilityPeriod(
					{
						organizationId,
						actorUserId: manager.userId,
						employeeId: worker.employeeId,
						periodId: id,
					},
					{ database: db },
				),
			).rejects.toMatchObject({ code: "not_allowed" });

			expect(periodsOf(await read(admin))).toEqual([
				{ validFrom: "2026-01-01", validUntil: "2026-06-30" },
			]);
			expect(await auditOf()).toEqual(before);
		});

		it("hides it from the employee themselves and from a workforce admin", async () => {
			await record(admin, "2026-01-01", null);
			const workforceAdmin = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(`update employee set role = 'admin' where id = $1`, [
				workforceAdmin.employeeId,
			]);
			await expect(read(worker)).resolves.toBeNull();
			await expect(read(workforceAdmin)).resolves.toBeNull();
		});

		it("never reads or writes another organization's record", async () => {
			const otherOrganizationId = await fixture.createOrganization();
			const otherAdmin = await fixture.seedEmployee({
				organizationId: otherOrganizationId,
				role: "admin",
			});
			const { id } = await record(admin, "2026-01-01", null);

			// The other organization's admin, naming this organization's employee in their own.
			const asOther = { organizationId: otherOrganizationId, actorUserId: otherAdmin.userId };
			await expect(
				readSevereDisabilityStatus({ ...asOther, employeeId: worker.employeeId }, { database: db }),
			).resolves.toBeNull();
			await expect(
				recordSevereDisabilityPeriod(
					{
						...asOther,
						employeeId: worker.employeeId,
						validFrom: "2027-01-01",
						validUntil: null,
					},
					{ database: db },
				),
			).rejects.toMatchObject({ code: "not_found" });
			await expect(
				removeSevereDisabilityPeriod(
					{ ...asOther, employeeId: worker.employeeId, periodId: id },
					{ database: db },
				),
			).rejects.toMatchObject({ code: "not_found" });
			// The other admin is no member here.
			await expect(
				readSevereDisabilityStatus(
					{
						organizationId,
						actorUserId: otherAdmin.userId,
						employeeId: worker.employeeId,
					},
					{ database: db },
				),
			).resolves.toBeNull();
			// A period id of another employee is unknown on this one.
			const other = await fixture.seedEmployee({ organizationId });
			await expect(
				removeSevereDisabilityPeriod(
					{
						organizationId,
						actorUserId: admin.userId,
						employeeId: other.employeeId,
						periodId: id,
					},
					{ database: db },
				),
			).rejects.toMatchObject({ code: "not_found" });
			expect(periodsOf(await read(admin))).toEqual([{ validFrom: "2026-01-01", validUntil: null }]);
		});
	});

	describe("audit", () => {
		it("records each create, update and delete with dates only", async () => {
			const { id } = await record(admin, "2026-01-01", null);
			await changeSevereDisabilityPeriod(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					periodId: id,
					validFrom: "2026-02-01",
					validUntil: "2026-12-31",
				},
				{ database: db },
			);
			await removeSevereDisabilityPeriod(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					periodId: id,
				},
				{ database: db },
			);

			const entries = await auditOf();
			expect(
				entries.map((row) => ({
					action: row.action,
					entityType: row.entity_type,
					entityId: row.entity_id,
					employeeId: row.employee_id,
					performedBy: row.performed_by,
					metadata: row.metadata && JSON.parse(row.metadata),
					changes: row.changes && JSON.parse(row.changes),
				})),
			).toEqual([
				{
					action: "severe_disability_period.recorded",
					entityType: "severe_disability_period",
					entityId: id,
					employeeId: worker.employeeId,
					performedBy: admin.userId,
					metadata: { validFrom: "2026-01-01", validUntil: null, sequence: 1 },
					changes: null,
				},
				{
					action: "severe_disability_period.changed",
					entityType: "severe_disability_period",
					entityId: id,
					employeeId: worker.employeeId,
					performedBy: admin.userId,
					metadata: { validFrom: "2026-02-01", validUntil: "2026-12-31", sequence: 2 },
					changes: {
						before: { validFrom: "2026-01-01", validUntil: null },
						after: { validFrom: "2026-02-01", validUntil: "2026-12-31" },
					},
				},
				{
					action: "severe_disability_period.removed",
					entityType: "severe_disability_period",
					entityId: id,
					employeeId: worker.employeeId,
					performedBy: admin.userId,
					metadata: { validFrom: "2026-02-01", validUntil: "2026-12-31", sequence: 3 },
					changes: null,
				},
			]);
		});

		it("shows the record's entries in the on-screen audit log to permission holders only", async () => {
			const { getAuditLogs } = await import("@/lib/query/audit.queries");
			const manager = await seedManager();
			await record(admin, "2026-01-01", null);
			const actionsFor = async (viewer: SeededEmployee) => {
				const hiddenEntityTypes = await hiddenAuditEntityTypesFor(
					{
						organizationId,
						userId: viewer.userId,
					},
					{ database: db },
				);
				const page = await getAuditLogs({ organizationId, hiddenEntityTypes });
				return page.logs.map((log) => log.action);
			};

			expect(await actionsFor(admin)).toContain("severe_disability_period.recorded");
			expect(await actionsFor(manager)).not.toContain("severe_disability_period.recorded");
		});

		it("shows the record's history to a permission holder only", async () => {
			const manager = await seedManager();
			const { id } = await record(admin, "2026-01-01", null);
			await removeSevereDisabilityPeriod(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					periodId: id,
				},
				{ database: db },
			);

			const view = await read(admin);
			expect(
				view?.history.map(({ action, validFrom, validUntil, performedBy }) => ({
					action,
					validFrom,
					validUntil,
					performedBy,
				})),
			).toEqual([
				{ action: "removed", validFrom: "2026-01-01", validUntil: null, performedBy: admin.userId },
				{
					action: "recorded",
					validFrom: "2026-01-01",
					validUntil: null,
					performedBy: admin.userId,
				},
			]);
			await expect(read(manager)).resolves.toBeNull();
		});
	});

	describe("periods of a leave year (#2139)", () => {
		it("returns the periods that touch the calendar year, organization-scoped", async () => {
			await record(admin, "2024-01-01", "2024-12-31");
			await record(admin, "2025-07-01", "2026-03-31");
			await record(admin, "2026-10-01", null);
			const otherOrganizationId = await fixture.createOrganization();

			const periods = await severeDisabilityPeriodsInLeaveYear(
				{
					organizationId,
					employeeId: worker.employeeId,
					year: 2026,
				},
				{ database: db },
			);
			expect(
				periods.map(({ validFrom, validUntil }) => ({
					validFrom: validFrom.toString(),
					validUntil: validUntil?.toString() ?? null,
				})),
			).toEqual([
				{ validFrom: "2025-07-01", validUntil: "2026-03-31" },
				{ validFrom: "2026-10-01", validUntil: null },
			]);
			expect(periods[0]?.validFrom.equals(parsePlainDate("2025-07-01"))).toBe(true);
			await expect(
				severeDisabilityPeriodsInLeaveYear(
					{
						organizationId: otherOrganizationId,
						employeeId: worker.employeeId,
						year: 2026,
					},
					{ database: db },
				),
			).resolves.toEqual([]);
		});
	});
	describe("personal data export", () => {
		function table(category: Awaited<ReturnType<typeof absencesCollector.collect>>, key: string) {
			const part = category.parts.find((candidate) => candidate.key === key);
			if (part?.kind !== "table") throw new Error(`no table part ${key}`);
			return part.rows;
		}

		it("includes the employee's periods in both export kinds", async () => {
			const { id } = await record(admin, "2025-03-01", "2025-12-31");
			await record(admin, "2026-01-01", null);
			await fixture.pool.query(`update "user" set name = 'Hanna HR' where id = $1`, [admin.userId]);
			// Another employee's period stays out.
			const other = await fixture.seedEmployee({ organizationId });
			await record(admin, "2026-01-01", null, other);

			for (const kind of ["employee", "admin"] as const) {
				const collected = await absencesCollector.collect(db, {
					organizationId,
					employeeId: worker.employeeId,
					userId: worker.userId,
					kind,
				});
				const rows = table(collected, "severe_disability_periods");
				expect(
					rows.map(({ created_at: _c, updated_at: _u, ...row }) => row),
					kind,
				).toEqual([
					{
						id,
						valid_from: "2025-03-01",
						valid_until: "2025-12-31",
						created_by: "Hanna HR",
						updated_by: "Hanna HR",
					},
					{
						id: expect.any(String),
						valid_from: "2026-01-01",
						valid_until: null,
						created_by: "Hanna HR",
						updated_by: "Hanna HR",
					},
				]);
				expect(rows[0]?.created_at).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
			}
		});

		it("names the custom-role holders of the permission in the readme's access section", async () => {
			const { loadPersonalDataReadmeFacts } =
				await import("@/lib/personal-data-export/readme-facts");
			const hr = await fixture.seedEmployee({ organizationId });
			await grantPermission(hr);
			await fixture.pool.query(`update "user" set name = 'Hanna HR' where id = $1`, [hr.userId]);
			// Holding it themselves, the employee is never listed; a manager without it is not either.
			await grantPermission(worker);
			await seedManager();
			// A holder in another organization is not listed.
			const otherOrganizationId = await fixture.createOrganization();
			const elsewhere = await fixture.seedEmployee({ organizationId: otherOrganizationId });
			await fixture.pool.query(
				`insert into custom_role (id, organization_id, name, created_by, updated_at)
				 values ($1, $2, 'HR elsewhere', $3, now())`,
				[randomUUID(), otherOrganizationId, elsewhere.userId],
			);

			const facts = await loadPersonalDataReadmeFacts(db, {
				organizationId,
				employeeId: worker.employeeId,
			});
			expect(facts.access.severeDisabilityStatusHolders).toEqual([{ name: "Hanna HR" }]);
		});

		it("includes the record's audit entries in the employee's own export", async () => {
			await record(admin, "2026-01-01", null);
			const collected = await auditLogCollector.collect(db, {
				organizationId,
				employeeId: worker.employeeId,
				userId: worker.userId,
				kind: "employee",
			});
			const entries = collected.parts.find((part) => part.key === "entries");
			if (entries?.kind !== "table") throw new Error("no entries");
			expect(entries.rows.map((row) => row.action)).toContain("severe_disability_period.recorded");
		});
	});
});
