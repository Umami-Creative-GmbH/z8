/**
 * The home address through the personal details module on PostgreSQL (#2108,
 * spec #2107): the third dated part, recorded, corrected and ended by deciders
 * from any valid-from like the bank account, seen in full by the employee and
 * deciders only, held by External Contractors too; the mandatory notice and the
 * audit never name the address.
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
import type { HomeAddressInput } from "./home-address";
import { changePersonalDetails, endPersonalDetails, readPersonalDetails } from "./personal-details";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);

const BERLIN: HomeAddressInput = {
	street: "Hauptstraße 12",
	additionalLine: "Hinterhaus",
	postalCode: "10115",
	city: "Berlin",
	country: "DE",
};
const STRASBOURG: HomeAddressInput = {
	street: "12 Rue du Dôme",
	postalCode: "67000",
	city: "Strasbourg",
	country: "fr",
};

/** What must never appear in a notification, an email or the audit log. */
const ADDRESS_VALUES = [
	"Hauptstraße",
	"Hinterhaus",
	"10115",
	"Berlin",
	"Rue du Dôme",
	"67000",
	"Strasbourg",
];

describe("home address", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;
	// 28 November 2026, 11:00 in Berlin.
	const clock = { nowInstant: () => parseInstant("2026-11-28T10:00:00Z") };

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

	function change(
		actor: SeededEmployee,
		target: SeededEmployee,
		validFrom: string,
		value: HomeAddressInput,
	) {
		return changePersonalDetails(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				part: "home_address",
				validFrom,
				value,
			},
			{ clock },
		);
	}

	function end(actor: SeededEmployee, target: SeededEmployee, validFrom: string) {
		return endPersonalDetails(
			{
				organizationId,
				actorUserId: actor.userId,
				employeeId: target.employeeId,
				part: "home_address",
				validFrom,
			},
			{ clock },
		);
	}

	function read(actor: SeededEmployee, target: SeededEmployee, on?: string) {
		return readPersonalDetails(
			{ organizationId, actorUserId: actor.userId, employeeId: target.employeeId, on },
			{ clock },
		);
	}

	const cityOn = (day: string) =>
		read(admin, worker, day).then((details) => details?.homeAddress.current?.value?.city ?? null);

	describe("recording", () => {
		it("records the whole address from a valid-from, trimmed, the country in upper case", async () => {
			await expect(
				change(admin, worker, "2026-11-01", { ...STRASBOURG, city: " Strasbourg " }),
			).resolves.toEqual({ replaced: false });

			expect((await read(admin, worker))?.homeAddress.current).toEqual({
				validFrom: "2026-11-01",
				value: {
					street: "12 Rue du Dôme",
					additionalLine: null,
					postalCode: "67000",
					city: "Strasbourg",
					country: "FR",
				},
			});
		});

		it("refuses a German postal code that isn't five digits, a missing city and an unknown country, storing nothing", async () => {
			await expect(
				change(admin, worker, "2026-11-01", { ...BERLIN, postalCode: "1011" }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { postalCode: "postal_code_format" } },
			});
			await expect(
				change(admin, worker, "not-a-day", { ...BERLIN, city: " ", country: "XX" }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: {
					fields: {
						city: "city_required",
						country: "country_unknown",
						validFrom: "valid_from_invalid",
					},
				},
			});
			expect((await read(admin, worker))?.homeAddress.history).toEqual([]);
		});
	});

	describe("history", () => {
		it("corrects the entry of the same valid-from and adds a later move", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await expect(
				change(admin, worker, "2026-01-01", { ...BERLIN, street: "Hauptstraße 14" }),
			).resolves.toEqual({ replaced: true });
			await expect(change(admin, worker, "2026-06-01", STRASBOURG)).resolves.toEqual({
				replaced: false,
			});

			expect(
				(await read(admin, worker))?.homeAddress.history.map((entry) => [
					entry.validFrom,
					entry.value?.street,
				]),
			).toEqual([
				["2026-06-01", "12 Rue du Dôme"],
				["2026-01-01", "Hauptstraße 14"],
			]);
		});

		it("reads back the address in force on any day, a past and a future move included", async () => {
			await change(admin, worker, "2025-01-01", BERLIN);
			await change(admin, worker, "2026-12-01", STRASBOURG);

			expect(await cityOn("2024-12-31")).toBeNull();
			expect(await cityOn("2026-11-30")).toBe("Berlin");
			expect(await cityOn("2026-12-01")).toBe("Strasbourg");
			expect((await read(admin, worker))?.homeAddress.current?.value?.city).toBe("Berlin");
		});

		it("moves the whole address at once: no old street with the new postal code", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await change(admin, worker, "2026-06-01", {
				postalCode: "80331",
				city: "München",
				country: "DE",
			});

			expect((await read(admin, worker, "2026-06-01"))?.homeAddress.current?.value).toEqual({
				street: null,
				additionalLine: null,
				postalCode: "80331",
				city: "München",
				country: "DE",
			});
		});

		it("keeps the home address apart from the bank account and health insurance", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);

			const details = await read(admin, worker);
			expect(details?.bankAccount.history).toEqual([]);
			expect(details?.healthInsurance?.history).toEqual([]);
			expect(details?.homeAddress.history).toHaveLength(1);
		});
	});

	describe("ending", () => {
		it("leaves no address in force from the end day, removes later moves and keeps the earlier history", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await change(admin, worker, "2027-01-01", STRASBOURG);

			await expect(end(admin, worker, "2026-12-01")).resolves.toEqual({ replaced: false });

			expect(await cityOn("2026-11-30")).toBe("Berlin");
			expect(await cityOn("2026-12-01")).toBeNull();
			expect(await cityOn("2027-02-01")).toBeNull();
			expect(
				(await read(admin, worker))?.homeAddress.history.map((entry) => [
					entry.validFrom,
					entry.value?.city ?? null,
				]),
			).toEqual([
				["2026-12-01", null],
				["2026-01-01", "Berlin"],
			]);
		});

		it("refuses an end when no address is on file", async () => {
			await expect(end(admin, worker, "2026-11-01")).rejects.toMatchObject({
				code: "nothing_to_end",
			});
			expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
		});
	});

	describe("who sees it", () => {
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
		async function scopedManagerOf(target: SeededEmployee) {
			const manager = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query("update employee set role = 'manager' where id = $1", [
				manager.employeeId,
			]);
			await fixture.pool.query(
				"insert into employee_managers (id, employee_id, manager_id, is_primary, assigned_by) values ($1, $2, $3, true, $4)",
				[randomUUID(), target.employeeId, manager.employeeId, admin.userId],
			);
			return manager;
		}
		async function workforceAdmin() {
			const workforce = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query("update employee set role = 'admin' where id = $1", [
				workforce.employeeId,
			]);
			return workforce;
		}
		async function personnelFileOfficer() {
			const officer = await fixture.seedEmployee({ organizationId });
			await fixture.pool.query(
				`insert into personnel_file_officer_grant (organization_id, officer_employee_id, scope, categories, created_by)
				 values ($1, $2, 'all', array['contract','payslip','certificate','sick_note','other'], $3)`,
				[organizationId, officer.employeeId, admin.userId],
			);
			return officer;
		}

		it("shows the employee their own address and history in full, without the right to change it", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await change(admin, worker, "2026-12-01", STRASBOURG);

			const own = await read(worker, worker);
			expect(own?.viewer).toMatchObject({ own: true, mayChange: false });
			expect(own?.homeAddress.current?.value).toMatchObject({ street: "Hauptstraße 12" });
			expect(own?.homeAddress.history).toHaveLength(2);
			await expect(change(worker, worker, "2026-12-01", BERLIN)).rejects.toMatchObject({
				code: "own_details",
			});
			await expect(end(worker, worker, "2026-12-01")).rejects.toMatchObject({
				code: "own_details",
			});
		});

		it("lets a payroll access holder covering the employee see it in full and change it", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			const holder = await payrollHolder(worker);

			expect((await read(holder, worker))?.homeAddress.current?.value?.street).toBe(
				"Hauptstraße 12",
			);
			await expect(change(holder, worker, "2026-12-01", STRASBOURG)).resolves.toEqual({
				replaced: false,
			});
			await expect(end(holder, worker, "2027-01-01")).resolves.toEqual({ replaced: false });
		});

		it.each([
			["a scoped manager of the employee", () => scopedManagerOf(worker)],
			["a workforce admin", workforceAdmin],
			["a personnel file officer for everyone", personnelFileOfficer],
			["a payroll access holder not covering the employee", () => payrollHolder(null)],
			["a colleague", () => fixture.seedEmployee({ organizationId })],
		])("%s sees nothing and changes nothing", async (_who, seed) => {
			await change(admin, worker, "2026-01-01", BERLIN);
			const viewer = await seed();

			expect(await read(viewer, worker)).toBeNull();
			await expect(change(viewer, worker, "2026-12-01", STRASBOURG)).rejects.toMatchObject({
				code: "not_found",
			});
			await expect(end(viewer, worker, "2026-12-01")).rejects.toMatchObject({
				code: "not_found",
			});
			expect((await read(admin, worker))?.homeAddress.history).toHaveLength(1);
		});

		it("another organization's admin sees and changes nothing", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			const otherOrganizationId = await fixture.createOrganization();
			const otherAdmin = await fixture.seedEmployee({
				organizationId: otherOrganizationId,
				role: "admin",
			});

			for (const scope of [organizationId, otherOrganizationId]) {
				expect(
					await readPersonalDetails(
						{
							organizationId: scope,
							actorUserId: otherAdmin.userId,
							employeeId: worker.employeeId,
						},
						{ clock },
					),
				).toBeNull();
			}
			await expect(
				changePersonalDetails(
					{
						organizationId: otherOrganizationId,
						actorUserId: otherAdmin.userId,
						employeeId: worker.employeeId,
						part: "home_address",
						validFrom: "2026-12-01",
						value: STRASBOURG,
					},
					{ clock },
				),
			).rejects.toMatchObject({ code: "not_found" });
			expect((await read(admin, worker))?.homeAddress.history).toHaveLength(1);
		});
	});

	it("records, shows and ends an External Contractor's home address", async () => {
		const contractor = await fixture.seedEmployee({ organizationId, engagementKind: "contractor" });

		await change(admin, contractor, "2026-01-01", STRASBOURG);
		expect((await read(contractor, contractor))?.homeAddress.current?.value?.city).toBe(
			"Strasbourg",
		);
		await expect(end(admin, contractor, "2026-12-01")).resolves.toEqual({ replaced: false });
	});

	describe("the notice and the audit", () => {
		async function noticesOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				type: string;
				title: string;
				message: string;
				metadata: string;
				action_url: string;
			}>(
				"select type, title, message, metadata, action_url from notification where user_id = $1 and organization_id = $2 order by created_at",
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
		async function auditOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				action: string;
				performed_by: string;
				metadata: string | null;
				changes: string | null;
			}>(
				"select action, performed_by, metadata, changes from audit_log where organization_id = $1 and employee_id = $2",
				[organizationId, employee.employeeId],
			);
			return rows;
		}

		it("tells the employee in-app and by email that their address changed from a date, never the address", async () => {
			await change(admin, worker, "2026-12-01", BERLIN);

			const notices = await noticesOf(worker);
			expect(notices).toHaveLength(1);
			expect(notices[0]).toMatchObject({
				type: "personal_details_changed",
				action_url: "/settings/profile",
			});
			expect(JSON.parse(notices[0]?.metadata ?? "{}")).toMatchObject({
				part: "home_address",
				outcome: "changed",
				i18n: {
					messageKey: "common:notifications.content.personalDetailsChanged.homeAddressChanged",
					params: { validFrom: { kind: "plainDate", date: "2026-12-01" } },
				},
			});
			expect(notices[0]?.message).toMatch(/home address/i);
			expect(emailsTo(worker)).toHaveLength(1);
			const text = JSON.stringify([notices, emailsTo(worker)]);
			for (const value of ADDRESS_VALUES) expect(text).not.toContain(value);
		});

		it("tells the employee about an end in its own words", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await end(admin, worker, "2026-12-01");

			const ended = (await noticesOf(worker)).find(
				(notice) => JSON.parse(notice.metadata).outcome === "ended",
			);
			expect(JSON.parse(ended?.metadata ?? "{}")).toMatchObject({
				part: "home_address",
				i18n: {
					messageKey: "common:notifications.content.personalDetailsChanged.homeAddressEnded",
				},
			});
			expect(emailsTo(worker)).toHaveLength(2);
			const text = JSON.stringify([await noticesOf(worker), emailsTo(worker)]);
			for (const value of ADDRESS_VALUES) expect(text).not.toContain(value);
		});

		it("records changes and ends with actor, part and day, never an address field", async () => {
			await change(admin, worker, "2026-01-01", BERLIN);
			await change(admin, worker, "2026-01-01", STRASBOURG);
			await end(admin, worker, "2026-12-01");

			const entries = (await auditOf(worker)).map((entry) => ({
				...entry,
				metadata: JSON.parse(entry.metadata ?? "{}"),
			}));
			expect(entries).toEqual(
				expect.arrayContaining([
					{
						action: "personal_details.changed",
						performed_by: admin.userId,
						metadata: { part: "home_address", validFrom: "2026-01-01", correction: false },
						changes: null,
					},
					expect.objectContaining({
						metadata: { part: "home_address", validFrom: "2026-01-01", correction: true },
					}),
					expect.objectContaining({
						action: "personal_details.ended",
						metadata: {
							part: "home_address",
							validFrom: "2026-12-01",
							correction: false,
							superseded: 0,
						},
					}),
				]),
			);
			const text = JSON.stringify(entries);
			for (const value of [...ADDRESS_VALUES, '"FR"', '"DE"']) expect(text).not.toContain(value);
		});
	});

	describe("the table", () => {
		it("refuses an address without a postal code, city or country, and a malformed country", async () => {
			for (const [postalCode, city, country] of [
				[null, "Berlin", "DE"],
				["10115", null, "DE"],
				["10115", "Berlin", null],
				["10115", "Berlin", "de"],
			]) {
				await expect(
					fixture.pool.query(
						`insert into employee_home_address
						 (organization_id, employee_id, valid_from, street, postal_code, city, country)
						 values ($1, $2, '2026-12-01', 'Hauptstraße 12', $3, $4, $5)`,
						[organizationId, worker.employeeId, postalCode, city, country],
					),
				).rejects.toMatchObject({ code: "23514" });
			}
		});
	});
});
