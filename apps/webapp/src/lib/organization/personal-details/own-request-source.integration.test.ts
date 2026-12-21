/**
 * The personal details source of My Requests on PostgreSQL (#2235, spec #2233,
 * Approvals ADR 0006): the employee's own change requests as typed facts, the
 * part changed and its valid-from or a child request's action, never the asked
 * values or which child.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/organization/personal-details
 */
import { randomUUID } from "node:crypto";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import type { ChildInput } from "./child";
import {
	addChild,
	type ChildRequestInput,
	decidePersonalDetailsRequest,
	listPersonalDetailsOwnRequests,
	requestChildChange,
	requestPersonalDetailsChange,
	withdrawPersonalDetailsRequest,
} from "./personal-details";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

const ERIKA = { accountHolder: "Erika Mustermann", iban: "DE89370400440532013000", bic: null };
const LENA: ChildInput = {
	firstName: "Lena",
	lastName: "Mustermann",
	dateOfBirth: "2019-04-03",
	gender: "female",
};
const BEN: ChildInput = { firstName: "Ben", dateOfBirth: "2023-08-15" };
const TK = { name: "Techniker Krankenkasse", betriebsnummer: "15027365" };

describe("personal details source of My Requests", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;
	// 28 November 2026, 11:00 in Berlin.
	const clock = { nowInstant: () => parseInstant("2026-11-28T10:00:00Z") };
	const now = parseInstant("2026-12-06T12:00:00Z");

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		await fixture.pool.query("update organization set timezone = 'Europe/Berlin' where id = $1", [
			organizationId,
		]);
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	function listed(employee: SeededEmployee, inOrganization = organizationId) {
		return listPersonalDetailsOwnRequests({
			organizationId: inOrganization,
			employeeId: employee.employeeId,
			userId: employee.userId,
			now,
		});
	}

	function requestBankAccount(employee: SeededEmployee, validFrom: string, reason?: string) {
		return requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: employee.userId,
				part: "bank_account",
				validFrom,
				value: ERIKA,
				reason,
			},
			{ clock },
		);
	}

	function requestChild(employee: SeededEmployee, input: ChildRequestInput) {
		return requestChildChange(
			{ organizationId, actorUserId: employee.userId, ...input },
			{ clock },
		);
	}

	function reject(requestId: string, reason: string) {
		return decidePersonalDetailsRequest(
			{ organizationId, actorUserId: admin.userId, requestId, decision: "reject", reason },
			{ clock },
		);
	}

	async function recordChild(employee: SeededEmployee, value: ChildInput) {
		return (
			await addChild(
				{ organizationId, actorUserId: admin.userId, employeeId: employee.employeeId, value },
				{ clock },
			)
		).childId;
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

	it("lists the part changed and its valid-from, or a child's action, never the asked values or which child", async () => {
		const lena = await recordChild(worker, LENA);
		const bankAccount = await requestBankAccount(worker, "2027-01-01", "New bank at Erika's");
		const addition = await requestChild(worker, { action: "add", value: BEN, reason: "Ben born" });
		const removal = await requestChild(worker, {
			action: "remove",
			childId: lena,
			reason: "Lena twice",
		});
		await reject(removal.requestId, "Lena is recorded once");

		const items = await listed(worker);

		expect(items.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
			[
				{
					sourceType: "personal_details_change",
					id: bankAccount.requestId,
					status: "pending",
					submittedAt: "2026-11-28T10:00:00Z",
					resolvedAt: null,
					decisionReason: null,
					actions: ["view"],
					href: "/settings/profile",
					facts: { part: "bank_account", validFrom: "2027-01-01" },
				},
				{
					sourceType: "personal_details_change",
					id: addition.requestId,
					status: "pending",
					submittedAt: "2026-11-28T10:00:00Z",
					resolvedAt: null,
					decisionReason: null,
					actions: ["view"],
					href: "/settings/profile",
					facts: { part: "child", action: "add" },
				},
				{
					sourceType: "personal_details_change",
					id: removal.requestId,
					status: "rejected",
					submittedAt: "2026-11-28T10:00:00Z",
					resolvedAt: "2026-11-28T10:00:00Z",
					decisionReason: "Lena is recorded once",
					actions: ["view"],
					href: "/settings/profile",
					facts: { part: "child", action: "remove" },
				},
			].toSorted((a, b) => a.id.localeCompare(b.id)),
		);
		const serialized = JSON.stringify(items);
		for (const secret of [ERIKA.iban, "Erika", "Mustermann", "Ben", "born", lena]) {
			expect(serialized).not.toContain(secret);
		}
	});

	it("shows a decision reason only on a rejection, and lists withdrawn requests as withdrawn", async () => {
		const withdrawn = await requestBankAccount(worker, "2026-12-01");
		await withdrawPersonalDetailsRequest(
			{ organizationId, actorUserId: worker.userId, requestId: withdrawn.requestId },
			{ clock },
		);

		expect(await listed(worker)).toEqual([
			expect.objectContaining({
				id: withdrawn.requestId,
				status: "withdrawn",
				resolvedAt: "2026-11-28T10:00:00Z",
				decisionReason: null,
			}),
		]);
	});

	it("hides child and health insurance decision reasons while the employee is an External Contractor, as today", async () => {
		const lena = await recordChild(worker, LENA);
		const removal = await requestChild(worker, {
			action: "remove",
			childId: lena,
			reason: "Twice",
		});
		await reject(removal.requestId, "Lena is recorded once");
		const insurance = await requestPersonalDetailsChange(
			{
				organizationId,
				actorUserId: worker.userId,
				part: "health_insurance",
				validFrom: "2027-01-01",
				value: { kind: "statutory", betriebsnummer: TK.betriebsnummer },
				reason: "Moving to TK",
			},
			{ clock },
		);
		await reject(insurance.requestId, "TK membership not confirmed");
		const reasons = async () =>
			Object.fromEntries((await listed(worker)).map((item) => [item.id, item.decisionReason]));

		await convert(worker, "contractor", "2026-11-01");
		const asContractor = await listed(worker);
		const byId = new Map(asContractor.map((item) => [item.id, item]));
		expect(asContractor).toHaveLength(2);
		expect(byId.get(removal.requestId)).toMatchObject({
			status: "rejected",
			decisionReason: null,
			facts: { part: "child", action: "remove" },
		});
		expect(byId.get(insurance.requestId)).toMatchObject({
			status: "rejected",
			decisionReason: null,
			facts: { part: "health_insurance", validFrom: "2027-01-01" },
		});
		expect(JSON.stringify(asContractor)).not.toMatch(/Techniker|15027365|TK/);

		await convert(worker, "employee", "2026-11-15");
		expect(await reasons()).toEqual({
			[removal.requestId]: "Lena is recorded once",
			[insurance.requestId]: "TK membership not confirmed",
		});
	});

	it("lists the latest 50 requests, and every open one older than those", async () => {
		// A second apart each, so "latest" is well defined.
		let second = 0;
		const ticking = {
			nowInstant: () => parseInstant("2026-11-28T10:00:00Z").add({ seconds: second++ }),
		};
		const ask = () =>
			requestChildChange(
				{ organizationId, actorUserId: worker.userId, action: "add", value: BEN },
				{ clock: ticking },
			);
		const oldestOpen = await ask();
		const oldestDecided = await ask();
		await decidePersonalDetailsRequest(
			{
				organizationId,
				actorUserId: admin.userId,
				requestId: oldestDecided.requestId,
				decision: "reject",
				reason: "Ben is recorded",
			},
			{ clock: ticking },
		);
		const latest = [];
		for (let index = 0; index < 50; index += 1) latest.push((await ask()).requestId);

		const ids = (await listed(worker)).map((item) => item.id);
		expect(ids.toSorted()).toEqual([oldestOpen.requestId, ...latest].toSorted());
		expect(ids).not.toContain(oldestDecided.requestId);
	});

	it("lists nothing without a user, or for someone who does not see their own details", async () => {
		await requestBankAccount(worker, "2027-01-01");

		await expect(
			listPersonalDetailsOwnRequests({
				organizationId,
				employeeId: worker.employeeId,
				now,
			}),
		).resolves.toEqual([]);
		// Not an employee of the organization: refused, which lists nothing.
		const outsider = await fixture.seedEmployee({
			organizationId: await fixture.createOrganization(),
		});
		await expect(listed(outsider)).resolves.toEqual([]);
	});

	it("never lists another employee's requests, or the employee's requests in another organization", async () => {
		const colleague = await fixture.seedEmployee({ organizationId });
		await requestBankAccount(colleague, "2027-01-01");
		const own = await requestBankAccount(worker, "2027-02-01");

		// The same user is also an employee of a second organization, with a request there.
		const otherOrganizationId = await fixture.createOrganization();
		await fixture.seedEmployee({ organizationId: otherOrganizationId, role: "admin" });
		const workerElsewhere = await alsoEmployeeIn(worker.userId, otherOrganizationId);
		const elsewhere = await requestPersonalDetailsChange(
			{
				organizationId: otherOrganizationId,
				actorUserId: worker.userId,
				part: "bank_account",
				validFrom: "2027-03-01",
				value: ERIKA,
			},
			{ clock },
		);

		expect((await listed(worker)).map((item) => item.id)).toEqual([own.requestId]);
		const inOther = await listPersonalDetailsOwnRequests({
			organizationId: otherOrganizationId,
			employeeId: workerElsewhere,
			userId: worker.userId,
			now,
		});
		expect(inOther.map((item) => item.id)).toEqual([elsewhere.requestId]);
		// The user's employee in this organization, read in the other one, where they have a request.
		await expect(
			listPersonalDetailsOwnRequests({
				organizationId: otherOrganizationId,
				employeeId: worker.employeeId,
				userId: worker.userId,
				now,
			}),
		).resolves.toEqual([]);
	});

	it("lists nothing when the user's own employee in the organization is not the given employee", async () => {
		await requestBankAccount(worker, "2027-01-01");
		const colleague = await fixture.seedEmployee({ organizationId });
		const otherOrganizationId = await fixture.createOrganization();
		await fixture.seedEmployee({ organizationId: otherOrganizationId, role: "admin" });
		const workerElsewhere = await alsoEmployeeIn(worker.userId, otherOrganizationId);

		for (const mismatched of [
			// Another employee of the same organization.
			{ organizationId, employeeId: colleague.employeeId },
			// The user's employee in the other organization, read in this one.
			{ organizationId, employeeId: workerElsewhere },
		]) {
			await expect(
				listPersonalDetailsOwnRequests({ ...mismatched, userId: worker.userId, now }),
			).resolves.toEqual([]);
		}
	});

	it("reads on the caller's transaction", async () => {
		const open = await requestBankAccount(worker, "2027-01-01");

		let inTransaction: unknown;
		await db
			.transaction(async (tx) => {
				await tx.execute(
					sql`update personal_details_change_request set status = 'withdrawn', decided_at = now()
					    where id = ${open.requestId}`,
				);
				inTransaction = await listPersonalDetailsOwnRequests({
					organizationId,
					employeeId: worker.employeeId,
					userId: worker.userId,
					now,
					database: tx,
				});
				tx.rollback();
			})
			.catch((error: unknown) => {
				if (!(error instanceof TransactionRollbackError)) throw error;
			});

		// The transaction saw its own uncommitted change; the rollback undid it.
		expect(inTransaction).toEqual([
			expect.objectContaining({ id: open.requestId, status: "withdrawn" }),
		]);
		expect(await listed(worker)).toEqual([expect.objectContaining({ status: "pending" })]);
	});

	/** Makes the user an employee of another organization too, as the fixture seeds one. */
	async function alsoEmployeeIn(userId: string, otherOrganizationId: string): Promise<string> {
		const createdAt = new Date("2026-01-01T00:00:00Z");
		const employeeId = randomUUID();
		await fixture.pool.query(
			`insert into member (id, organization_id, user_id, role, status, created_at)
			 values ($1, $2, $3, 'member', 'approved', $4)`,
			[randomUUID(), otherOrganizationId, userId, createdAt],
		);
		await fixture.pool.query(
			`insert into employee
			 (id, user_id, organization_id, role, is_active, start_date, updated_at, engagement_kind)
			 values ($1, $2, $3, 'employee', true, $4, $4, 'employee')`,
			[employeeId, userId, otherOrganizationId, createdAt],
		);
		await fixture.pool.query(
			`insert into employee_employment_period
			 (organization_id, employee_id, status, started_at, start_provenance, engagement_kind)
			 values ($1, $2, 'open', $3, 'recorded', 'employee')`,
			[otherOrganizationId, employeeId, createdAt],
		);
		return employeeId;
	}
});
