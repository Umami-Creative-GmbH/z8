/**
 * #2115: maternity protection records against PostgreSQL. Only org admins create, void and read an
 * organization's records; the employee reads her own; nobody else (a scoped manager, another
 * employee, another organization) gets anything. A record holds effective dates only, a correction
 * is a void and a new record, and the audit log keeps event type, actor, time and record id alone.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import type { StubCaller } from "@/test/organization-action";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";

const harness = vi.hoisted(() => ({ caller: null as StubCaller | null }));

vi.mock("@/lib/effect/runtime", async () => {
	const { db } = await import("@/db");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		organizationActionStubLayer(() => harness.caller, { db }),
	);
});

const { fetchAuditLogs } = await import("@/lib/export/data-fetchers");
const {
	listMaternityProtectionRecordsAction,
	listOwnMaternityProtectionRecordsAction,
	recordMaternityLimitsPeriodAction,
	recordMaternityWorkBanAction,
	voidMaternityProtectionRecordAction,
} = await import("./maternity-protection-actions");

describe("maternity protection record actions (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115-actions");

	beforeEach(async () => {
		harness.caller = null;
		await fx.cleanup();
	});
	afterAll(fx.cleanup);

	async function setup() {
		const org = await fx.organization("a");
		const other = await fx.organization("b");
		const orgAdmin = await fx.user("admin");
		await fx.membership(org, orgAdmin, "admin");
		const otherAdmin = await fx.user("other-admin");
		await fx.membership(other, otherAdmin, "admin");
		const employee = await fx.employee(org, "employee");
		await fx.membership(org, employee, "member");
		const manager = await fx.employee(org, "manager", { role: "manager" });
		await fx.membership(org, manager, "member");
		await admin.query(
			`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
			 values ($1, $2, true, $3)`,
			[employee.employeeId, manager.employeeId, orgAdmin.userId],
		);
		const peer = await fx.employee(org, "peer");
		await fx.membership(org, peer, "member");
		const asAdmin = () => {
			harness.caller = {
				userId: orgAdmin.userId,
				activeOrganizationId: org.id,
				membershipRole: "admin",
				employee: null,
			};
		};
		const asOtherAdmin = () => {
			harness.caller = {
				userId: otherAdmin.userId,
				activeOrganizationId: other.id,
				membershipRole: "admin",
				employee: null,
			};
		};
		const asMember = (who: FixtureEmployee, role: "employee" | "manager" = "employee") => {
			harness.caller = {
				userId: who.userId,
				activeOrganizationId: org.id,
				membershipRole: "member",
				employee: { id: who.employeeId, role },
			};
		};
		return { org, orgAdmin, employee, manager, peer, asAdmin, asOtherAdmin, asMember };
	}

	it("lets an org admin record, list and void a mandatory work-ban period with dates only", async () => {
		const { employee, asAdmin } = await setup();
		asAdmin();
		const recorded = await recordMaternityWorkBanAction({
			employeeId: employee.employeeId,
			banKind: "mandatory",
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		});
		expect(recorded).toMatchObject({ success: true });
		const id = recorded.success ? recorded.data.id : "";

		const listed = await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId });
		expect(listed).toMatchObject({
			success: true,
			data: [
				{
					id,
					recordKind: "work_ban",
					workBanKind: "mandatory",
					startsOn: "2027-03-10",
					endsOn: "2027-05-05",
					voidedAt: null,
				},
			],
		});

		// A correction is a void and a new record: there is no edit.
		expect(
			await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId: id }),
		).toMatchObject({ success: true });
		const afterVoid = await listMaternityProtectionRecordsAction({
			employeeId: employee.employeeId,
		});
		expect(afterVoid.success && afterVoid.data[0]?.voidedAt).toBeTruthy();
		// A voided record cannot be voided again.
		expect(
			await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId: id }),
		).toMatchObject({ success: false });
	});

	it("accepts effective dates only: no note, no health detail, no end before the start", async () => {
		const { employee, asAdmin } = await setup();
		asAdmin();
		const base = {
			employeeId: employee.employeeId,
			banKind: "mandatory" as const,
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		};
		const refusals = await Promise.all([
			recordMaternityWorkBanAction({ ...base, note: "after birth" } as never),
			recordMaternityWorkBanAction({ ...base, dueDate: "2027-03-12" } as never),
			recordMaternityWorkBanAction({ ...base, banKind: "voluntary" } as never),
			recordMaternityWorkBanAction({ ...base, endsOn: "2027-03-09" }),
			recordMaternityWorkBanAction({ ...base, endsOn: "2029-03-09" }),
			recordMaternityWorkBanAction({ ...base, startsOn: "2027-02-30" }),
		]);
		for (const refusal of refusals) expect(refusal).toMatchObject({ success: false });
		expect(
			await voidMaternityProtectionRecordAction({
				employeeId: employee.employeeId,
				recordId: crypto.randomUUID(),
				reason: "miscarriage",
			} as never),
		).toMatchObject({ success: false });
	});

	it("refuses every record action below org admin and outside the organization", async () => {
		const { employee, manager, peer, asAdmin, asOtherAdmin, asMember } = await setup();
		asAdmin();
		const recorded = await recordMaternityWorkBanAction({
			employeeId: employee.employeeId,
			banKind: "mandatory",
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		});
		const id = recorded.success ? recorded.data.id : "";

		const attempts = async () => [
			await recordMaternityWorkBanAction({
				employeeId: employee.employeeId,
				banKind: "mandatory",
				startsOn: "2027-06-01",
				endsOn: "2027-06-30",
			}),
			await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId }),
			await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId: id }),
		];
		asMember(manager, "manager");
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		asMember(peer);
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		asMember(employee);
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });
		// Another organization's admin reaches neither the employee nor the record.
		asOtherAdmin();
		for (const result of await attempts()) expect(result).toMatchObject({ success: false });

		asAdmin();
		const listed = await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId });
		expect(listed.success && listed.data.map((record) => record.voidedAt)).toEqual([null]);
	});

	it("shows the employee her own records and nobody else's", async () => {
		const { employee, peer, asAdmin, asMember } = await setup();
		asAdmin();
		await recordMaternityWorkBanAction({
			employeeId: employee.employeeId,
			banKind: "mandatory",
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		});

		asMember(employee);
		expect(await listOwnMaternityProtectionRecordsAction()).toMatchObject({
			success: true,
			data: [{ recordKind: "work_ban", workBanKind: "mandatory", startsOn: "2027-03-10" }],
		});
		asMember(peer);
		expect(await listOwnMaternityProtectionRecordsAction()).toEqual({ success: true, data: [] });
	});

	it("audits writes with event type, actor, time and an opaque record id only", async () => {
		const { org, orgAdmin, employee, asAdmin } = await setup();
		asAdmin();
		const recorded = await recordMaternityWorkBanAction({
			employeeId: employee.employeeId,
			banKind: "mandatory",
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		});
		const id = recorded.success ? recorded.data.id : "";
		await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId: id });

		const { rows } = await admin.query(
			`select entity_type, entity_id, action, performed_by, employee_id, changes, metadata
			 from audit_log where organization_id = $1 order by timestamp`,
			[org.id],
		);
		expect(rows).toHaveLength(2);
		for (const row of rows) {
			expect(row).toMatchObject({
				entity_id: id,
				performed_by: orgAdmin.userId,
				employee_id: null,
				changes: null,
			});
			const serialized = JSON.stringify(row);
			expect(serialized).not.toMatch(/2027|mandatory|waivable|work_ban|muschg|§/i);
			expect(serialized).not.toContain(employee.employeeId);
		}
		expect(rows.map((row) => row.action)).toEqual([
			"statutory.protection_record_created",
			"statutory.protection_record_voided",
		]);

		// The organization's audit log export carries the same: nothing that names the record.
		const exported = JSON.stringify(await fetchAuditLogs(org.id));
		expect(exported).toContain(id);
		expect(exported).not.toMatch(/2027-0|mandatory|waivable|work_ban|muschg|maternity|§/i);
	});

	it("stores and voids nothing when the audit entry cannot be written", async () => {
		const { org, employee, asAdmin } = await setup();
		asAdmin();
		const period = {
			employeeId: employee.employeeId,
			banKind: "mandatory" as const,
			startsOn: "2027-03-10",
			endsOn: "2027-05-05",
		};
		const recorded = await recordMaternityWorkBanAction(period);
		const id = recorded.success ? recorded.data.id : "";
		await admin.query(`
			create function t2115_refuse_audit() returns trigger language plpgsql as $$
			begin raise exception 'audit refused'; end $$;
			create trigger t2115_refuse_audit before insert on audit_log for each row
			when (new.action like 'statutory.protection_record_%') execute function t2115_refuse_audit();
		`);
		try {
			expect(await recordMaternityWorkBanAction(period)).toMatchObject({ success: false });
			expect(
				await voidMaternityProtectionRecordAction({
					employeeId: employee.employeeId,
					recordId: id,
				}),
			).toMatchObject({ success: false });
		} finally {
			await admin.query(
				"drop trigger t2115_refuse_audit on audit_log; drop function t2115_refuse_audit()",
			);
		}
		const { rows } = await admin.query(
			`select id, voided_at from employee_maternity_protection where organization_id = $1`,
			[org.id],
		);
		expect(rows).toEqual([{ id, voided_at: null }]);
	});

	it("stores a work ban only with its kind", async () => {
		const { org, orgAdmin, employee } = await setup();
		const insert = (recordKind: string, workBanKind: string | null) =>
			admin.query(
				`insert into employee_maternity_protection
				 (organization_id, employee_id, record_kind, work_ban_kind, starts_on, ends_on, created_by)
				 values ($1, $2, $3, $4, '2027-03-10', '2027-05-05', $5)`,
				[org.id, employee.employeeId, recordKind, workBanKind, orgAdmin.userId],
			);
		await expect(insert("work_ban", null)).rejects.toThrow(/work_ban_kind_check/);
		await expect(insert("limits_period", "mandatory")).rejects.toThrow(/work_ban_kind_check/);
		await insert("work_ban", "mandatory");
		await insert("limits_period", null);
	});

	describe("a limits period (#2117)", () => {
		const period = (employee: FixtureEmployee) => ({
			employeeId: employee.employeeId,
			startsOn: "2027-03-10",
			endsOn: "2028-09-05",
		});

		it("lets an org admin record, list and void one, and the employee read her own", async () => {
			const { employee, peer, asAdmin, asMember } = await setup();
			asAdmin();
			const recorded = await recordMaternityLimitsPeriodAction(period(employee));
			expect(recorded).toMatchObject({ success: true });
			const id = recorded.success ? recorded.data.id : "";
			const stored = {
				id,
				recordKind: "limits_period",
				workBanKind: null,
				startsOn: "2027-03-10",
				endsOn: "2028-09-05",
				voidedAt: null,
				willingness: null,
			};
			expect(
				await listMaternityProtectionRecordsAction({ employeeId: employee.employeeId }),
			).toMatchObject({ success: true, data: [stored] });
			asMember(employee);
			expect(await listOwnMaternityProtectionRecordsAction()).toMatchObject({
				success: true,
				data: [stored],
			});
			asMember(peer);
			expect(await listOwnMaternityProtectionRecordsAction()).toEqual({ success: true, data: [] });
			asAdmin();
			expect(
				await voidMaternityProtectionRecordAction({
					employeeId: employee.employeeId,
					recordId: id,
				}),
			).toMatchObject({ success: true });
		});

		it("requires both dates, and accepts nothing else", async () => {
			const { org, employee, asAdmin } = await setup();
			asAdmin();
			const base = period(employee);
			const refusals = [
				await recordMaternityLimitsPeriodAction({ ...base, startsOn: undefined } as never),
				await recordMaternityLimitsPeriodAction({ ...base, endsOn: undefined } as never),
				await recordMaternityLimitsPeriodAction({ ...base, endsOn: null } as never),
				await recordMaternityLimitsPeriodAction({ ...base, endsOn: "" }),
				await recordMaternityLimitsPeriodAction({ ...base, endsOn: "2027-03-09" }),
				await recordMaternityLimitsPeriodAction({ ...base, endsOn: "2029-03-11" }),
				await recordMaternityLimitsPeriodAction({ ...base, startsOn: "2027-02-30" }),
				await recordMaternityLimitsPeriodAction({ ...base, reason: "breastfeeding" } as never),
				await recordMaternityLimitsPeriodAction({ ...base, banKind: "mandatory" } as never),
			];
			for (const refusal of refusals) expect(refusal).toMatchObject({ success: false });
			const { rows } = await admin.query(
				"select id from employee_maternity_protection where organization_id = $1",
				[org.id],
			);
			expect(rows).toEqual([]);
		});

		it("refuses everyone below org admin and another organization's admin", async () => {
			const { org, employee, manager, peer, asOtherAdmin, asMember } = await setup();
			const attempt = async () =>
				expect(await recordMaternityLimitsPeriodAction(period(employee))).toMatchObject({
					success: false,
				});
			asMember(manager, "manager");
			await attempt();
			asMember(peer);
			await attempt();
			asMember(employee);
			await attempt();
			asOtherAdmin();
			await attempt();
			const { rows } = await admin.query(
				`select id from employee_maternity_protection where employee_id = $1
				 union all select id from audit_log where organization_id = $2`,
				[employee.employeeId, org.id],
			);
			expect(rows).toEqual([]);
		});

		it("audits it exactly like a work ban: event type, actor, time and an opaque id", async () => {
			const { org, orgAdmin, employee, asAdmin } = await setup();
			asAdmin();
			const recorded = await recordMaternityLimitsPeriodAction(period(employee));
			const id = recorded.success ? recorded.data.id : "";
			await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId: id });
			const { rows } = await admin.query(
				`select entity_id, action, performed_by, employee_id, changes, metadata
				 from audit_log where organization_id = $1 order by timestamp`,
				[org.id],
			);
			expect(
				rows.map((row) => [
					row.action,
					row.entity_id,
					row.performed_by,
					row.employee_id,
					row.changes,
				]),
			).toEqual([
				["statutory.protection_record_created", id, orgAdmin.userId, null, null],
				["statutory.protection_record_voided", id, orgAdmin.userId, null, null],
			]);
			for (const row of rows) {
				expect(JSON.stringify(row)).not.toMatch(/2027|2028|limits|work_ban|muschg|§/i);
				expect(JSON.stringify(row)).not.toContain(employee.employeeId);
			}
		});
	});
});
