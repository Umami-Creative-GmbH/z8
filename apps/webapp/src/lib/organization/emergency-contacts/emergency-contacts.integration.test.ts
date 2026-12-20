/**
 * The emergency contacts module on PostgreSQL (#2110, spec #2107): an
 * employee's emergency contacts (up to two) and private phone number, saved
 * directly by the employee or an org admin, read by them, the employee's
 * managers and the team leads of their teams, never by payroll access alone.
 * Someone else's change tells the employee, without values; audits hold no
 * names or phone numbers.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/organization/emergency-contacts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVED_EMAIL_DOMAIN } from "@/lib/auth/reserved-email";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { retryPersonalDetailsChangedEmails } from "@/lib/organization/personal-details/personal-details";
import { readEmergencyContacts, saveEmergencyContacts } from "./emergency-contacts";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);

const ERIKA = { name: "Erika Mustermann", relationship: "partner", phoneNumber: "+49 171 2345678" };
const MAX = { name: "Max Mustermann", relationship: "father", phoneNumber: "030 1234567" };

describe("emergency contacts", () => {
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
		vi.mocked(sendEmail).mockClear();
		organizationId = await fixture.createOrganization();
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	const clock = { nowInstant: () => parseInstant("2026-11-28T10:00:00Z") };

	/** Saves as a form opened just now would: with the current revision, unless one is given. */
	async function save(
		actor: SeededEmployee,
		target: SeededEmployee,
		input: {
			emergencyContacts: {
				id?: string;
				name: string;
				relationship: string;
				phoneNumber: string;
			}[];
			privatePhoneNumber?: string | null;
		},
		options: { revision?: string } = {},
	) {
		const revision = options.revision ?? (await read(admin, target))?.revision ?? "";
		return saveEmergencyContacts(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				revision,
				...input,
			},
			{ clock },
		);
	}

	function read(actor: SeededEmployee, target: SeededEmployee) {
		return readEmergencyContacts({
			organizationId,
			actorUserId: actor.userId,
			employeeId: target.employeeId,
		});
	}

	/** The employee's stored contacts with their ids, as a form submits the ones it kept. */
	async function storedContacts(target: SeededEmployee) {
		return (await read(admin, target))?.emergencyContacts ?? [];
	}

	it("lets the employee record their own emergency contacts and private phone number", async () => {
		await save(worker, worker, {
			emergencyContacts: [{ ...ERIKA, name: ` ${ERIKA.name} ` }, MAX],
			privatePhoneNumber: " 0171 9876543 ",
		});

		const view = await read(worker, worker);
		expect(view).toMatchObject({
			employeeId: worker.employeeId,
			viewer: { own: true, mayChange: true },
			privatePhoneNumber: "0171 9876543",
		});
		expect(view?.emergencyContacts.map(({ id: _id, ...contact }) => contact)).toEqual([ERIKA, MAX]);
	});

	function contactsOf(view: Awaited<ReturnType<typeof read>>) {
		return view?.emergencyContacts.map(({ id: _id, ...contact }) => contact);
	}

	it("lets the employee change and remove contacts and the private phone number", async () => {
		await save(worker, worker, { emergencyContacts: [ERIKA, MAX], privatePhoneNumber: "0171 1" });
		await save(worker, worker, { emergencyContacts: [{ ...MAX, relationship: "dad" }] });

		const view = await read(worker, worker);
		expect(contactsOf(view)).toEqual([{ ...MAX, relationship: "dad" }]);
		expect(view?.privatePhoneNumber).toBeNull();
	});

	it("lets an org admin record and change any employee's emergency contacts", async () => {
		await save(admin, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });

		const view = await read(admin, worker);
		expect(view?.viewer).toEqual({ own: false, mayChange: true });
		expect(contactsOf(view)).toEqual([ERIKA]);
		expect((await read(worker, worker))?.privatePhoneNumber).toBe("0171 1");
	});

	it("lets an owner change them too", async () => {
		const owner = await fixture.seedEmployee({ organizationId, role: "owner" });
		await save(owner, worker, { emergencyContacts: [ERIKA] });
		expect(contactsOf(await read(owner, worker))).toEqual([ERIKA]);
	});

	it("refuses a third emergency contact and keeps the earlier ones", async () => {
		await save(worker, worker, { emergencyContacts: [ERIKA] });
		await expect(
			save(worker, worker, { emergencyContacts: [ERIKA, MAX, { ...MAX, name: "Moritz" }] }),
		).rejects.toMatchObject({ code: "too_many_contacts" });
		expect(contactsOf(await read(worker, worker))).toEqual([ERIKA]);
	});

	it("refuses an invalid contact or phone number, naming each refused field", async () => {
		await expect(
			save(admin, worker, {
				emergencyContacts: [ERIKA, { name: "", relationship: "sister", phoneNumber: "ring me" }],
				privatePhoneNumber: "0171-CALL",
			}),
		).rejects.toMatchObject({
			code: "invalid_input",
			details: {
				fields: {
					emergencyContacts: { 1: { name: "name_required", phoneNumber: "phone_number_format" } },
					privatePhoneNumber: "phone_number_format",
				},
			},
		});
		expect(contactsOf(await read(worker, worker))).toEqual([]);
	});

	it("records nothing for an employee who has left", async () => {
		await fixture.pool.query("update employee set is_active = false where id = $1", [
			worker.employeeId,
		]);
		await expect(save(admin, worker, { emergencyContacts: [ERIKA] })).rejects.toMatchObject({
			code: "former_employee",
		});
		const view = await read(admin, worker);
		expect(contactsOf(view)).toEqual([]);
		// So the admin is offered no change it would be refused.
		expect(view?.viewer).toEqual({ own: false, mayChange: false });
	});

	it("refuses a save from a form opened before someone else's change, keeping that change", async () => {
		const opened = await read(admin, worker);
		await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });

		await expect(
			save(admin, worker, { emergencyContacts: [MAX] }, { revision: opened?.revision }),
		).rejects.toMatchObject({ code: "stale" });
		const view = await read(worker, worker);
		expect(contactsOf(view)).toEqual([ERIKA]);
		expect(view?.privatePhoneNumber).toBe("0171 1");

		// Reloaded, the same change goes through.
		await save(admin, worker, { emergencyContacts: [MAX] }, { revision: view?.revision });
		expect(contactsOf(await read(worker, worker))).toEqual([MAX]);
	});

	it("keeps a kept contact's id when the one before it is removed", async () => {
		await save(worker, worker, { emergencyContacts: [ERIKA, MAX] });
		const [, max] = await storedContacts(worker);
		await save(worker, worker, { emergencyContacts: [max!] });
		expect(await storedContacts(worker)).toEqual([max]);
	});

	it("says whether the save changed anything and whether the employee was told", async () => {
		await expect(save(worker, worker, { emergencyContacts: [ERIKA] })).resolves.toEqual({
			changed: true,
			notified: false,
		});
		await expect(
			save(admin, worker, { emergencyContacts: await storedContacts(worker) }),
		).resolves.toEqual({ changed: false, notified: false });
		await expect(
			save(admin, worker, {
				emergencyContacts: await storedContacts(worker),
				privatePhoneNumber: "0171 1",
			}),
		).resolves.toEqual({ changed: true, notified: true });
	});

	describe("audit", () => {
		async function auditOf() {
			const { rows } = await fixture.pool.query<{
				action: string;
				performed_by: string;
				entity_type: string;
				entity_id: string;
				employee_id: string | null;
				metadata: string | null;
				changes: string | null;
			}>(
				`select action, performed_by, entity_type, entity_id, employee_id, metadata, changes
				 from audit_log where organization_id = $1 order by timestamp, action`,
				[organizationId],
			);
			return rows;
		}

		it("records who changed which kind of entry for whom, never names or phone numbers", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });
			const [erika] = await storedContacts(worker);
			await save(admin, worker, {
				emergencyContacts: [{ ...erika!, phoneNumber: "0171 2" }, MAX],
				privatePhoneNumber: null,
			});

			const entries = await auditOf();
			expect(
				entries.map((entry) => ({
					action: entry.action,
					by: entry.performed_by,
					target: [entry.entity_type, entry.entity_id, entry.employee_id],
					metadata: JSON.parse(entry.metadata ?? "null"),
				})),
			).toEqual([
				{
					action: "emergency_contacts.changed",
					by: worker.userId,
					target: ["employee", worker.employeeId, worker.employeeId],
					metadata: { added: 1, changed: 0, removed: 0 },
				},
				{
					action: "private_phone_number.changed",
					by: worker.userId,
					target: ["employee", worker.employeeId, worker.employeeId],
					metadata: { outcome: "added" },
				},
				{
					action: "emergency_contacts.changed",
					by: admin.userId,
					target: ["employee", worker.employeeId, worker.employeeId],
					metadata: { added: 1, changed: 1, removed: 0 },
				},
				{
					action: "private_phone_number.changed",
					by: admin.userId,
					target: ["employee", worker.employeeId, worker.employeeId],
					metadata: { outcome: "removed" },
				},
			]);
			const stored = JSON.stringify(entries);
			for (const value of [ERIKA.name, MAX.name, ERIKA.relationship, "0171", "030 1234567"]) {
				expect(stored).not.toContain(value);
			}
		});

		it("records nothing when a save changes nothing", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });
			const before = await auditOf();
			await save(admin, worker, {
				emergencyContacts: await storedContacts(worker),
				privatePhoneNumber: " 0171 1 ",
			});
			expect(await auditOf()).toEqual(before);
		});

		it("counts a removed contact", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA, MAX] });
			const [erika] = await storedContacts(worker);
			await save(worker, worker, { emergencyContacts: [erika!] });
			expect(JSON.parse((await auditOf()).at(-1)?.metadata ?? "null")).toEqual({
				added: 0,
				changed: 0,
				removed: 1,
			});
		});

		it("counts removing the first contact as one removal, not a change and a removal", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA, MAX] });
			const [, max] = await storedContacts(worker);
			await save(worker, worker, { emergencyContacts: [max!] });
			expect(JSON.parse((await auditOf()).at(-1)?.metadata ?? "null")).toEqual({
				added: 0,
				changed: 0,
				removed: 1,
			});
		});
	});

	describe("notice", () => {
		async function inbox(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				type: string;
				title: string;
				message: string;
				metadata: string | null;
				action_url: string | null;
			}>(
				`select type, title, message, metadata, action_url from notification
				 where user_id = $1 and organization_id = $2 order by created_at`,
				[employee.userId, organizationId],
			);
			return rows;
		}
		function emailsTo(employee: SeededEmployee) {
			return vi
				.mocked(sendEmail)
				.mock.calls.map(([message]) => message)
				.filter((message) => message.to === `${employee.userId}@lifecycle.test`);
		}

		it("tells the employee in-app and by email when someone else changed them, with no values", async () => {
			await save(admin, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });

			const [notice, ...others] = await inbox(worker);
			expect(others).toEqual([]);
			expect(notice).toMatchObject({
				type: "emergency_contacts_changed",
				title: "Your emergency contacts changed",
				message:
					"Your emergency contacts and private phone number were changed by someone else. You can see them in your profile. If you didn't expect this change, contact your HR team.",
				action_url: "/settings/profile",
			});
			expect(JSON.parse(notice?.metadata ?? "null")).toMatchObject({
				changed: "both",
				i18n: {
					titleKey: "common:notifications.content.emergencyContactsChanged.title",
					messageKey: "common:notifications.content.emergencyContactsChanged.message",
					params: { changed: "both" },
				},
			});
			await vi.waitFor(() => expect(emailsTo(worker)).toHaveLength(1));
			const sent = JSON.stringify([notice, emailsTo(worker)]);
			for (const value of [ERIKA.name, ERIKA.relationship, ERIKA.phoneNumber, "0171 1"]) {
				expect(sent).not.toContain(value);
			}
		});

		it("names only the kind of entry that changed", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });
			await save(admin, worker, {
				emergencyContacts: await storedContacts(worker),
				privatePhoneNumber: "0171 2",
			});
			await save(admin, worker, { emergencyContacts: [MAX], privatePhoneNumber: "0171 2" });

			expect((await inbox(worker)).map((notice) => notice.message)).toEqual([
				"Your private phone number was changed by someone else. You can see it in your profile. If you didn't expect this change, contact your HR team.",
				"Your emergency contacts were changed by someone else. You can see them in your profile. If you didn't expect this change, contact your HR team.",
			]);
		});

		it("tells nobody when the employee changed them, or when nothing changed", async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });
			await save(admin, worker, {
				emergencyContacts: await storedContacts(worker),
				privatePhoneNumber: "0171 1",
			});

			expect(await inbox(worker)).toEqual([]);
			expect(await inbox(admin)).toEqual([]);
			expect(emailsTo(worker)).toEqual([]);
		});

		it("tells a kiosk-only employee's managers in the app instead, with no values", async () => {
			const manager = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(
				`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
				 values ($1, $2, true, $3)`,
				[worker.employeeId, manager.employeeId, admin.userId],
			);
			await fixture.pool.query(`update "user" set email = $1 where id = $2`, [
				`kiosk-${worker.userId}@${RESERVED_EMAIL_DOMAIN}`,
				worker.userId,
			]);

			await expect(save(admin, worker, { emergencyContacts: [ERIKA] })).resolves.toEqual({
				changed: true,
				notified: true,
			});

			expect(await inbox(worker)).toEqual([]);
			const [notice, ...others] = await inbox(manager);
			expect(others).toEqual([]);
			expect(notice).toMatchObject({
				type: "emergency_contacts_changed",
				action_url: `/settings/employees/${worker.employeeId}`,
			});
			expect(notice?.title).toMatch(/: Your emergency contacts changed$/);
			expect(JSON.stringify(notice)).not.toContain(ERIKA.name);
			const { rows } = await fixture.pool.query(
				"select 1 from personal_details_changed_email where organization_id = $1",
				[organizationId],
			);
			expect(rows).toEqual([]);
		});

		it("records the notice with the change and emails it again after a failed delivery", async () => {
			vi.mocked(sendEmail).mockResolvedValueOnce({ success: false, error: "smtp_unreachable" });

			await expect(
				save(admin, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" }),
			).resolves.toEqual({ changed: true, notified: true });
			expect(await inbox(worker)).toHaveLength(1);
			expect(emailsTo(worker)).toHaveLength(1);

			// A failed delivery waits before it is tried again, then is sent once.
			await retryPersonalDetailsChangedEmails({ clock });
			expect(emailsTo(worker)).toHaveLength(1);
			const later = { nowInstant: () => parseInstant("2026-11-28T11:00:00Z") };
			await retryPersonalDetailsChangedEmails({ clock: later });
			await retryPersonalDetailsChangedEmails({ clock: later });

			const emails = emailsTo(worker);
			expect(emails).toHaveLength(2);
			expect(emails[1]?.subject).toBe("Your emergency contacts changed");
			expect(await inbox(worker)).toHaveLength(1);
			const { rows } = await fixture.pool.query<{ notice: unknown }>(
				"select notice from personal_details_changed_email where organization_id = $1",
				[organizationId],
			);
			const recorded = JSON.stringify([rows, emails]);
			for (const value of [ERIKA.name, ERIKA.relationship, ERIKA.phoneNumber, "0171 1"]) {
				expect(recorded).not.toContain(value);
			}
		});
	});

	describe("readers", () => {
		beforeEach(async () => {
			await save(worker, worker, { emergencyContacts: [ERIKA], privatePhoneNumber: "0171 1" });
		});

		async function expectReadOnly(reader: SeededEmployee) {
			const view = await read(reader, worker);
			expect(view?.viewer).toEqual({ own: false, mayChange: false });
			expect(contactsOf(view)).toEqual([ERIKA]);
			expect(view?.privatePhoneNumber).toBe("0171 1");
			await expect(save(reader, worker, { emergencyContacts: [] })).rejects.toMatchObject({
				code: "not_allowed",
			});
			expect(contactsOf(await read(worker, worker))).toEqual([ERIKA]);
		}

		it("lets a manager through a reporting line read them, but not change them", async () => {
			const manager = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(
				`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
				 values ($1, $2, false, $3)`,
				[worker.employeeId, manager.employeeId, admin.userId],
			);
			await expectReadOnly(manager);
		});

		it("lets the team lead of one of the employee's teams read them, but not change them", async () => {
			const lead = await fixture.seedEmployee({ organizationId });
			const ledTeam = await createTeam(lead);
			const otherTeam = await createTeam(null);
			await joinTeam(worker, otherTeam);
			await joinTeam(worker, ledTeam);
			await expectReadOnly(lead);
		});

		it("lets the team lead of the employee's primary team read them, with no team membership row", async () => {
			const lead = await fixture.seedEmployee({ organizationId });
			const primaryTeam = await createTeam(lead);
			// Invitation provisioning sets the primary team on the employee only.
			await fixture.pool.query("update employee set team_id = $1 where id = $2", [
				primaryTeam,
				worker.employeeId,
			]);
			await expectReadOnly(lead);
		});

		async function expectNothing(viewer: SeededEmployee) {
			expect(await read(viewer, worker)).toBeNull();
			await expect(save(viewer, worker, { emergencyContacts: [] })).rejects.toMatchObject({
				code: "not_found",
			});
			expect(contactsOf(await read(worker, worker))).toEqual([ERIKA]);
		}

		it("shows a payroll access holder covering the employee nothing", async () => {
			const holder = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(
				`insert into payroll_access_grant (id, organization_id, payroll_employee_id, scope, created_by, updated_at)
				 values (gen_random_uuid(), $1, $2, 'all', $3, now())`,
				[organizationId, holder.employeeId, admin.userId],
			);
			await expectNothing(holder);
		});

		it("shows other employees and a team mate nothing", async () => {
			const colleague = await fixture.seedEmployee({ organizationId });
			const team = await createTeam(null);
			await joinTeam(worker, team);
			await joinTeam(colleague, team);
			await expectNothing(colleague);
		});

		it("shows a workforce admin who neither manages nor leads the employee nothing", async () => {
			const workforceAdmin = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query("update employee set role = 'admin' where id = $1", [
				workforceAdmin.employeeId,
			]);
			await expectNothing(workforceAdmin);
		});

		it("shows another organization's admin nothing", async () => {
			const otherOrganizationId = await fixture.createOrganization();
			const otherAdmin = await fixture.seedEmployee({
				organizationId: otherOrganizationId,
				role: "admin",
			});
			expect(
				await readEmergencyContacts({
					organizationId: otherOrganizationId,
					actorUserId: otherAdmin.userId,
					employeeId: worker.employeeId,
				}),
			).toBeNull();
			await expect(
				saveEmergencyContacts({
					organizationId: otherOrganizationId,
					actorUserId: otherAdmin.userId,
					employeeId: worker.employeeId,
					revision: "",
					emergencyContacts: [],
				}),
			).rejects.toMatchObject({ code: "not_found" });
			// Nor through its own organization id: the admin is no member there.
			await expectNothing(otherAdmin);
		});

		it("shows a manager who has left nothing", async () => {
			const manager = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(
				`insert into employee_managers (employee_id, manager_id, is_primary, assigned_by)
				 values ($1, $2, false, $3)`,
				[worker.employeeId, manager.employeeId, admin.userId],
			);
			await fixture.pool.query("update employee set is_active = false where id = $1", [
				manager.employeeId,
			]);
			await expectNothing(manager);
		});

		async function createTeam(lead: SeededEmployee | null) {
			const { rows } = await fixture.pool.query<{ id: string }>(
				`insert into team (organization_id, name, primary_manager_id, updated_at)
				 values ($1, 'Team ' || gen_random_uuid(), $2, now()) returning id`,
				[organizationId, lead?.employeeId ?? null],
			);
			return rows[0]!.id;
		}

		async function joinTeam(member: SeededEmployee, teamId: string) {
			await fixture.pool.query(
				"insert into team_membership (organization_id, team_id, employee_id) values ($1, $2, $3)",
				[organizationId, teamId, member.employeeId],
			);
		}
	});
});
