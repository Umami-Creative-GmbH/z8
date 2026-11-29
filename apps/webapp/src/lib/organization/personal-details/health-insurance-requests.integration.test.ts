/**
 * Health insurance change requests on PostgreSQL (#2073, spec #2068): an
 * employee requests a change to their own health insurance (statutory picked or
 * typed, private named) from today or later, decided exactly as a bank account
 * request is. External Contractors have no health insurance to request.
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
import { getSelfServiceRequests } from "@/lib/self-service-requests/get-self-service-requests";
import { sendEmail } from "@/lib/email/email-service";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import type { HealthInsuranceInput, StatutoryInsurerList } from "./health-insurance";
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

/** Read off the bundled list (GKV-Spitzenverband Stammdatendatei, 2026-11-26). */
const TK = { name: "Techniker Krankenkasse", betriebsnummer: "15027365" };
const BARMER = { name: "BARMER", betriebsnummer: "42938966" };
/** Merged into SBK on 1 January 2026: off the list for new picks. */
const BKK_VORALB = "97352653";
const PICK_TK: HealthInsuranceInput = { kind: "statutory", betriebsnummer: TK.betriebsnummer };
const PICK_BARMER: HealthInsuranceInput = {
	kind: "statutory",
	betriebsnummer: BARMER.betriebsnummer,
};
const PRIVATE: HealthInsuranceInput = { kind: "private", insurerName: "Allianz Private" };
const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };

