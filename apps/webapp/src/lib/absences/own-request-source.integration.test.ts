/**
 * The absence source of My Requests on PostgreSQL (#2236, spec #2233,
 * Approvals ADR 0006): the employee's own absence requests as typed facts, the
 * category's name and the inclusive range of plain dates, with their status,
 * actions and decision reason as My Requests has always shown them.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/absences/own-request-source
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
import { listAbsenceOwnRequests } from "./own-request-source";

interface AbsenceRow {
	employee: SeededEmployee;
	categoryId: string;
	startDate: string;
	endDate: string;
	status: "pending" | "approved" | "rejected";
	createdAt: string;
	updatedAt?: string;
	approvedAt?: string | null;
	rejectionReason?: string | null;
	/** The organization stored on the row; the employee's own when omitted. */
	organizationId?: string;
}

describe("absence source of My Requests", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let worker: SeededEmployee;
	let vacation: string;
	const now = parseInstant("2026-12-06T12:00:00Z");

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		organizationId = await fixture.createOrganization();
		worker = await fixture.seedEmployee({ organizationId });
		vacation = await category(organizationId, "Vacation");
	});

	async function category(inOrganization: string, name: string): Promise<string> {
		const id = randomUUID();
		await fixture.pool.query(
			`insert into absence_category (id, organization_id, type, name, updated_at)
			 values ($1, $2, 'vacation', $3, now())`,
			[id, inOrganization, name],
		);
		return id;
	}

	async function absence(row: AbsenceRow): Promise<string> {
		const id = randomUUID();
		await fixture.pool.query(
			`insert into absence_entry
			 (id, employee_id, organization_id, category_id, start_date, end_date, status,
			  approved_at, rejection_reason, created_at, updated_at)
			 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			[
				id,
				row.employee.employeeId,
				row.organizationId ?? organizationId,
				row.categoryId,
				row.startDate,
				row.endDate,
				row.status,
				row.approvedAt ?? null,
				row.rejectionReason ?? null,
				row.createdAt,
				row.updatedAt ?? row.createdAt,
			],
		);
		return id;
	}

	function listed(employee: SeededEmployee = worker, inOrganization = organizationId) {
		return listAbsenceOwnRequests({
			organizationId: inOrganization,
			employeeId: employee.employeeId,
			now,
		});
	}

	it("lists each absence request with its category and plain-date range, status, actions and decision reason", async () => {
		const sick = await category(organizationId, "Sick leave");
		const pending = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-12-21",
			endDate: "2026-12-24",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});
		const approved = await absence({
			employee: worker,
			categoryId: sick,
			startDate: "2026-11-02",
			endDate: "2026-11-02",
			status: "approved",
			createdAt: "2026-11-02T07:00:00Z",
			updatedAt: "2026-11-03T10:00:00Z",
			approvedAt: "2026-11-02T08:30:00Z",
		});
		const rejected = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-08-10",
			endDate: "2026-08-14",
			status: "rejected",
			createdAt: "2026-07-01T09:00:00Z",
			updatedAt: "2026-07-03T10:00:00Z",
			approvedAt: "2026-07-02T15:00:00Z",
			rejectionReason: "Team is short that week",
		});

		const items = await listed();

		expect(items).toEqual([
			{
				sourceType: "absence",
				id: pending,
				status: "pending",
				submittedAt: "2026-12-01T09:00:00Z",
				resolvedAt: null,
				decisionReason: null,
				actions: ["cancel", "view"],
				href: "/absences",
				facts: { categoryName: "Vacation", startDate: "2026-12-21", endDate: "2026-12-24" },
			},
			{
				sourceType: "absence",
				id: approved,
				status: "approved",
				submittedAt: "2026-11-02T07:00:00Z",
				resolvedAt: "2026-11-02T08:30:00Z",
				decisionReason: null,
				actions: ["view"],
				href: "/absences",
				facts: { categoryName: "Sick leave", startDate: "2026-11-02", endDate: "2026-11-02" },
			},
			{
				sourceType: "absence",
				id: rejected,
				status: "rejected",
				submittedAt: "2026-07-01T09:00:00Z",
				resolvedAt: "2026-07-02T15:00:00Z",
				decisionReason: "Team is short that week",
				// A rejected absence asks the employee for a fix, as My Requests has always offered.
				actions: ["fix", "view"],
				href: "/absences",
				facts: { categoryName: "Vacation", startDate: "2026-08-10", endDate: "2026-08-14" },
			},
		]);
	});

	it("dates a rejection without a decision time by its last update", async () => {
		const rejected = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-08-10",
			endDate: "2026-08-10",
			status: "rejected",
			createdAt: "2026-07-01T09:00:00Z",
			updatedAt: "2026-07-04T11:00:00Z",
			approvedAt: null,
		});

		expect(await listed()).toEqual([
			expect.objectContaining({ id: rejected, resolvedAt: "2026-07-04T11:00:00Z" }),
		]);
	});

	it("never lists a colleague's absences, or ones stored under another organization", async () => {
		const colleague = await fixture.seedEmployee({ organizationId });
		await absence({
			employee: colleague,
			categoryId: vacation,
			startDate: "2026-12-21",
			endDate: "2026-12-21",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});
		const otherOrganizationId = await fixture.createOrganization();
		await absence({
			employee: worker,
			categoryId: await category(otherOrganizationId, "Elsewhere"),
			organizationId: otherOrganizationId,
			startDate: "2026-12-22",
			endDate: "2026-12-22",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});
		const own = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-12-23",
			endDate: "2026-12-23",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});

		expect((await listed()).map((item) => item.id)).toEqual([own]);
		// Read in the other organization, the employee is not its own: nothing is listed.
		expect(await listed(worker, otherOrganizationId)).toEqual([]);
	});

	it("names a category only from the organization's own categories, and still lists a request whose category is another organization's", async () => {
		const otherOrganizationId = await fixture.createOrganization();
		const foreignCategory = await category(otherOrganizationId, "Foreign sabbatical");
		const foreign = await absence({
			employee: worker,
			categoryId: foreignCategory,
			startDate: "2026-12-21",
			endDate: "2026-12-22",
			status: "pending",
			createdAt: "2026-12-02T09:00:00Z",
		});
		const own = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-12-28",
			endDate: "2026-12-28",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});

		const items = await listed();

		expect(items.map((item) => [item.id, item.facts])).toEqual([
			[foreign, { categoryName: null, startDate: "2026-12-21", endDate: "2026-12-22" }],
			[own, { categoryName: "Vacation", startDate: "2026-12-28", endDate: "2026-12-28" }],
		]);
		expect(JSON.stringify(items)).not.toContain("Foreign sabbatical");
	});

	it("lists the latest 100 absence requests", async () => {
		await fixture.pool.query(
			`insert into absence_entry
			 (employee_id, organization_id, category_id, start_date, end_date, status, created_at, updated_at)
			 select $1, $2, $3, '2026-01-05', '2026-01-05', 'approved',
			        timestamptz '2026-01-01T00:00:00Z' + make_interval(mins => n),
			        timestamptz '2026-01-01T00:00:00Z' + make_interval(mins => n)
			 from generate_series(1, 101) as n`,
			[worker.employeeId, organizationId, vacation],
		);

		const items = await listed();

		expect(items).toHaveLength(100);
		expect(items.at(0)?.submittedAt).toBe("2026-01-01T01:41:00Z");
		expect(items.at(-1)?.submittedAt).toBe("2026-01-01T00:02:00Z");
	});

	it("reads on the caller's transaction", async () => {
		const pending = await absence({
			employee: worker,
			categoryId: vacation,
			startDate: "2026-12-21",
			endDate: "2026-12-21",
			status: "pending",
			createdAt: "2026-12-01T09:00:00Z",
		});

		let inTransaction: unknown;
		await db
			.transaction(async (tx) => {
				await tx.execute(
					sql`update absence_entry set status = 'approved', approved_at = now() where id = ${pending}`,
				);
				inTransaction = await listAbsenceOwnRequests({
					organizationId,
					employeeId: worker.employeeId,
					now,
					database: tx,
				});
				tx.rollback();
			})
			.catch((error: unknown) => {
				if (!(error instanceof TransactionRollbackError)) throw error;
			});

		expect(inTransaction).toEqual([expect.objectContaining({ id: pending, status: "approved" })]);
		expect(await listed()).toEqual([expect.objectContaining({ status: "pending" })]);
	});
});
