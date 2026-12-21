/**
 * The earlier expense claims source of My Requests on PostgreSQL (#2239, spec
 * #2233, Approvals ADR 0006): the employee's own legacy travel expense claims,
 * once submitted, as typed facts: claim type, destination, amount and currency.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/travel-expenses/earlier-claim-own-request-source
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { listEarlierExpenseClaimOwnRequests } from "./earlier-claim-own-request-source";

interface ClaimRow {
	organizationId?: string;
	type?: "receipt" | "mileage" | "per_diem";
	status: "draft" | "submitted" | "approved" | "rejected";
	destinationCity?: string | null;
	destinationCountry?: string | null;
	/** The calculated amount and currency, which the claim is reimbursed in. */
	amount?: string;
	currency?: string;
	/** What the employee entered, before conversion; the calculated pair when omitted. */
	original?: { amount: string; currency: string };
	createdAt?: string;
	submittedAt?: string | null;
	decidedAt?: string | null;
}

describe("earlier expense claims source of My Requests", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let approver: SeededEmployee;
	let worker: SeededEmployee;
	const now = parseInstant("2026-12-06T12:00:00Z");

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		approver = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	function listed(employee: SeededEmployee, inOrganization = organizationId) {
		return listEarlierExpenseClaimOwnRequests({
			organizationId: inOrganization,
			employeeId: employee.employeeId,
			userId: employee.userId,
			now,
		});
	}

	/** A legacy claim as its retired actions stored it; timestamps are UTC. */
	async function claim(employee: SeededEmployee, row: ClaimRow): Promise<string> {
		const id = randomUUID();
		const amount = row.amount ?? "120.50";
		const currency = row.currency ?? "EUR";
		await fixture.pool.query(
			`insert into travel_expense_claim
			 (id, organization_id, employee_id, type, status, trip_start, trip_end,
			  trip_start_date, trip_end_date, trip_date_time_zone, destination_city, destination_country,
			  original_currency, original_amount, calculated_currency, calculated_amount,
			  submitted_at, decided_at, created_at, created_by, updated_at)
			 values ($1, $2, $3, $4, $5, '2026-03-28T23:00:00', '2026-03-31T21:59:59',
			  '2026-03-29', '2026-03-31', 'Europe/Berlin', $6, $7,
			  $14, $15, $8, $9,
			  $10, $11, $12, $13, $12)`,
			[
				id,
				row.organizationId ?? organizationId,
				employee.employeeId,
				row.type ?? "receipt",
				row.status,
				row.destinationCity === undefined ? "Hamburg" : row.destinationCity,
				row.destinationCountry === undefined ? "DE" : row.destinationCountry,
				currency,
				amount,
				row.submittedAt === undefined ? "2026-04-01T08:00:00" : row.submittedAt,
				row.decidedAt ?? null,
				row.createdAt ?? "2026-04-01T07:00:00",
				employee.userId,
				row.original?.currency ?? currency,
				row.original?.amount ?? amount,
			],
		);
		return id;
	}

	/** An approver's decision as the legacy decision recorded it: a rejection's reason, an approval's note. */
	async function decision(
		claimId: string,
		input: {
			action: "approved" | "rejected";
			reason?: string;
			comment?: string;
			at: string;
			/** The log's own organization; the claim's by default. */
			organizationId?: string;
		},
	) {
		await fixture.pool.query(
			`insert into travel_expense_decision_log
			 (claim_id, organization_id, actor_employee_id, approver_id, action, reason, comment, created_at)
			 values ($1, $2, $3, $3, $4, $5, $6, $7)`,
			[
				claimId,
				input.organizationId ?? organizationId,
				approver.employeeId,
				input.action,
				input.reason ?? null,
				input.comment ?? null,
				input.at,
			],
		);
	}

	it("lists each submitted claim with its type, destination, amount and currency, never a draft", async () => {
		await claim(worker, { status: "draft", submittedAt: null });
		const submitted = await claim(worker, {
			status: "submitted",
			type: "mileage",
			destinationCity: "München",
			destinationCountry: "DE",
			amount: "42.00",
			submittedAt: "2026-04-02T08:15:00",
		});
		const approved = await claim(worker, {
			status: "approved",
			type: "per_diem",
			destinationCity: "Zürich",
			destinationCountry: "CH",
			amount: "1234.05",
			currency: "CHF",
			submittedAt: "2026-04-03T09:00:00",
			decidedAt: "2026-04-04T10:30:00",
		});
		const rejected = await claim(worker, {
			status: "rejected",
			destinationCity: null,
			destinationCountry: null,
			amount: "0.99",
			submittedAt: "2026-04-05T09:00:00",
			decidedAt: "2026-04-06T11:00:00",
		});

		const items = await listed(worker);

		expect(items.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
			[
				{
					sourceType: "travel_expense_claim",
					id: submitted,
					status: "pending",
					submittedAt: "2026-04-02T08:15:00Z",
					resolvedAt: null,
					decisionReason: null,
					actions: ["view"],
					href: `/travel-expenses/${submitted}`,
					facts: {
						claimType: "mileage",
						destinationCity: "München",
						destinationCountry: "DE",
						amount: "42.00",
						currency: "EUR",
					},
				},
				{
					sourceType: "travel_expense_claim",
					id: approved,
					status: "approved",
					submittedAt: "2026-04-03T09:00:00Z",
					resolvedAt: "2026-04-04T10:30:00Z",
					decisionReason: null,
					actions: ["view"],
					href: `/travel-expenses/${approved}`,
					facts: {
						claimType: "per_diem",
						destinationCity: "Zürich",
						destinationCountry: "CH",
						amount: "1234.05",
						currency: "CHF",
					},
				},
				{
					sourceType: "travel_expense_claim",
					id: rejected,
					status: "rejected",
					submittedAt: "2026-04-05T09:00:00Z",
					resolvedAt: "2026-04-06T11:00:00Z",
					decisionReason: null,
					// A rejected claim is final: viewed, never fixed.
					actions: ["view"],
					href: `/travel-expenses/${rejected}`,
					facts: {
						claimType: "receipt",
						destinationCity: null,
						destinationCountry: null,
						amount: "0.99",
						currency: "EUR",
					},
				},
			].toSorted((a, b) => a.id.localeCompare(b.id)),
		);
	});

	it("gives a converted claim's calculated amount and currency, never what was entered", async () => {
		const converted = await claim(worker, {
			status: "approved",
			decidedAt: "2026-04-04T10:30:00",
			original: { amount: "150.00", currency: "USD" },
			amount: "138.27",
			currency: "EUR",
		});

		expect(await listed(worker)).toEqual([
			expect.objectContaining({
				id: converted,
				facts: expect.objectContaining({ amount: "138.27", currency: "EUR" }),
			}),
		]);
	});

	it("reads a claim submitted without a recorded submission time as submitted when created", async () => {
		const unrecorded = await claim(worker, {
			status: "submitted",
			submittedAt: null,
			createdAt: "2026-03-30T06:45:00",
		});

		expect(await listed(worker)).toEqual([
			expect.objectContaining({ id: unrecorded, submittedAt: "2026-03-30T06:45:00Z" }),
		]);
	});

	it("gives the latest decision's reason, else its note, as the decision reason", async () => {
		const rejected = await claim(worker, { status: "rejected", decidedAt: "2026-04-06T11:00:00" });
		await decision(rejected, {
			action: "approved",
			comment: "An earlier note",
			at: "2026-04-05T11:00:00",
		});
		await decision(rejected, {
			action: "rejected",
			reason: "Missing the hotel receipt",
			comment: "Ignored beside a reason",
			at: "2026-04-06T11:00:00",
		});
		const approved = await claim(worker, { status: "approved", decidedAt: "2026-04-07T11:00:00" });
		await decision(approved, { action: "approved", comment: "Fine", at: "2026-04-07T11:00:00" });

		const reasons = Object.fromEntries(
			(await listed(worker)).map((item) => [item.id, item.decisionReason]),
		);

		expect(reasons).toEqual({
			[rejected]: "Missing the hotel receipt",
			[approved]: "Fine",
		});
	});

	it("never reads a decision recorded under another organization as the claim's reason", async () => {
		const rejected = await claim(worker, { status: "rejected", decidedAt: "2026-04-06T11:00:00" });
		await decision(rejected, {
			action: "rejected",
			reason: "Missing the hotel receipt",
			at: "2026-04-06T11:00:00",
		});
		// A later log on the same claim, but filed under another tenant.
		await decision(rejected, {
			action: "rejected",
			reason: "Another tenant's words",
			at: "2026-04-07T11:00:00",
			organizationId: await fixture.createOrganization(),
		});

		expect(await listed(worker)).toEqual([
			expect.objectContaining({ id: rejected, decisionReason: "Missing the hotel receipt" }),
		]);
	});

	it("never lists another employee's claims, or the employee's claims in another organization", async () => {
		const colleague = await fixture.seedEmployee({ organizationId });
		await claim(colleague, { status: "submitted" });
		const own = await claim(worker, { status: "submitted" });
		const otherOrganizationId = await fixture.createOrganization();
		const elsewhere = await claim(worker, {
			status: "submitted",
			organizationId: otherOrganizationId,
		});

		expect((await listed(worker)).map((item) => item.id)).toEqual([own]);
		expect((await listed(worker, otherOrganizationId)).map((item) => item.id)).toEqual([elsewhere]);
		expect(await listed(colleague, otherOrganizationId)).toEqual([]);
	});
});