describe("health insurance change requests", () => {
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
		value: HealthInsuranceInput,
		reason?: string | null,
		statutoryInsurers?: StatutoryInsurerList,
	) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "health_insurance",
				validFrom,
				value,
				reason,
			},
			{ clock, statutoryInsurers },
		);
	}

	function requestBankAccount(requester: SeededEmployee, validFrom: string, reason?: string) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "bank_account",
				validFrom,
				value: ERIKA,
				reason,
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

	function record(target: SeededEmployee, validFrom: string, value: HealthInsuranceInput) {
		return changePersonalDetails(
			{
				organizationId,
				actorUserId: admin.userId,
				employeeId: target.employeeId,
				part: "health_insurance",
				validFrom,
				value,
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

	async function healthInsuranceHistory(employee: SeededEmployee) {
		const details = await readPersonalDetails(
			{ organizationId, actorUserId: employee.userId, employeeId: employee.employeeId },
			{ clock },
		);
		return details?.healthInsurance?.history ?? null;
	}

	it("applies the requested statutory insurer, as picked, from the requested day once an org admin approves it", async () => {
		const { requestId, status } = await request(worker, "2026-12-01", PICK_TK, "Switched to TK");
		expect(status).toBe("open");
		expect(await healthInsuranceHistory(worker)).toEqual([]);

		await expect(decide(admin, requestId, "approve")).resolves.toEqual({ status: "approved" });

		expect(await healthInsuranceHistory(worker)).toEqual([
			{
				validFrom: "2026-12-01",
				value: { kind: "statutory", insurerName: TK.name, betriebsnummer: TK.betriebsnummer },
			},
		]);
	});

	describe("requesting", () => {
		it("takes a valid-from of today or later in the organization's timezone, never an earlier day", async () => {
			await expect(request(worker, "2026-11-27", PICK_TK)).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { validFrom: "valid_from_past" } },
			});
			await expect(request(worker, "2026-11-28", PICK_TK)).resolves.toMatchObject({
				status: "open",
			});
		});

		it("takes a statutory insurer typed by name and a private insurer named, trimmed", async () => {
			const colleague = await fixture.seedEmployee({ organizationId });
			await request(worker, "2026-12-01", { kind: "statutory", insurerName: " Neue Kasse " });
			await request(colleague, "2026-12-01", PRIVATE);

			expect((await ownRequests(worker)).map((own) => own.proposed)).toEqual([
				{ kind: "statutory", insurerName: "Neue Kasse", betriebsnummer: null },
			]);
			expect((await ownRequests(colleague)).map((own) => own.proposed)).toEqual([
				{ kind: "private", insurerName: "Allianz Private", betriebsnummer: null },
			]);
		});

		it("refuses an insurer that has left the list, an unknown one and a missing name, storing nothing", async () => {
			await expect(
				request(worker, "2026-12-01", { kind: "statutory", betriebsnummer: BKK_VORALB }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { betriebsnummer: "insurer_removed" } },
			});
			await expect(
				request(worker, "2026-12-01", { kind: "statutory", betriebsnummer: "12345678" }),
			).rejects.toMatchObject({ details: { fields: { betriebsnummer: "insurer_unknown" } } });
			await expect(
				request(worker, "2026-12-01", { kind: "private", insurerName: "  " }),
			).rejects.toMatchObject({ details: { fields: { insurerName: "insurer_name_required" } } });
			expect(await ownRequests(worker)).toEqual([]);
		});

		it("applies the insurer as it was picked, even when the list changes before the decision", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_BARMER);
			// BARMER leaves the list while the request is open.
			const later: StatutoryInsurerList = {
				source: "test",
				asOf: "2026-11-29",
				insurers: [{ ...BARMER, removedOn: "2026-11-29" }],
			};
			await expect(request(admin, "2026-12-01", PICK_BARMER, null, later)).rejects.toMatchObject({
				details: { fields: { betriebsnummer: "insurer_removed" } },
			});

			await decide(admin, requestId, "approve");

			expect(await healthInsuranceHistory(worker)).toEqual([
				{
					validFrom: "2026-12-01",
					value: {
						kind: "statutory",
						insurerName: BARMER.name,
						betriebsnummer: BARMER.betriebsnummer,
					},
				},
			]);
		});

		it("allows one open health insurance request at a time, next to an open bank account request", async () => {
			const bank = await requestBankAccount(worker, "2026-12-01");
			const first = await request(worker, "2026-12-01", PICK_TK);
			expect([bank.status, first.status]).toEqual(["open", "open"]);

			await expect(request(worker, "2027-01-01", PICK_BARMER)).rejects.toMatchObject({
				code: "request_open",
			});
			await withdraw(worker, first.requestId);
			await expect(request(worker, "2027-01-01", PICK_BARMER)).resolves.toMatchObject({
				status: "open",
			});
			expect((await ownRequests(worker)).map((own) => [own.part, own.status]).toSorted()).toEqual([
				["bank_account", "open"],
				["health_insurance", "open"],
				["health_insurance", "withdrawn"],
			]);
		});

		it("decides both parts independently: one approved, the other rejected", async () => {
			const bank = await requestBankAccount(worker, "2026-12-01");
			const insurance = await request(worker, "2026-12-01", PICK_TK);

			await decide(admin, insurance.requestId, "approve");
			await decide(admin, bank.requestId, "reject", "Wrong holder");

			const details = await readPersonalDetails(
				{ organizationId, actorUserId: worker.userId, employeeId: worker.employeeId },
				{ clock },
			);
			expect(details?.bankAccount.history).toEqual([]);
			expect(await healthInsuranceHistory(worker)).toHaveLength(1);
		});

		it("refuses an External Contractor, who has no health insurance, and still takes their bank account request", async () => {
			const contractor = await fixture.seedEmployee({
				organizationId,
				engagementKind: "contractor",
			});

			await expect(request(contractor, "2026-12-01", PICK_TK)).rejects.toMatchObject({
				code: "external_contractor",
			});
			await expect(requestBankAccount(contractor, "2026-12-01")).resolves.toMatchObject({
				status: "open",
			});
			expect((await ownRequests(contractor)).map((own) => own.part)).toEqual(["bank_account"]);
		});
	});

	describe("when the employee becomes an External Contractor while a request is open", () => {
		it("refuses to approve it, applies nothing and tells no one of a change, but lets a decider reject it", async () => {
			await record(worker, "2026-01-01", PICK_BARMER);
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			await convert(worker, "contractor", "2026-11-28");
			vi.mocked(sendEmail).mockClear();

			await expect(decide(admin, requestId, "approve")).rejects.toMatchObject({
				code: "external_contractor",
			});
			expect((await ownRequests(worker)).map((own) => own.status)).toEqual(["open"]);
			// The hidden history is untouched: it is back as it was once they are an employee again.
			await convert(worker, "employee", "2026-11-29");
			expect(await healthInsuranceHistory(worker)).toEqual([
				{
					validFrom: "2026-01-01",
					value: {
						kind: "statutory",
						insurerName: BARMER.name,
						betriebsnummer: BARMER.betriebsnummer,
					},
				},
			]);
			await convert(worker, "contractor", "2026-11-30");
			expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();

			await expect(
				decide(admin, requestId, "reject", "You are an External Contractor now"),
			).resolves.toEqual({ status: "rejected" });
		});

		it("still lets the employee withdraw it", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			await convert(worker, "contractor", "2026-11-28");

			await expect(withdraw(worker, requestId)).resolves.toEqual({ status: "withdrawn" });
		});

		it("hides the asked insurer and the note from the employee's own requests until they are an employee again", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK, "Switched to TK");
			const bank = await requestBankAccount(worker, "2026-12-01", "New salary account");
			await convert(worker, "contractor", "2026-11-28");

			const mine = await ownRequests(worker);
			const text = JSON.stringify(mine);
			for (const value of [TK.name, TK.betriebsnummer, "statutory", "Switched"]) {
				expect(text).not.toContain(value);
			}
			expect(mine.find((own) => own.id === requestId)).toMatchObject({
				part: "health_insurance",
				status: "open",
				validFrom: "2026-12-01",
				reason: null,
				proposed: null,
			});
			// The bank account request is not touched.
			expect(text).toContain(ERIKA.accountHolder);
			expect(mine.find((own) => own.id === bank.requestId)).toMatchObject({
				part: "bank_account",
				reason: "New salary account",
			});
			await expect(withdraw(worker, requestId)).resolves.toEqual({ status: "withdrawn" });

			await convert(worker, "employee", "2026-11-29");
			expect((await ownRequests(worker)).find((own) => own.id === requestId)).toMatchObject({
				reason: "Switched to TK",
				proposed: { kind: "statutory", insurerName: TK.name, betriebsnummer: TK.betriebsnummer },
			});
		});

		it("hides the decision reason while they are one, in their own list and My requests", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			const reason = "Your TK membership number 123456 is wrong";
			await decide(admin, requestId, "reject", reason);

			async function decisionReasons() {
				const own = (await ownRequests(worker)).find((candidate) => candidate.id === requestId);
				const mine = await getSelfServiceRequests({
					employeeId: worker.employeeId,
					organizationId,
					userId: worker.userId,
					sources: ["personal_details_change"],
					timeZone: "Europe/Berlin",
				});
				const listed = mine.items.find((item) => item.sourceId === requestId);
				return { own: own?.decisionReason, listed: listed?.decisionReason };
			}

			expect(await decisionReasons()).toEqual({ own: reason, listed: reason });

			await convert(worker, "contractor", "2026-11-28");
			expect(await decisionReasons()).toEqual({ own: null, listed: null });

			await convert(worker, "employee", "2026-11-29");
			expect(await decisionReasons()).toEqual({ own: reason, listed: reason });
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

	/** What must never appear in a notification, an email or the audit log. */
	const INSURER_VALUES = [TK.name, TK.betriebsnummer, BARMER.name, BARMER.betriebsnummer];

	describe("deciding", () => {
		it("lets a payroll access holder covering the employee decide, never their manager or the employee", async () => {
			const holder = await payrollHolder(worker);
			const manager = await scopedManagerOf(worker);
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);

			await expect(decide(manager, requestId, "approve")).rejects.toMatchObject({
				code: "not_found",
			});
			await expect(decide(worker, requestId, "approve")).rejects.toMatchObject({
				code: "own_details",
			});
			await expect(decide(holder, requestId, "approve")).resolves.toEqual({
				status: "approved",
			});
			expect(await healthInsuranceHistory(worker)).toHaveLength(1);
		});

		it("rejects only with a reason and keeps the health insurance as it was", async () => {
			await record(worker, "2026-01-01", PICK_BARMER);
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			await expect(decide(admin, requestId, "reject")).rejects.toMatchObject({
				code: "reason_required",
			});

			await decide(admin, requestId, "reject", "Send your membership certificate");

			expect(
				(await healthInsuranceHistory(worker))?.map((entry) => entry.value?.insurerName),
			).toEqual([BARMER.name]);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					status: "rejected",
					decisionReason: "Send your membership certificate",
				}),
			]);
		});

		it("sends an org admin's own request to another org admin, and approves it at once when no one else may decide", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const routed = await request(admin, "2026-12-01", PICK_TK);
			expect(routed.status).toBe("open");
			await decide(otherAdmin, routed.requestId, "approve");

			organizationId = await fixture.createOrganization();
			const sole = await fixture.seedEmployee({ organizationId, role: "admin" });
			const { requestId, status } = await request(sole, "2026-12-01", PRIVATE);

			expect(status).toBe("approved");
			expect(await healthInsuranceHistory(sole)).toEqual([
				{
					validFrom: "2026-12-01",
					value: { kind: "private", insurerName: "Allianz Private", betriebsnummer: null },
				},
			]);
			expect((await auditOf(sole)).map((entry) => [entry.action, entry.metadata])).toEqual([
				[
					"personal_details.request_submitted",
					{ part: "health_insurance", validFrom: "2026-12-01", requestId },
				],
				[
					"personal_details.request_approved",
					{
						part: "health_insurance",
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
		it("in-app and by email when an approved request changes their health insurance, naming no insurer", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			await decide(admin, requestId, "approve");

			const rows = await notificationsOf(worker);
			expect(rows.map((row) => row.type)).toEqual([
				"approval_request_approved",
				"personal_details_changed",
			]);
			expect(rows[0]?.title).toBe("Health insurance change approved");
			expect(rows[1]?.message).toMatch(/health insurance/i);
			expect(emailsTo(worker)).toHaveLength(1);
			const text = JSON.stringify([rows, emailsTo(worker)]);
			for (const value of INSURER_VALUES) expect(text).not.toContain(value);
		});

		it("of a rejection without the reason or any value", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			await decide(admin, requestId, "reject", "Send your membership certificate");

			const rows = await notificationsOf(worker);
			expect(rows.map((row) => [row.type, row.title])).toEqual([
				["approval_request_rejected", "Health insurance change rejected"],
			]);
			expect(emailsTo(worker)).toEqual([]);
			expect(JSON.stringify(rows)).not.toMatch(/Techniker|certificate/);
		});

		it("while deciders hear of a new health insurance request without its values", async () => {
			await request(worker, "2026-12-01", PICK_TK, "Switched to TK");

			const rows = await notificationsOf(admin);
			expect(rows.map((row) => [row.type, row.title])).toEqual([
				["approval_request_submitted", "Health insurance change awaiting approval"],
			]);
			const text = JSON.stringify(rows);
			for (const value of [...INSURER_VALUES, "Switched"]) expect(text).not.toContain(value);
		});
	});

	it("audits submitted, withdrawn, approved and rejected by part and valid-from, never the insurer or a reason", async () => {
		const withdrawn = await request(worker, "2026-12-01", PICK_TK, "Switched to TK");
		await withdraw(worker, withdrawn.requestId);
		const approved = await request(worker, "2026-12-01", PICK_TK);
		await decide(admin, approved.requestId, "approve");
		const rejected = await request(worker, "2027-01-01", PICK_BARMER);
		await decide(admin, rejected.requestId, "reject", "Send your membership certificate");

		const entries = await auditOf(worker);
		expect(entries.map((entry) => [entry.action, entry.performedBy, entry.metadata?.part])).toEqual(
			[
				["personal_details.request_submitted", worker.userId, "health_insurance"],
				["personal_details.request_withdrawn", worker.userId, "health_insurance"],
				["personal_details.request_submitted", worker.userId, "health_insurance"],
				["personal_details.request_approved", admin.userId, "health_insurance"],
				["personal_details.request_submitted", worker.userId, "health_insurance"],
				["personal_details.request_rejected", admin.userId, "health_insurance"],
			],
		);
		expect(entries.every((entry) => entry.changes === null)).toBe(true);
		const text = JSON.stringify(entries);
		for (const value of [...INSURER_VALUES, "statutory", "Switched", "certificate"]) {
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

		async function shownTo(viewer: SeededEmployee) {
			const [item] = await inboxOf(viewer);
			if (!item) throw new Error("Missing inbox item");
			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: viewer.employeeId,
			});
			return { item, text: JSON.stringify([item, detail]) };
		}

		it("shows the current and the requested insurer in full with the valid-from, next to a bank account request", async () => {
			await record(worker, "2026-01-01", PICK_BARMER);
			await requestBankAccount(worker, "2026-12-01");
			await request(worker, "2026-12-01", PICK_TK, "Switched to TK");

			expect((await inboxOf(admin)).map((item) => item.summary.title).toSorted()).toEqual([
				"Bank account change",
				"Health insurance change",
			]);
			const insurance = (await inboxOf(admin)).find(
				(item) => item.summary.title === "Health insurance change",
			);
			const detail = await getApprovalInboxDetail({
				approvalId: insurance?.id ?? "",
				organizationId,
				approverId: admin.employeeId,
			});
			const text = JSON.stringify([insurance, detail]);
			expect(text).toContain(BARMER.name);
			expect(text).toContain(BARMER.betriebsnummer);
			expect(text).toContain(TK.name);
			expect(text).toContain(TK.betriebsnummer);
			expect(text).toContain('"date":"2026-12-01"');
			expect(text).toContain("Switched to TK");
		});

		it("shows as current the insurer the approval would replace: the one in force on the valid-from", async () => {
			await record(worker, "2026-01-01", PICK_BARMER);
			// Already recorded for after today, before the requested day.
			await record(worker, "2026-12-15", PRIVATE);
			await request(worker, "2027-01-01", PICK_TK);

			const { text } = await shownTo(admin);
			expect(text).toContain("Allianz Private");
			expect(text).toContain(TK.name);
			expect(text).not.toContain(BARMER.name);
		});

		it("shows no insurer and no note for an employee who became an External Contractor, and says so", async () => {
			await record(worker, "2026-01-01", PICK_BARMER);
			await request(worker, "2026-12-01", PICK_TK, "Switched to TK, member no. 123456");
			await convert(worker, "contractor", "2026-11-28");

			const { item, text } = await shownTo(admin);
			for (const value of [
				TK.name,
				TK.betriebsnummer,
				BARMER.name,
				BARMER.betriebsnummer,
				'"Statutory"',
				"Switched",
				"123456",
			]) {
				expect(text).not.toContain(value);
			}
			expect(text).toContain("External Contractor");
			expect(text).toContain('"date":"2026-12-01"');
			// It can only be rejected: approval would always fail.
			expect(item.capabilities).toMatchObject({ canApprove: false, canReject: true });

			await convert(worker, "employee", "2026-11-29");
			const back = await shownTo(admin);
			expect(back.text).toContain(TK.name);
			expect(back.text).toContain(BARMER.name);
			expect(back.text).toContain("Switched to TK, member no. 123456");
			expect(back.item.capabilities.canApprove).toBe(true);
		});

		it("decides from the inbox: approval applies the requested insurer", async () => {
			const { requestId } = await request(worker, "2026-12-01", PICK_TK);
			const { item } = await shownTo(admin);

			await approveApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: admin.employeeId,
			});

			expect((await ownRequests(worker)).find((own) => own.id === requestId)?.status).toBe(
				"approved",
			);
		});
	});

	it("lists the employee's health insurance requests in My requests by part, without values", async () => {
		const open = await request(worker, "2027-01-01", PICK_TK);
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
					{ kind: "personal_details_change", part: "health_insurance", validFrom: "2027-01-01" },
				],
				[
					bank.requestId,
					"pending",
					{ kind: "personal_details_change", part: "bank_account", validFrom: "2026-12-01" },
				],
			].toSorted(),
		);
		expect(mine.items.map((item) => [item.title, item.subtitle]).toSorted()).toEqual(
			[
				["Health insurance change request", "From 2027-01-01"],
				["Bank account change request", "From 2026-12-01"],
			].toSorted(),
		);
		expect(JSON.stringify(mine)).not.toContain(TK.name);

		// Named as other requests are, so a search finds a request by what it changes.
		const searched = await getSelfServiceRequests({
			employeeId: worker.employeeId,
			organizationId,
			userId: worker.userId,
			sources: ["personal_details_change"],
			filters: { search: "health insurance" },
			timeZone: "Europe/Berlin",
		});
		expect(searched.items.map((item) => item.sourceId)).toEqual([open.requestId]);
	});
});
