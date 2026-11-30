/**
 * Home address change requests on PostgreSQL (#2108, spec #2107): an employee
 * requests a move from today or later, decided exactly as a bank account
 * request is; External Contractors may request one too. The inbox card shows
 * the current and the asked address in full; nothing else names it.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/organization/personal-details
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_INBOX_READS } from "@/lib/approvals/inbox/canonical-inbox-reads";
import { approveApprovalInboxItem } from "@/lib/approvals/inbox/decision-service";
import {
	getApprovalInboxDetail,
	getApprovalInboxListFromSources,
} from "@/lib/approvals/inbox/read-service";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { getSelfServiceRequests } from "@/lib/self-service-requests/get-self-service-requests";
import type { HomeAddressInput } from "./home-address";
import {
	changePersonalDetails,
	decidePersonalDetailsRequest,
	listOwnPersonalDetailsRequests,
	readPersonalDetails,
	requestPersonalDetailsChange,
	withdrawPersonalDetailsRequest,
} from "./personal-details";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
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
	country: "FR",
};
const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };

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

describe("home address change requests", () => {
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

	function request(
		requester: SeededEmployee,
		validFrom: string,
		value: HomeAddressInput,
		reason?: string | null,
	) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "home_address",
				validFrom,
				value,
				reason,
			},
			{ clock },
		);
	}

	function requestBankAccount(requester: SeededEmployee, validFrom: string) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "bank_account",
				validFrom,
				value: ERIKA,
			},
			{ clock },
		);
	}

	function requestHealthInsurance(requester: SeededEmployee, validFrom: string) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "health_insurance",
				validFrom,
				value: { kind: "private", insurerName: "Allianz Private" },
			},
			{ clock },
		);
	}

	function withdraw(requester: SeededEmployee, requestId: string) {
		return withdrawPersonalDetailsRequest(
			{ organizationId, actorUserId: requester.userId, requestId },
			{ clock },
		);
	}

	function ownRequests(employee: SeededEmployee) {
		return listOwnPersonalDetailsRequests(
			{ organizationId, actorUserId: employee.userId },
			{ clock },
		);
	}

	function record(target: SeededEmployee, validFrom: string, value: HomeAddressInput) {
		return changePersonalDetails(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: target.employeeId,
				part: "home_address",
				validFrom,
				value,
			},
			{ clock },
		);
	}

	function decide(
		decider: SeededEmployee,
		requestId: string,
		decision: "approve" | "reject",
		reason?: string,
	) {
		return decidePersonalDetailsRequest(
			{ organizationId, actorUserId: decider.userId, requestId, decision, reason },
			{ clock },
		);
	}

	async function homeAddressHistory(employee: SeededEmployee) {
		const details = await readPersonalDetails(
			{ organizationId, actorUserId: employee.userId, employeeId: employee.employeeId },
			{ clock },
		);
		return details?.homeAddress.history ?? null;
	}

	it("applies the whole requested address from the requested day once an org admin approves it", async () => {
		await record(worker, "2026-01-01", BERLIN);
		const { requestId, status } = await request(worker, "2026-12-01", STRASBOURG, "Moving");
		expect(status).toBe("open");

		await expect(decide(admin, requestId, "approve")).resolves.toEqual({ status: "approved" });

		expect(await homeAddressHistory(worker)).toEqual([
			{
				validFrom: "2026-12-01",
				value: {
					street: "12 Rue du Dôme",
					additionalLine: null,
					postalCode: "67000",
					city: "Strasbourg",
					country: "FR",
				},
			},
			expect.objectContaining({ validFrom: "2026-01-01" }),
		]);
	});

	describe("requesting", () => {
		it("takes a valid-from of today or later in the organization's timezone, never an earlier day", async () => {
			await expect(request(worker, "2026-11-27", STRASBOURG)).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { validFrom: "valid_from_past" } },
			});
			await expect(request(worker, "2026-11-28", STRASBOURG)).resolves.toMatchObject({
				status: "open",
			});
		});

		it("refuses an invalid address, storing nothing", async () => {
			await expect(
				request(worker, "2026-12-01", { ...BERLIN, postalCode: "1O115", city: " " }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { postalCode: "postal_code_format", city: "city_required" } },
			});
			expect(await ownRequests(worker)).toEqual([]);
		});

		it("shows the employee the asked address in full in their own requests", async () => {
			await request(worker, "2026-12-01", { ...STRASBOURG, city: " Strasbourg " }, "Moving");

			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					part: "home_address",
					status: "open",
					validFrom: "2026-12-01",
					reason: "Moving",
					proposed: {
						street: "12 Rue du Dôme",
						additionalLine: null,
						postalCode: "67000",
						city: "Strasbourg",
						country: "FR",
					},
				}),
			]);
		});

		it("allows one open home address request at a time, next to open bank account and health insurance requests", async () => {
			const bank = await requestBankAccount(worker, "2026-12-01");
			const insurance = await requestHealthInsurance(worker, "2026-12-01");
			const first = await request(worker, "2026-12-01", STRASBOURG);
			expect([bank.status, insurance.status, first.status]).toEqual(["open", "open", "open"]);

			await expect(request(worker, "2027-01-01", BERLIN)).rejects.toMatchObject({
				code: "request_open",
			});
			await withdraw(worker, first.requestId);
			await expect(request(worker, "2027-01-01", BERLIN)).resolves.toMatchObject({
				status: "open",
			});
			expect((await ownRequests(worker)).map((own) => [own.part, own.status]).toSorted()).toEqual([
				["bank_account", "open"],
				["health_insurance", "open"],
				["home_address", "open"],
				["home_address", "withdrawn"],
			]);
		});

		it("takes an External Contractor's request and applies it", async () => {
			const contractor = await fixture.seedEmployee({
				organizationId,
				engagementKind: "contractor",
			});

			const { requestId } = await request(contractor, "2026-12-01", STRASBOURG);
			await decide(admin, requestId, "approve");

			expect((await homeAddressHistory(contractor))?.map((entry) => entry.value?.city)).toEqual([
				"Strasbourg",
			]);
		});
	});

	async function payrollHolder(covered: SeededEmployee) {
		const holder = await fixture.seedEmployee({ organizationId });
		const grantId = randomUUID();
		await fixture.pool.query(
			`insert into payroll_access_grant (id, organization_id, payroll_employee_id, scope, created_by, updated_at)
			 values ($1, $2, $3, 'specific', $4, now())`,
			[grantId, organizationId, holder.employeeId, admin.userId],
		);
		await fixture.pool.query(
			"insert into payroll_access_employee (organization_id, grant_id, employee_id, created_by) values ($1, $2, $3, $4)",
			[organizationId, grantId, covered.employeeId, admin.userId],
		);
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

	function emailsTo(employee: SeededEmployee) {
		return vi
			.mocked(sendEmail)
			.mock.calls.map(([message]) => message)
			.filter((message) => message.to === `${employee.userId}@lifecycle.test`);
	}

	async function notificationsOf(employee: SeededEmployee) {
		const { rows } = await fixture.pool.query<{ type: string; title: string; message: string }>(
			`select type, title, message from notification
			 where user_id = $1 and organization_id = $2 order by type`,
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
			 order by timestamp, action desc`,
			[organizationId, employee.employeeId],
		);
		return rows.map((row) => ({
			action: row.action,
			performedBy: row.performed_by,
			changes: row.changes,
			metadata: row.metadata ? JSON.parse(row.metadata) : null,
		}));
	}

	describe("deciding", () => {
		it("lets a payroll access holder covering the employee decide, never their manager or the employee", async () => {
			const holder = await payrollHolder(worker);
			const manager = await scopedManagerOf(worker);
			const { requestId } = await request(worker, "2026-12-01", STRASBOURG);

			await expect(decide(manager, requestId, "approve")).rejects.toMatchObject({
				code: "not_found",
			});
			await expect(decide(worker, requestId, "approve")).rejects.toMatchObject({
				code: "own_details",
			});
			await expect(decide(holder, requestId, "approve")).resolves.toEqual({
				status: "approved",
			});
			expect(await homeAddressHistory(worker)).toHaveLength(1);
		});

		it("rejects only with a reason and keeps the address as it was", async () => {
			await record(worker, "2026-01-01", BERLIN);
			const { requestId } = await request(worker, "2026-12-01", STRASBOURG);
			await expect(decide(admin, requestId, "reject")).rejects.toMatchObject({
				code: "reason_required",
			});

			await decide(admin, requestId, "reject", "Send your registration certificate");

			expect((await homeAddressHistory(worker))?.map((entry) => entry.value?.city)).toEqual([
				"Berlin",
			]);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					status: "rejected",
					decisionReason: "Send your registration certificate",
				}),
			]);
		});

		it("sends an org admin's own request to another org admin, and approves it at once when no one else may decide", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const routed = await request(admin, "2026-12-01", STRASBOURG);
			expect(routed.status).toBe("open");
			await decide(otherAdmin, routed.requestId, "approve");

			organizationId = await fixture.createOrganization();
			const sole = await fixture.seedEmployee({ organizationId, role: "admin" });
			const { requestId, status } = await request(sole, "2026-12-01", BERLIN);

			expect(status).toBe("approved");
			expect((await homeAddressHistory(sole))?.map((entry) => entry.value?.city)).toEqual([
				"Berlin",
			]);
			expect((await auditOf(sole)).map((entry) => [entry.action, entry.metadata])).toEqual([
				[
					"personal_details.request_submitted",
					{ part: "home_address", validFrom: "2026-12-01", requestId },
				],
				[
					"personal_details.request_approved",
					{
						part: "home_address",
						validFrom: "2026-12-01",
						requestId,
						selfApproved: true,
						correction: false,
					},
				],
			]);
			expect((await notificationsOf(sole)).map((row) => row.type)).toEqual([
				"personal_details_changed",
			]);
			expect(emailsTo(sole)).toHaveLength(1);
		});
	});

	describe("the employee is told", () => {
		it("in-app and by email when an approved request changes their home address, naming no address", async () => {
			const { requestId } = await request(worker, "2026-12-01", BERLIN);
			await decide(admin, requestId, "approve");

			const rows = await notificationsOf(worker);
			expect(rows.map((row) => row.type)).toEqual([
				"approval_request_approved",
				"personal_details_changed",
			]);
			expect(rows[0]?.title).toBe("Home address change approved");
			expect(rows[1]?.message).toMatch(/home address/i);
			expect(emailsTo(worker)).toHaveLength(1);
			const text = JSON.stringify([rows, emailsTo(worker)]);
			for (const value of ADDRESS_VALUES) expect(text).not.toContain(value);
		});

		it("while deciders hear of a new home address request without its values", async () => {
			await request(worker, "2026-12-01", BERLIN, "Moving in with my partner");

			const rows = await notificationsOf(admin);
			expect(rows.map((row) => [row.type, row.title])).toEqual([
				["approval_request_submitted", "Home address change awaiting approval"],
			]);
			const text = JSON.stringify(rows);
			for (const value of [...ADDRESS_VALUES, "partner"]) expect(text).not.toContain(value);
		});
	});

	it("audits submitted, withdrawn, approved and rejected by part and valid-from, never an address field or a reason", async () => {
		const withdrawn = await request(worker, "2026-12-01", BERLIN, "Moving");
		await withdraw(worker, withdrawn.requestId);
		const approved = await request(worker, "2026-12-01", BERLIN);
		await decide(admin, approved.requestId, "approve");
		const rejected = await request(worker, "2027-01-01", STRASBOURG);
		await decide(admin, rejected.requestId, "reject", "Send your registration certificate");

		const entries = await auditOf(worker);
		expect(entries.map((entry) => [entry.action, entry.performedBy, entry.metadata?.part])).toEqual(
			[
				["personal_details.request_submitted", worker.userId, "home_address"],
				["personal_details.request_withdrawn", worker.userId, "home_address"],
				["personal_details.request_submitted", worker.userId, "home_address"],
				["personal_details.request_approved", admin.userId, "home_address"],
				["personal_details.request_submitted", worker.userId, "home_address"],
				["personal_details.request_rejected", admin.userId, "home_address"],
			],
		);
		expect(entries.every((entry) => entry.changes === null)).toBe(true);
		const text = JSON.stringify(entries);
		for (const value of [...ADDRESS_VALUES, "Moving", "certificate"]) {
			expect(text).not.toContain(value);
		}
	});

	describe("the approval inbox", () => {
		async function inboxOf(viewer: SeededEmployee) {
			const list = await getApprovalInboxListFromSources({
				sources: [],
				params: { approverId: viewer.employeeId, organizationId },
				canonicalReads: CANONICAL_INBOX_READS,
				now: new Date("2026-11-28T10:00:00Z"),
			});
			return list.items.filter((item) => item.type === "personal_details_change_request");
		}

		async function shownTo(viewer: SeededEmployee, title = "Home address change") {
			const item = (await inboxOf(viewer)).find((candidate) => candidate.summary.title === title);
			if (!item) throw new Error("Missing inbox item");
			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: viewer.employeeId,
			});
			return { item, text: JSON.stringify([item, detail]) };
		}

		it("shows the current and the requested address in full with the valid-from, next to a bank account request", async () => {
			await record(worker, "2026-01-01", BERLIN);
			await requestBankAccount(worker, "2026-12-01");
			await request(worker, "2026-12-01", STRASBOURG, "Moving to France");

			expect((await inboxOf(admin)).map((item) => item.summary.title).toSorted()).toEqual([
				"Bank account change",
				"Home address change",
			]);
			const { item, text } = await shownTo(admin);
			for (const value of [
				"Hauptstraße 12",
				"Hinterhaus",
				"10115",
				"Berlin",
				"12 Rue du Dôme",
				"67000",
				"Strasbourg",
				"FR",
				"Moving to France",
			]) {
				expect(text).toContain(value);
			}
			expect(text).toContain('"date":"2026-12-01"');
			expect(item.capabilities).toMatchObject({ canApprove: true, canReject: true });
		});

		it("shows as current the address the approval would replace, and none when none is on file", async () => {
			await request(worker, "2027-01-01", STRASBOURG);
			expect((await shownTo(admin)).text).toContain("No home address on file");

			await record(worker, "2026-01-01", BERLIN);
			// Already recorded for after today, before the requested day.
			await record(worker, "2026-12-15", { postalCode: "80331", city: "München", country: "DE" });
			const { text } = await shownTo(admin);
			expect(text).toContain("München");
			expect(text).not.toContain("Hauptstraße");
		});

		it("is not shown to the employee's manager", async () => {
			const manager = await scopedManagerOf(worker);
			await request(worker, "2026-12-01", STRASBOURG);

			expect(await inboxOf(manager)).toEqual([]);
		});

		it("decides from the inbox: approval applies the requested address", async () => {
			const { requestId } = await request(worker, "2026-12-01", STRASBOURG);
			const { item } = await shownTo(admin);

			await approveApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: admin.employeeId,
			});

			expect((await ownRequests(worker)).find((own) => own.id === requestId)?.status).toBe(
				"approved",
			);
			expect((await homeAddressHistory(worker))?.map((entry) => entry.value?.city)).toEqual([
				"Strasbourg",
			]);
		});
	});

	it("lists the employee's home address requests in My requests by part, without values", async () => {
		const open = await request(worker, "2027-01-01", STRASBOURG);
		const bank = await requestBankAccount(worker, "2026-12-01");

		const mine = await getSelfServiceRequests({
			employeeId: worker.employeeId,
			organizationId,
			userId: worker.userId,
			sources: ["personal_details_change"],
			timeZone: "Europe/Berlin",
		});

		expect(mine.sourceErrors).toEqual([]);
		expect(mine.items.map((item) => [item.sourceId, item.status, item.details]).toSorted()).toEqual(
			[
				[
					open.requestId,
					"pending",
					{ kind: "personal_details_change", part: "home_address", validFrom: "2027-01-01" },
				],
				[
					bank.requestId,
					"pending",
					{ kind: "personal_details_change", part: "bank_account", validFrom: "2026-12-01" },
				],
			].toSorted(),
		);
		expect(mine.items.find((item) => item.sourceId === open.requestId)?.title).toBe(
			"Home address change request",
		);
		expect(JSON.stringify(mine)).not.toContain("Strasbourg");

		const searched = await getSelfServiceRequests({
			employeeId: worker.employeeId,
			organizationId,
			userId: worker.userId,
			sources: ["personal_details_change"],
			filters: { search: "home address" },
			timeZone: "Europe/Berlin",
		});
		expect(searched.items.map((item) => item.sourceId)).toEqual([open.requestId]);
	});
});
