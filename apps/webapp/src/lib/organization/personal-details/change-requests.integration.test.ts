/**
 * Personal details change requests on PostgreSQL (#2072, spec #2068): an employee
 * requests a change to their own bank account, someone who may decide approves
 * it as asked or rejects it with a reason. Routing is fixed by the kind: every
 * org admin and covering payroll access holder but the requester.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/organization/personal-details
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { CANONICAL_INBOX_READS } from "@/lib/approvals/inbox/canonical-inbox-reads";
import {
	approveApprovalInboxItem,
	rejectApprovalInboxItem,
} from "@/lib/approvals/inbox/decision-service";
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
import {
	decidesAnyPersonalDetails,
	decidesPersonalDetailsSql,
	listPersonalDetailsDeciders,
	resolvePersonalDetailsRight,
} from "./access";
import {
	changePersonalDetails,
	decidePersonalDetailsRequest,
	listOwnPersonalDetailsRequests,
	readPersonalDetails,
	requestPersonalDetailsChange,
	withdrawPersonalDetailsRequest,
} from "./personal-details";

const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };
const MAX = { accountHolder: "Max Mustermann", iban: "AT611904300234573201", bic: "BKAUATWW" };

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

describe("personal details change requests", () => {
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
		value: { accountHolder: string; iban: string; bic?: string | null },
		reason?: string | null,
	) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: requester.userId,
				part: "bank_account",
				validFrom,
				value,
				reason,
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

	function ownRequests(employee: SeededEmployee) {
		return listOwnPersonalDetailsRequests(
			{ organizationId, actorUserId: employee.userId },
			{ clock },
		);
	}

	async function bankAccountHistory(employee: SeededEmployee) {
		const details = await readPersonalDetails(
			{ organizationId, actorUserId: employee.userId, employeeId: employee.employeeId },
			{ clock },
		);
		return details?.bankAccount.history.map((entry) => [
			entry.validFrom,
			entry.value?.iban ?? null,
		]);
	}

	it("applies the requested bank account from the requested day once an org admin approves it", async () => {
		const { requestId, status } = await request(worker, "2026-12-01", ERIKA, "New bank");
		expect(status).toBe("open");
		expect(await bankAccountHistory(worker)).toEqual([]);

		await expect(decide(admin, requestId, "approve")).resolves.toEqual({ status: "approved" });

		expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
		expect(await ownRequests(worker)).toEqual([
			expect.objectContaining({
				id: requestId,
				part: "bank_account",
				status: "approved",
				validFrom: "2026-12-01",
				reason: "New bank",
				selfApproved: false,
			}),
		]);
	});

	describe("requesting", () => {
		it("takes a valid-from of today or later in the organization's timezone, never an earlier day", async () => {
			await expect(request(worker, "2026-11-27", ERIKA)).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { validFrom: "valid_from_past" } },
			});
			await expect(request(worker, "2026-11-28", ERIKA)).resolves.toMatchObject({
				status: "open",
			});

			// 00:30 on 1 December in Berlin, still 30 November in UTC.
			const lateEvening = { nowInstant: () => parseInstant("2026-11-30T23:30:00Z") };
			const colleague = await fixture.seedEmployee({ organizationId });
			const at = (validFrom: string) =>
				requestPersonalDetailsChange(
					{
						organizationId,
						actorUserId: colleague.userId,
						part: "bank_account",
						validFrom,
						value: MAX,
					},
					{ clock: lateEvening },
				);
			await expect(at("2026-11-30")).rejects.toMatchObject({
				details: { fields: { validFrom: "valid_from_past" } },
			});
			await expect(at("2026-12-01")).resolves.toMatchObject({ status: "open" });
		});

		it("checks the bank account as strictly as a direct change and stores nothing refused", async () => {
			await expect(
				request(worker, "2026-12-01", {
					accountHolder: " ",
					iban: "DE89370400440532013001",
					bic: "X",
				}),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: {
					fields: {
						accountHolder: "account_holder_required",
						iban: "iban_checksum",
						bic: "bic_format",
					},
				},
			});
			await expect(request(worker, "2026-12-01", ERIKA, "x".repeat(2001))).rejects.toMatchObject({
				details: { fields: { reason: "reason_too_long" } },
			});
			expect(await ownRequests(worker)).toEqual([]);
		});

		it("keeps the reason optional and stores the bank account normalized", async () => {
			const { requestId } = await request(
				worker,
				"2026-12-01",
				{
					accountHolder: " Erika Mustermann ",
					iban: "de89 3704 0044 0532 0130 00",
					bic: "cobadeff",
				},
				"  ",
			);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					id: requestId,
					status: "open",
					reason: null,
					proposed: {
						accountHolder: "Erika Mustermann",
						iban: ERIKA.iban,
						ibanLastFour: "3000",
						bic: "COBADEFF",
					},
				}),
			]);
		});

		it("allows one open bank account request at a time, and a new one once it is withdrawn or decided", async () => {
			const first = await request(worker, "2026-12-01", ERIKA);
			await expect(request(worker, "2027-01-01", MAX)).rejects.toMatchObject({
				code: "request_open",
			});

			await withdraw(worker, first.requestId);
			const second = await request(worker, "2027-01-01", MAX);
			await decide(admin, second.requestId, "reject", "Wrong holder");
			await expect(request(worker, "2027-01-01", ERIKA)).resolves.toMatchObject({ status: "open" });
		});

		it("refuses a request by someone who is not an employee of the organization", async () => {
			const stranger = await fixture.seedEmployee({
				organizationId: await fixture.createOrganization(),
			});
			await expect(request(stranger, "2026-12-01", ERIKA)).rejects.toMatchObject({
				code: "not_found",
			});
		});
	});

	function withdraw(employee: SeededEmployee, requestId: string) {
		return withdrawPersonalDetailsRequest(
			{ organizationId, actorUserId: employee.userId, requestId },
			{ clock },
		);
	}

	describe("withdrawing", () => {
		it("withdraws an open request, which then changes nothing and can no longer be decided", async () => {
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			await expect(withdraw(worker, requestId)).resolves.toEqual({ status: "withdrawn" });

			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({ id: requestId, status: "withdrawn" }),
			]);
			await expect(decide(admin, requestId, "approve")).rejects.toMatchObject({
				code: "request_not_open",
			});
			expect(await bankAccountHistory(worker)).toEqual([]);
		});

		it("refuses to withdraw a decided or withdrawn request, or someone else's", async () => {
			const approved = await request(worker, "2026-12-01", ERIKA);
			await decide(admin, approved.requestId, "approve");
			await expect(withdraw(worker, approved.requestId)).rejects.toMatchObject({
				code: "request_not_open",
			});

			const withdrawn = await request(worker, "2027-01-01", MAX);
			await withdraw(worker, withdrawn.requestId);
			await expect(withdraw(worker, withdrawn.requestId)).rejects.toMatchObject({
				code: "request_not_open",
			});

			const open = await request(worker, "2027-02-01", ERIKA);
			await expect(withdraw(admin, open.requestId)).rejects.toMatchObject({ code: "not_found" });
			await expect(withdraw(worker, randomUUID())).rejects.toMatchObject({ code: "not_found" });
		});
	});

	/** A member holding an active payroll access grant: everyone, or the named employees. */
	async function payrollHolder(coverage: "all" | SeededEmployee[]) {
		const holder = await fixture.seedEmployee({ organizationId });
		const grantId = randomUUID();
		await fixture.pool.query(
			`insert into payroll_access_grant (id, organization_id, payroll_employee_id, scope, created_by, updated_at)
			 values ($1, $2, $3, $4, $5, now())`,
			[
				grantId,
				organizationId,
				holder.employeeId,
				coverage === "all" ? "all" : "specific",
				admin.userId,
			],
		);
		for (const employee of coverage === "all" ? [] : coverage) {
			await fixture.pool.query(
				"insert into payroll_access_employee (organization_id, grant_id, employee_id, created_by) values ($1, $2, $3, $4)",
				[organizationId, grantId, employee.employeeId, admin.userId],
			);
		}
		return holder;
	}

	/** An org admin of the organization with an approved membership but no employee record. */
	async function adminWithoutEmployeeRecord(role: "admin" | "owner" = "admin") {
		const userId = randomUUID();
		await fixture.pool.query(
			`insert into "user" (id, name, email, created_at, updated_at) values ($1, 'Admin', $2, now(), now())`,
			[userId, `${userId}@lifecycle.test`],
		);
		await fixture.pool.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 values ($1, $2, $3, $4, 'approved', now())`,
			[randomUUID(), organizationId, userId, role],
		);
		return { userId };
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

	describe("deciding", () => {
		it("rejects only with a reason, changes nothing and shows the employee why", async () => {
			const { requestId } = await request(worker, "2026-12-01", ERIKA);
			await expect(decide(admin, requestId, "reject", "  ")).rejects.toMatchObject({
				code: "reason_required",
			});

			await expect(decide(admin, requestId, "reject", "Not your account")).resolves.toEqual({
				status: "rejected",
			});

			expect(await bankAccountHistory(worker)).toEqual([]);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({ status: "rejected", decisionReason: "Not your account" }),
			]);
		});

		it("is settled by the first decision of any decider", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			await decide(otherAdmin, requestId, "approve");

			await expect(decide(admin, requestId, "reject", "Too late")).rejects.toMatchObject({
				code: "request_not_open",
			});
			expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
		});

		it("applies the requested value as asked, replacing a value of the same day", async () => {
			const owner = await fixture.seedEmployee({ organizationId, role: "owner" });
			await changePersonalDetails(
				{
					organizationId,
					actorUserId: owner.userId,
					employeeId: worker.employeeId,
					part: "bank_account",
					validFrom: "2026-12-01",
					value: MAX,
				},
				{ clock },
			);
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			await decide(admin, requestId, "approve");

			expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
		});

		it("lets a payroll access holder covering the employee decide, but no one else", async () => {
			const holder = await payrollHolder([worker]);
			const uncovered = await payrollHolder([admin]);
			const manager = await scopedManagerOf(worker);
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			for (const outsider of [uncovered, manager]) {
				await expect(decide(outsider, requestId, "approve")).rejects.toMatchObject({
					code: "not_found",
				});
			}
			await expect(decide(worker, requestId, "approve")).rejects.toMatchObject({
				code: "own_details",
			});
			await expect(decide(holder, requestId, "approve")).resolves.toEqual({ status: "approved" });
		});

		it("sends a decider's own change through a request someone else decides", async () => {
			const holder = await payrollHolder("all");
			await expect(
				changePersonalDetails(
					{
						organizationId,
						actorUserId: holder.userId,
						employeeId: holder.employeeId,
						part: "bank_account",
						validFrom: "2026-12-01",
						value: ERIKA,
					},
					{ clock },
				),
			).rejects.toMatchObject({ code: "own_details" });
			const { requestId, status } = await request(holder, "2026-12-01", ERIKA);
			expect(status).toBe("open");

			await expect(decide(holder, requestId, "approve")).rejects.toMatchObject({
				code: "own_details",
			});
			await decide(admin, requestId, "approve");
			expect(await bankAccountHistory(holder)).toEqual([["2026-12-01", ERIKA.iban]]);
		});
	});

	describe("when no one but the requester may decide", () => {
		it("approves the request at once, applies it, audits it as self-approved and still tells the employee", async () => {
			const { requestId, status } = await request(admin, "2026-12-01", ERIKA);

			expect(status).toBe("approved");
			expect(await bankAccountHistory(admin)).toEqual([["2026-12-01", ERIKA.iban]]);
			expect(await ownRequests(admin)).toEqual([
				expect.objectContaining({ id: requestId, status: "approved", selfApproved: true }),
			]);
			expect(await auditOf(admin)).toEqual([
				{
					action: "personal_details.request_submitted",
					performedBy: admin.userId,
					metadata: { part: "bank_account", validFrom: "2026-12-01", requestId },
				},
				{
					action: "personal_details.request_approved",
					performedBy: admin.userId,
					metadata: {
						part: "bank_account",
						validFrom: "2026-12-01",
						requestId,
						selfApproved: true,
						correction: false,
					},
				},
			]);
			expect(emailsTo(admin)).toHaveLength(1);
			expect(emailsTo(admin)[0]?.html).toContain("3000");
		});

		it("never approves an org admin's own request while another org admin may decide, even one without an employee record", async () => {
			await adminWithoutEmployeeRecord();

			await expect(request(admin, "2026-12-01", ERIKA)).rejects.toMatchObject({
				code: "decider_without_employee_record",
			});
			expect(await ownRequests(admin)).toEqual([]);
			expect(await bankAccountHistory(admin)).toEqual([]);
		});

		it("refuses an employee's request whose only deciders have no employee record, asking for one", async () => {
			organizationId = await fixture.createOrganization();
			const alone = await fixture.seedEmployee({ organizationId });
			await adminWithoutEmployeeRecord();

			await expect(request(alone, "2026-12-01", ERIKA)).rejects.toMatchObject({
				code: "decider_without_employee_record",
			});
			expect(await ownRequests(alone)).toEqual([]);
		});

		it("refuses a request no one may decide, storing nothing", async () => {
			organizationId = await fixture.createOrganization();
			const alone = await fixture.seedEmployee({ organizationId });

			await expect(request(alone, "2026-12-01", ERIKA)).rejects.toMatchObject({
				code: "no_decider",
			});
			expect(await ownRequests(alone)).toEqual([]);
		});
	});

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
			`select action, performed_by, metadata, changes from audit_log
			 where organization_id = $1 and employee_id = $2 and action like 'personal_details.%'
			 order by timestamp, action desc`,
			[organizationId, employee.employeeId],
		);
		return rows.map((row) => {
			expect(row.changes).toBeNull();
			return {
				action: row.action,
				performedBy: row.performed_by,
				metadata: row.metadata ? JSON.parse(row.metadata) : null,
			};
		});
	}

	describe("the employee is told", () => {
		it("in-app and by email when an approved request changes their bank account, with only the IBAN's last four", async () => {
			const { requestId } = await request(worker, "2026-12-01", ERIKA);
			expect(emailsTo(worker)).toEqual([]);

			await decide(admin, requestId, "approve");

			const emails = emailsTo(worker);
			expect(emails).toHaveLength(1);
			expect(emails[0]?.html).toContain("3000");
			const { rows } = await fixture.pool.query<{ type: string; message: string }>(
				"select type, message from notification where user_id = $1 and organization_id = $2 order by type",
				[worker.userId, organizationId],
			);
			expect(rows.map((row) => row.type)).toEqual([
				"approval_request_approved",
				"personal_details_changed",
			]);
			expect(JSON.stringify([rows, emails])).not.toContain("0532013000");
		});

		it("of a rejection without the reason or any value, and nothing changed", async () => {
			const { requestId } = await request(worker, "2026-12-01", ERIKA);
			await decide(admin, requestId, "reject", "IBAN 0532013000 belongs to someone else");

			expect(emailsTo(worker)).toEqual([]);
			const { rows } = await fixture.pool.query<{ type: string; message: string; title: string }>(
				"select type, title, message from notification where user_id = $1 and organization_id = $2",
				[worker.userId, organizationId],
			);
			expect(rows.map((row) => row.type)).toEqual(["approval_request_rejected"]);
			expect(JSON.stringify(rows)).not.toContain("0532013000");
			expect(JSON.stringify(rows)).not.toContain("someone else");
		});

		it("of the outcome with a link to that request in My requests, where the employee reads the reason", async () => {
			const rejected = await request(worker, "2026-12-01", ERIKA);
			await decide(admin, rejected.requestId, "reject", "Wrong holder");
			const approved = await request(worker, "2027-01-01", MAX);
			await decide(admin, approved.requestId, "approve");

			const { rows } = await fixture.pool.query<{ type: string; action_url: string | null }>(
				`select type, action_url from notification
				 where user_id = $1 and organization_id = $2 and type::text like 'approval_request_%'
				 order by type`,
				[worker.userId, organizationId],
			);
			expect(rows).toEqual([
				{
					type: "approval_request_approved",
					action_url: `/my-requests?request=personal_details_change%3A${approved.requestId}`,
				},
				{
					type: "approval_request_rejected",
					action_url: `/my-requests?request=personal_details_change%3A${rejected.requestId}`,
				},
			]);
			// The linked view: the employee's own request list carries the stored reason.
			const listed = await getSelfServiceRequests({
				employeeId: worker.employeeId,
				organizationId,
				userId: worker.userId,
				sources: ["personal_details_change"],
				timeZone: "Europe/Berlin",
			});
			expect(listed.items).toContainEqual(
				expect.objectContaining({
					sourceType: "personal_details_change",
					sourceId: rejected.requestId,
					status: "rejected",
					decisionReason: "Wrong holder",
				}),
			);
		});

		it("while deciders hear of a new request without its values", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			await request(worker, "2026-12-01", ERIKA);

			for (const decider of [admin, otherAdmin]) {
				const { rows } = await fixture.pool.query<{ type: string; message: string; title: string }>(
					"select type, title, message from notification where user_id = $1 and organization_id = $2",
					[decider.userId, organizationId],
				);
				expect(rows.map((row) => row.type)).toEqual(["approval_request_submitted"]);
				expect(JSON.stringify(rows)).not.toMatch(/0532013000|Erika/);
			}
		});
	});

	describe("the audit log", () => {
		it("records submitted, withdrawn, approved and rejected with part and valid-from, never values or reasons", async () => {
			const withdrawn = await request(worker, "2026-12-01", ERIKA, "Moved to a new bank");
			await withdraw(worker, withdrawn.requestId);
			const approved = await request(worker, "2026-12-01", ERIKA);
			await decide(admin, approved.requestId, "approve");
			const rejected = await request(worker, "2027-01-01", MAX);
			await decide(admin, rejected.requestId, "reject", "Wrong holder");

			const entries = await auditOf(worker);
			expect(entries.map((entry) => [entry.action, entry.performedBy])).toEqual([
				["personal_details.request_submitted", worker.userId],
				["personal_details.request_withdrawn", worker.userId],
				["personal_details.request_submitted", worker.userId],
				["personal_details.request_approved", admin.userId],
				["personal_details.request_submitted", worker.userId],
				["personal_details.request_rejected", admin.userId],
			]);
			expect(entries[3]?.metadata).toEqual({
				part: "bank_account",
				validFrom: "2026-12-01",
				requestId: approved.requestId,
				selfApproved: false,
				correction: false,
			});
			const text = JSON.stringify(entries);
			for (const value of [
				ERIKA.iban,
				MAX.iban,
				MAX.bic,
				"Mustermann",
				"new bank",
				"Wrong holder",
			]) {
				expect(text).not.toContain(value);
			}
		});
	});

	describe("routing", () => {
		it("lists exactly the viewers the single-viewer rule makes deciders, by viewer kind", async () => {
			const owner = await fixture.seedEmployee({ organizationId, role: "owner" });
			const formerAdmin = await fixture.seedEmployee({
				organizationId,
				role: "admin",
				isActive: false,
			});
			const holderOfAll = await payrollHolder("all");
			const holderOfWorker = await payrollHolder([worker]);
			const holderOfAdmin = await payrollHolder([admin]);
			const manager = await scopedManagerOf(worker);
			const colleague = await fixture.seedEmployee({ organizationId });
			const adminWithoutRecord = await adminWithoutEmployeeRecord();
			const ownerWithoutRecord = await adminWithoutEmployeeRecord("owner");
			const viewers = {
				admin,
				owner,
				adminWithoutRecord,
				ownerWithoutRecord,
				formerAdmin,
				holderOfAll,
				holderOfWorker,
				holderOfAdmin,
				manager,
				colleague,
				self: worker,
			};

			const listed = new Set(
				(
					await listPersonalDetailsDeciders(db, {
						organizationId,
						employeeId: worker.employeeId,
					})
				).map((decider) => decider.userId),
			);
			const decides = Object.fromEntries(
				await Promise.all(
					Object.entries(viewers).map(async ([kind, viewer]) => [
						kind,
						(
							await resolvePersonalDetailsRight(db, {
								organizationId,
								actorUserId: viewer.userId,
								employeeId: worker.employeeId,
							})
						).kind === "decider",
					]),
				),
			);

			expect(decides).toEqual({
				admin: true,
				owner: true,
				adminWithoutRecord: true,
				ownerWithoutRecord: true,
				formerAdmin: false,
				holderOfAll: true,
				holderOfWorker: true,
				holderOfAdmin: false,
				manager: false,
				colleague: false,
				self: false,
			});
			for (const [kind, viewer] of Object.entries(viewers)) {
				expect([kind, listed.has(viewer.userId)]).toEqual([kind, decides[kind]]);
				// The inbox's SQL form of the rule, which pages and counts by it.
				const [row] = (
					await db.execute<{ decides: boolean }>(
						sql`select ${decidesPersonalDetailsSql({
							organizationId,
							deciderUserId: sql`${viewer.userId}`,
							employeeId: sql`${worker.employeeId}::uuid`,
						})} as decides`,
					)
				).rows;
				expect([kind, row?.decides]).toEqual([kind, decides[kind]]);
			}
			// Whether the rule makes them a decider for anyone: what opens the inbox to them.
			const decidesAny = Object.fromEntries(
				await Promise.all(
					Object.entries(viewers).map(async ([kind, viewer]) => [
						kind,
						await decidesAnyPersonalDetails(db, { organizationId, actorUserId: viewer.userId }),
					]),
				),
			);
			expect(decidesAny).toEqual({ ...decides, holderOfAdmin: true });
		});

		it("lists an org admin among their own deciders, never a holder for their own", async () => {
			const holder = await payrollHolder("all");
			const forAdmin = await listPersonalDetailsDeciders(db, {
				organizationId,
				employeeId: admin.employeeId,
			});
			const forHolder = await listPersonalDetailsDeciders(db, {
				organizationId,
				employeeId: holder.employeeId,
			});
			expect(forAdmin.map((decider) => decider.userId).sort()).toEqual(
				[admin.userId, holder.userId].sort(),
			);
			expect(forHolder.map((decider) => decider.userId)).toEqual([admin.userId]);
		});
	});

	describe("the approval inbox", () => {
		async function inboxOf(
			viewer: SeededEmployee,
			options: { includeAllApprovers?: boolean } = {},
		) {
			const list = await getApprovalInboxListFromSources({
				sources: [],
				params: { approverId: viewer.employeeId, organizationId, ...options },
				canonicalReads: CANONICAL_INBOX_READS,
				now: new Date("2026-11-28T10:00:00Z"),
			});
			return list.items.filter((item) => item.type === "personal_details_change_request");
		}

		it("reaches every org admin and covering payroll access holder but the requester, and no manager", async () => {
			const owner = await fixture.seedEmployee({ organizationId, role: "owner" });
			const holder = await payrollHolder([worker]);
			const uncovered = await payrollHolder([admin]);
			const manager = await scopedManagerOf(worker);
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			for (const decider of [admin, owner, holder]) {
				expect((await inboxOf(decider)).map((item) => item.entityId)).toEqual([requestId]);
			}
			for (const outsider of [worker, uncovered, manager]) {
				expect(await inboxOf(outsider)).toEqual([]);
				// Not even as a manager of approvals who sees every approver's assignments.
				expect(await inboxOf(outsider, { includeAllApprovers: true })).toEqual([]);
			}
		});

		it("shows the current and requested bank account with masked IBANs and the valid-from", async () => {
			await changePersonalDetails(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					part: "bank_account",
					validFrom: "2026-01-01",
					value: MAX,
				},
				{ clock },
			);
			await request(worker, "2026-12-01", ERIKA, "Moved to a new bank");
			const [item] = await inboxOf(admin);
			if (!item) throw new Error("Missing inbox item");

			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: admin.employeeId,
			});
			const shown = JSON.stringify([item, detail]);
			expect(shown).toContain("•••• 3201");
			expect(shown).toContain("•••• 3000");
			expect(shown).toContain('"date":"2026-12-01"');
			expect(shown).toContain("Erika Mustermann");
			expect(shown).toContain("Max Mustermann");
			expect(shown).toContain("Moved to a new bank");
			expect(shown).not.toContain(ERIKA.iban);
			expect(shown).not.toContain(MAX.iban);
		});

		it("shows as current the bank account the approval would replace: the one in force on the valid-from", async () => {
			const LATER = {
				accountHolder: "Erika Musterfrau",
				iban: "GB29NWBK60161331926819",
				bic: null,
			};
			for (const [validFrom, value] of [
				["2026-01-01", MAX],
				// Already set for after today, before the requested day.
				["2026-12-15", LATER],
			] as const) {
				await changePersonalDetails(
					{
						organizationId,
						actorUserId: admin.userId,
						employeeId: worker.employeeId,
						part: "bank_account",
						validFrom,
						value,
					},
					{ clock },
				);
			}
			await request(worker, "2027-01-01", ERIKA);
			const [item] = await inboxOf(admin);
			if (!item) throw new Error("Missing inbox item");

			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: admin.employeeId,
			});
			const shown = JSON.stringify([item, detail]);
			expect(shown).toContain("•••• 6819");
			expect(shown).toContain("Erika Musterfrau");
			expect(shown).not.toContain("•••• 3201");
			expect(shown).not.toContain("Max Mustermann");
			expect(shown).not.toContain(LATER.iban);
		});

		it("drops a request from a holder's inbox once their grant no longer covers the employee", async () => {
			const holder = await payrollHolder([worker]);
			await request(worker, "2026-12-01", ERIKA);
			await fixture.pool.query(
				"update payroll_access_grant set is_active = false where payroll_employee_id = $1",
				[holder.employeeId],
			);
			expect(await inboxOf(holder)).toEqual([]);
		});

		it("pages and counts only the requests the holder still decides, past older ones no longer covered", async () => {
			const formerlyCovered = [
				await fixture.seedEmployee({ organizationId }),
				await fixture.seedEmployee({ organizationId }),
			];
			const holder = await payrollHolder([...formerlyCovered, worker]);
			for (const [index, employee] of formerlyCovered.entries()) {
				await requestPersonalDetailsChange(
					{
						organizationId,
						actorUserId: employee.userId,
						part: "bank_account",
						validFrom: "2026-12-01",
						value: ERIKA,
					},
					{ clock: { nowInstant: () => parseInstant(`2026-11-2${index}T10:00:00Z`) } },
				);
			}
			const { requestId } = await request(worker, "2026-12-01", ERIKA);
			await fixture.pool.query(
				"delete from payroll_access_employee where employee_id = any($1::uuid[])",
				[formerlyCovered.map((employee) => employee.employeeId)],
			);

			const page = await getApprovalInboxListFromSources({
				sources: [],
				params: { approverId: holder.employeeId, organizationId, limit: 1 },
				canonicalReads: CANONICAL_INBOX_READS,
				now: new Date("2026-11-28T10:00:00Z"),
			});

			expect(page.items.map((item) => item.entityId)).toEqual([requestId]);
			expect(page.counts.personal_details_change_request).toBe(1);
			expect(page.hasMore).toBe(false);
		});

		async function setOrganizationRole(viewer: SeededEmployee, role: "admin" | "member") {
			await fixture.pool.query(
				"update member set role = $1 where organization_id = $2 and user_id = $3",
				[role, organizationId, viewer.userId],
			);
		}

		it("follows who decides now, not who was assigned: a demoted assignee loses it, an admin promoted later decides it", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const colleague = await fixture.seedEmployee({ organizationId });
			const { requestId } = await request(worker, "2026-12-01", ERIKA);

			await setOrganizationRole(admin, "member");
			await setOrganizationRole(colleague, "admin");

			expect(await inboxOf(admin)).toEqual([]);
			await expect(decide(admin, requestId, "approve")).rejects.toMatchObject({
				code: "not_found",
			});
			// One card per request, whoever holds its assignments.
			for (const decider of [otherAdmin, colleague]) {
				expect((await inboxOf(decider)).map((item) => item.entityId)).toEqual([requestId]);
			}
			const [item] = await inboxOf(colleague);
			if (!item) throw new Error("Missing inbox item");
			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: colleague.employeeId,
			});
			expect(JSON.stringify(detail)).toContain("•••• 3000");
			expect(JSON.stringify(detail)).not.toContain(ERIKA.iban);

			await approveApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: colleague.employeeId,
			});

			expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({ id: requestId, status: "approved" }),
			]);
			for (const decider of [otherAdmin, colleague]) expect(await inboxOf(decider)).toEqual([]);
		});

		it("reaches a decider no longer stuck behind a sole assignee who was demoted", async () => {
			organizationId = await fixture.createOrganization();
			await adminWithoutEmployeeRecord("owner");
			const assigned = await fixture.seedEmployee({ organizationId, role: "admin" });
			const employee = await fixture.seedEmployee({ organizationId });
			const { requestId } = await requestPersonalDetailsChange(
				{
					organizationId,
					actorUserId: employee.userId,
					part: "bank_account",
					validFrom: "2026-12-01",
					value: ERIKA,
				},
				{ clock },
			);
			await setOrganizationRole(assigned, "member");
			const promoted = await fixture.seedEmployee({ organizationId });
			await setOrganizationRole(promoted, "admin");

			expect(await inboxOf(assigned)).toEqual([]);
			await expect(decide(promoted, requestId, "reject", "Not your account")).resolves.toEqual({
				status: "rejected",
			});
			expect(
				await listOwnPersonalDetailsRequests(
					{ organizationId, actorUserId: employee.userId },
					{ clock },
				),
			).toEqual([expect.objectContaining({ id: requestId, status: "rejected" })]);
		});

		it("lets a current holder decide once the assigned holder's grant is revoked, never the revoked one", async () => {
			organizationId = await fixture.createOrganization();
			await adminWithoutEmployeeRecord("owner");
			const employee = await fixture.seedEmployee({ organizationId });
			const revoked = await payrollHolder([employee]);
			const { requestId } = await requestPersonalDetailsChange(
				{
					organizationId,
					actorUserId: employee.userId,
					part: "bank_account",
					validFrom: "2026-12-01",
					value: ERIKA,
				},
				{ clock },
			);
			await fixture.pool.query(
				"update payroll_access_grant set is_active = false where payroll_employee_id = $1",
				[revoked.employeeId],
			);
			const current = await payrollHolder([employee]);

			expect(await inboxOf(revoked)).toEqual([]);
			await expect(decide(revoked, requestId, "approve")).rejects.toMatchObject({
				code: "not_found",
			});
			const [item] = await inboxOf(current);
			expect(item?.entityId).toBe(requestId);
			if (!item) throw new Error("Missing inbox item");
			await rejectApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: current.employeeId,
				reason: "Wrong holder",
			});
			expect(await inboxOf(current)).toEqual([]);
		});

		it("never offers the requester their own request, though another decider sees it", async () => {
			const otherAdmin = await fixture.seedEmployee({ organizationId, role: "admin" });
			const { requestId } = await request(admin, "2026-12-01", ERIKA);

			expect(await inboxOf(admin)).toEqual([]);
			expect(await inboxOf(admin, { includeAllApprovers: true })).toEqual([]);
			const [item] = await inboxOf(otherAdmin);
			expect(item?.entityId).toBe(requestId);
			if (!item) throw new Error("Missing inbox item");
			await expect(
				approveApprovalInboxItem({
					approvalId: item.id,
					organizationId,
					actorEmployeeId: admin.employeeId,
				}),
			).rejects.toThrow();
			expect(await bankAccountHistory(admin)).toEqual([]);
		});

		it("decides from the inbox: approval applies, a rejection needs a reason", async () => {
			const first = await request(worker, "2026-12-01", ERIKA);
			const [item] = await inboxOf(admin);
			if (!item) throw new Error("Missing inbox item");
			await approveApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: admin.employeeId,
			});
			expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({ id: first.requestId, status: "approved" }),
			]);

			const second = await request(worker, "2027-01-01", MAX);
			const [next] = await inboxOf(admin);
			if (!next) throw new Error("Missing inbox item");
			await rejectApprovalInboxItem({
				approvalId: next.id,
				organizationId,
				actorEmployeeId: admin.employeeId,
				reason: "Wrong holder",
			});
			expect((await ownRequests(worker)).find((own) => own.id === second.requestId)).toMatchObject({
				status: "rejected",
				decisionReason: "Wrong holder",
			});
			expect(await bankAccountHistory(worker)).toEqual([["2026-12-01", ERIKA.iban]]);
		});
	});

	it("lists the employee's requests with their status in My requests, without values", async () => {
		const withdrawn = await request(worker, "2026-12-01", ERIKA);
		await withdraw(worker, withdrawn.requestId);
		const rejected = await request(worker, "2026-12-01", MAX);
		await decide(admin, rejected.requestId, "reject", "Wrong holder");
		const open = await request(worker, "2027-01-01", ERIKA);

		const mine = await getSelfServiceRequests({
			employeeId: worker.employeeId,
			organizationId,
			userId: worker.userId,
			sources: ["personal_details_change"],
			timeZone: "Europe/Berlin",
		});

		expect(mine.sourceErrors).toEqual([]);
		expect(
			mine.items.map((item) => [item.sourceId, item.status, item.decisionReason, item.details]),
		).toEqual(
			expect.arrayContaining([
				[
					open.requestId,
					"pending",
					null,
					{ kind: "personal_details_change", part: "bank_account", validFrom: "2027-01-01" },
				],
				[
					rejected.requestId,
					"rejected",
					"Wrong holder",
					{ kind: "personal_details_change", part: "bank_account", validFrom: "2026-12-01" },
				],
				[
					withdrawn.requestId,
					"withdrawn",
					null,
					{ kind: "personal_details_change", part: "bank_account", validFrom: "2026-12-01" },
				],
			]),
		);
		expect(mine.items).toHaveLength(3);
		expect(JSON.stringify(mine)).not.toMatch(/0532013000|Mustermann/);
	});
});
