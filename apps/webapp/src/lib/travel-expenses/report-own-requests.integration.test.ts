/**
 * The expense report source of My Requests on PostgreSQL (#2240, spec #2233, Approvals ADR 0006):
 * the employee's own submitted expense reports as typed facts. Drafts stay out, a returned report
 * carries its current cycle's return or reopen note and asks for a fix, a rejection shows only the
 * final decision's reason, an adjustment names the report it adjusts, and nothing crosses
 * employees or organizations.
 *
 * Local contract: bun run --filter webapp test:integration src/lib/travel-expenses/report-own-requests
 */

import { sql, TransactionRollbackError } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import { listExpenseReportOwnRequests } from "./report-own-requests";

const admin = integrationAdminPool();
const ORG = "t2240-org";
const OTHER_ORG = "t2240-other";
const NOW = parseInstant("2026-11-20T12:00:00Z");
const ids = {
	requester: "e2240000-0000-4000-8000-000000000001",
	reviewer: "e2240000-0000-4000-8000-000000000002",
	colleague: "e2240000-0000-4000-8000-000000000003",
	foreigner: "e2240000-0000-4000-8000-000000000004",
	draft: "e2240100-0000-4000-8000-000000000001",
	submitted: "e2240100-0000-4000-8000-000000000002",
	returned: "e2240100-0000-4000-8000-000000000003",
	reopened: "e2240100-0000-4000-8000-000000000004",
	rejected: "e2240100-0000-4000-8000-000000000005",
	rejectedSilently: "e2240100-0000-4000-8000-000000000006",
	colleagues: "e2240100-0000-4000-8000-000000000007",
	foreign: "e2240100-0000-4000-8000-000000000008",
	approved: "e2240100-0000-4000-8000-000000000009",
	adjustment: "e2240100-0000-4000-8000-00000000000a",
	trip: "e2240100-0000-4000-8000-00000000000b",
	tripOneDay: "e2240100-0000-4000-8000-00000000000c",
	unlistedOriginal: "e2240100-0000-4000-8000-00000000000d",
	adjustmentOfUnlisted: "e2240100-0000-4000-8000-00000000000e",
	adjustmentOfColleagues: "e2240100-0000-4000-8000-00000000000f",
	withdrawn: "e2240100-0000-4000-8000-000000000010",
	resubmitted: "e2240100-0000-4000-8000-000000000011",
	uncommitted: "e2240100-0000-4000-8000-000000000012",
} as const;

async function cleanup() {
	await admin.query("delete from organization where id in ($1, $2)", [ORG, OTHER_ORG]);
	await admin.query('delete from "user" where id like $1', ["t2240-%"]);
}

async function report(
	id: string,
	input: {
		status: "draft" | "submitted" | "returned" | "approved" | "rejected";
		submissionCount?: number;
		employeeId?: string;
		organizationId?: string;
		/** A trip report with this purpose and these stored travel days; standalone without it. */
		trip?: { purpose: string; start: string | null; end: string | null };
	},
) {
	const submitted = input.status !== "draft";
	const decided = submitted && input.status !== "submitted";
	await admin.query(
		`insert into travel_expense_report (id, organization_id, employee_id, kind, status, reimbursement_currency,
		   submission_count, submitted_at, decided_at, created_by, trip_purpose, trip_start_date, trip_end_date,
		   trip_time_zone)
		 values ($1, $2, $3, $4, $5, 'EUR', $6, $7, $8, 't2240-requester', $9, $10, $11, $12)`,
		[
			id,
			input.organizationId ?? ORG,
			input.employeeId ?? ids.requester,
			input.trip ? "trip" : "standalone",
			input.status,
			input.submissionCount ?? (submitted ? 1 : 0),
			submitted ? "2026-11-10T09:00:00Z" : null,
			decided ? "2026-11-12T09:00:00Z" : null,
			input.trip?.purpose ?? null,
			input.trip?.start ?? null,
			input.trip?.end ?? null,
			input.trip ? "Europe/Berlin" : null,
		],
	);
}

/** The report's (only) expense, which names a standalone report. */
async function expense(
	reportId: string,
	input: { type: "receipt" | "mileage"; description?: string; route?: string },
) {
	await admin.query(
		`insert into travel_expense_report_item (organization_id, report_id, type, position, description, mileage_route)
		 values ($1, $2, $3, 0, $4, $5)`,
		[ORG, reportId, input.type, input.description ?? null, input.route ?? null],
	);
}

/** Marks `reportId` as an adjustment (#615) of `originalReportId`, filed by the requester. */
async function adjustment(reportId: string, originalReportId: string) {
	await admin.query(
		`insert into travel_expense_report_adjustment (organization_id, report_id, original_report_id,
		   source_report_id, source_revision_id, reason, idempotency_key, created_by_employee_id, created_by_user_id)
		 values ($1, $2, $3, $3, gen_random_uuid(), 'Hotel was cheaper', $4, $5, 't2240-requester')`,
		[ORG, reportId, originalReportId, `t2240-${reportId}`, ids.requester],
	);
}

/**
 * One cycle's approval request. Returning or withdrawing a cycle also leaves it `rejected`: with
 * the note on a return, without a reason on a withdrawal.
 */
async function approvalRequest(
	reportId: string,
	input: { status: "approved" | "rejected"; reason: string | null; createdAt: string },
) {
	const { rows } = await admin.query<{ id: string }>(
		`insert into approval_request (organization_id, entity_type, entity_id, requested_by, approver_id,
		   status, rejection_reason, created_at, updated_at)
		 values ($1, 'travel_expense_report', $2, $3, $4, $5, $6, $7, now())
		 returning id`,
		[ORG, reportId, ids.requester, ids.reviewer, input.status, input.reason, input.createdAt],
	);
	const id = rows[0]?.id;
	if (!id) throw new Error("no approval request");
	return id;
}

async function closure(
	reportId: string,
	input: {
		cycle: number;
		kind: "returned" | "reopened" | "withdrawn";
		note: string | null;
		approvalRequestId: string;
	},
) {
	await admin.query(
		`insert into travel_expense_report_cycle_closure (organization_id, report_id, submission_cycle, kind, note,
		   submitted_revision_id, approval_request_id, decision_evidence_id, actor_employee_id, actor_user_id)
		 values ($1, $2, $3, $4, $5, gen_random_uuid(), $6, $7, $8, $9)`,
		[
			ORG,
			reportId,
			input.cycle,
			input.kind,
			input.note,
			input.approvalRequestId,
			// A withdrawal is the employee's own, with no decision behind it.
			input.kind === "withdrawn" ? null : crypto.randomUUID(),
			input.kind === "withdrawn" ? ids.requester : ids.reviewer,
			input.kind === "withdrawn" ? "t2240-requester" : "t2240-reviewer",
		],
	);
}

/** The employee withdrew the cycle: its request is retired and the report is a draft again. */
async function withdrawCycle(reportId: string, cycle: number, at: string) {
	await closure(reportId, {
		cycle,
		kind: "withdrawn",
		note: null,
		approvalRequestId: await approvalRequest(reportId, {
			status: "rejected",
			reason: null,
			createdAt: at,
		}),
	});
}

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, created_at) values
		 ($1, 'Requests', $1, 'Europe/Berlin', now()), ($2, 'Other', $2, 'UTC', now())`,
		[ORG, OTHER_ORG],
	);
	for (const [name, organizationId] of [
		["requester", ORG],
		["reviewer", ORG],
		["colleague", ORG],
		["foreigner", OTHER_ORG],
	] as const) {
		await admin.query(
			'insert into "user" (id, name, email, created_at, updated_at) values ($1, $1, $2, now(), now())',
			[`t2240-${name}`, `t2240-${name}@example.test`],
		);
		await admin.query(
			"insert into employee (id, user_id, organization_id, role, updated_at) values ($1, $2, $3, 'employee', now())",
			[ids[name], `t2240-${name}`, organizationId],
		);
	}

	await report(ids.draft, { status: "draft" });
	await report(ids.submitted, { status: "submitted" });

	// Returned twice: only the current (second) cycle's note applies.
	await report(ids.returned, { status: "returned", submissionCount: 2 });
	await closure(ids.returned, {
		cycle: 1,
		kind: "returned",
		note: "Earlier return note",
		approvalRequestId: await approvalRequest(ids.returned, {
			status: "rejected",
			reason: "Earlier return note",
			createdAt: "2026-11-10T09:00:00Z",
		}),
	});
	await closure(ids.returned, {
		cycle: 2,
		kind: "returned",
		note: "Add the hotel receipt",
		approvalRequestId: await approvalRequest(ids.returned, {
			status: "rejected",
			reason: "Add the hotel receipt",
			createdAt: "2026-11-11T09:00:00Z",
		}),
	});

	// Approved, then reopened for correction: the report is returned with the reopen reason.
	await report(ids.reopened, { status: "returned" });
	await closure(ids.reopened, {
		cycle: 1,
		kind: "reopened",
		note: "The invoice shows the wrong dates",
		approvalRequestId: await approvalRequest(ids.reopened, {
			status: "approved",
			reason: null,
			createdAt: "2026-11-10T09:00:00Z",
		}),
	});

	// Returned once, then rejected with a reason, and once without one.
	for (const [reportId, finalReason] of [
		[ids.rejected, "Not a business trip"],
		[ids.rejectedSilently, null],
	] as const) {
		await report(reportId, { status: "rejected", submissionCount: 2 });
		await closure(reportId, {
			cycle: 1,
			kind: "returned",
			note: "Split the taxi receipts",
			approvalRequestId: await approvalRequest(reportId, {
				status: "rejected",
				reason: "Split the taxi receipts",
				createdAt: "2026-11-10T09:00:00Z",
			}),
		});
		await approvalRequest(reportId, {
			status: "rejected",
			reason: finalReason,
			createdAt: "2026-11-11T09:00:00Z",
		});
	}

	await report(ids.colleagues, { status: "submitted", employeeId: ids.colleague });
	await admin.query(
		`insert into travel_expense_report (id, organization_id, employee_id, kind, status, reimbursement_currency,
		   submission_count, submitted_at, created_by)
		 values ($1, $2, $3, 'standalone', 'submitted', 'EUR', 1, now(), 't2240-foreigner')`,
		[ids.foreign, OTHER_ORG, ids.foreigner],
	);
}

function listed(employeeId: string, organizationId = ORG) {
	return listExpenseReportOwnRequests({ organizationId, employeeId, now: NOW });
}

async function byId(employeeId = ids.requester) {
	return new Map((await listed(employeeId)).map((item) => [item.id, item]));
}

describe("expense report source of My Requests", () => {
	beforeEach(seed);
	afterAll(cleanup);

	it("lists submitted reports, never drafts, with the current cycle's note or the final rejection reason", async () => {
		const reports = await byId();

		expect([...reports.keys()].sort()).toEqual(
			[ids.submitted, ids.returned, ids.reopened, ids.rejected, ids.rejectedSilently].sort(),
		);
		expect(reports.get(ids.submitted)).toEqual({
			sourceType: "travel_expense_report",
			id: ids.submitted,
			status: "pending",
			submittedAt: "2026-11-10T09:00:00Z",
			resolvedAt: null,
			decisionReason: null,
			// Withdrawal stays on the report page: no cancellation here.
			actions: ["view"],
			href: `/travel-expenses/reports/${ids.submitted}`,
			facts: {
				title: null,
				reportKind: "standalone",
				itemType: null,
				startDate: null,
				endDate: null,
			},
		});
		expect(reports.get(ids.returned)).toMatchObject({
			status: "returned",
			resolvedAt: "2026-11-12T09:00:00Z",
			decisionReason: "Add the hotel receipt",
			actions: ["fix", "view"],
		});
		expect(reports.get(ids.reopened)).toMatchObject({
			status: "returned",
			decisionReason: "The invoice shows the wrong dates",
			actions: ["fix", "view"],
		});
		expect(reports.get(ids.rejected)).toMatchObject({
			status: "rejected",
			resolvedAt: "2026-11-12T09:00:00Z",
			decisionReason: "Not a business trip",
			actions: ["view"],
		});
		expect(reports.get(ids.rejectedSilently)).toMatchObject({
			status: "rejected",
			decisionReason: null,
			actions: ["view"],
		});
	});

	it("lists a plain approved report as decided, without a reason", async () => {
		await report(ids.approved, { status: "approved" });

		expect((await byId()).get(ids.approved)).toMatchObject({
			status: "approved",
			resolvedAt: "2026-11-12T09:00:00Z",
			decisionReason: null,
			actions: ["view"],
		});
	});

	it("leaves out a withdrawn report, and lists it again once resubmitted, with no reason", async () => {
		// Withdrawn: back to draft, its cycle's request retired as rejected without a reason.
		await report(ids.withdrawn, { status: "draft", submissionCount: 1 });
		await withdrawCycle(ids.withdrawn, 1, "2026-11-10T10:00:00Z");
		// Withdrawn once, then resubmitted and rejected without a reason.
		await report(ids.resubmitted, { status: "rejected", submissionCount: 2 });
		await withdrawCycle(ids.resubmitted, 1, "2026-11-09T10:00:00Z");
		await approvalRequest(ids.resubmitted, {
			status: "rejected",
			reason: null,
			createdAt: "2026-11-11T09:00:00Z",
		});

		const reports = await byId();

		expect(reports.has(ids.withdrawn)).toBe(false);
		expect(reports.get(ids.resubmitted)).toMatchObject({
			status: "rejected",
			decisionReason: null,
			actions: ["view"],
		});
	});

	it("names a single-expense report by its expense, with its item type and no travel days", async () => {
		await expense(ids.submitted, { type: "receipt", description: "Hotel Hamburg" });
		await expense(ids.returned, { type: "mileage", route: "Office – Customer" });

		const reports = await byId();

		expect(reports.get(ids.submitted)?.facts).toEqual({
			title: "Hotel Hamburg",
			reportKind: "standalone",
			itemType: "receipt",
			startDate: null,
			endDate: null,
		});
		expect(reports.get(ids.returned)?.facts).toEqual({
			title: "Office – Customer",
			reportKind: "standalone",
			itemType: "mileage",
			startDate: null,
			endDate: null,
		});
		// No expense yet: neither a name nor a type.
		expect(reports.get(ids.rejected)?.facts).toEqual({
			title: null,
			reportKind: "standalone",
			itemType: null,
			startDate: null,
			endDate: null,
		});
	});

	it("names a trip report by its purpose with its travel days, or the one day it has", async () => {
		await report(ids.trip, {
			status: "submitted",
			trip: { purpose: "Customer workshop", start: "2026-11-02", end: "2026-11-04" },
		});
		await report(ids.tripOneDay, {
			status: "submitted",
			trip: { purpose: "Trade fair", start: "2026-11-06", end: null },
		});

		const reports = await byId();

		expect(reports.get(ids.trip)?.facts).toEqual({
			title: "Customer workshop",
			reportKind: "trip",
			itemType: null,
			startDate: "2026-11-02",
			endDate: "2026-11-04",
		});
		expect(reports.get(ids.tripOneDay)?.facts).toEqual({
			title: "Trade fair",
			reportKind: "trip",
			itemType: null,
			startDate: "2026-11-06",
			endDate: null,
		});
	});

	it("marks an adjustment with the report it adjusts, named as that report is", async () => {
		await report(ids.approved, { status: "approved" });
		// An adjustment copies its original's expense, so both carry the same name.
		await report(ids.adjustment, { status: "submitted" });
		await expense(ids.approved, { type: "receipt", description: "Hotel Hamburg" });
		await expense(ids.adjustment, { type: "receipt", description: "Hotel Hamburg" });
		await adjustment(ids.adjustment, ids.approved);

		const reports = await byId();

		expect(reports.get(ids.approved)?.facts).not.toHaveProperty("adjustmentOf");
		expect(reports.get(ids.adjustment)).toMatchObject({
			status: "pending",
			facts: {
				title: "Hotel Hamburg",
				adjustmentOf: { reportId: ids.approved, title: "Hotel Hamburg" },
			},
		});
	});

	it("names an adjusted report that is not listed by reading it by id", async () => {
		// The original went back to draft, so it is not among the listed reports.
		await report(ids.unlistedOriginal, { status: "draft" });
		await report(ids.adjustmentOfUnlisted, { status: "submitted" });
		await expense(ids.unlistedOriginal, { type: "receipt", description: "Train to Berlin" });
		await expense(ids.adjustmentOfUnlisted, { type: "receipt", description: "Train to Berlin" });
		await adjustment(ids.adjustmentOfUnlisted, ids.unlistedOriginal);

		const reports = await byId();

		expect(reports.has(ids.unlistedOriginal)).toBe(false);
		expect(reports.get(ids.adjustmentOfUnlisted)?.facts).toEqual({
			title: "Train to Berlin",
			reportKind: "standalone",
			itemType: "receipt",
			startDate: null,
			endDate: null,
			adjustmentOf: { reportId: ids.unlistedOriginal, title: "Train to Berlin" },
		});
	});

	it("never names another employee's report that an adjustment points at", async () => {
		await expense(ids.colleagues, { type: "receipt", description: "Colleague hotel" });
		await report(ids.adjustmentOfColleagues, {
			status: "submitted",
			trip: { purpose: "Customer workshop", start: "2026-11-02", end: "2026-11-02" },
		});
		await adjustment(ids.adjustmentOfColleagues, ids.colleagues);

		const items = await listed(ids.requester);

		expect(items.find((item) => item.id === ids.adjustmentOfColleagues)?.facts).toMatchObject({
			adjustmentOf: { reportId: ids.colleagues, title: null },
		});
		expect(JSON.stringify(items)).not.toContain("Colleague hotel");
	});

	it("never lists another employee's or organization's reports", async () => {
		expect((await listed(ids.colleague)).map((item) => item.id)).toEqual([ids.colleagues]);
		expect(await listed(ids.requester, OTHER_ORG)).toEqual([]);
		expect((await listed(ids.foreigner, OTHER_ORG)).map((item) => item.id)).toEqual([ids.foreign]);
		expect(await listed(ids.foreigner)).toEqual([]);
	});

	it("reads on the caller's transaction", async () => {
		const rollback = new Error("rollback");
		let inTransaction: string[] = [];
		await db
			.transaction(async (tx) => {
				await tx.execute(
					sql`insert into travel_expense_report (id, organization_id, employee_id, kind, status,
					      reimbursement_currency, submission_count, submitted_at, created_by)
					    values (${ids.uncommitted}, ${ORG}, ${ids.requester}, 'standalone', 'submitted', 'EUR', 1,
					      now(), 't2240-requester')`,
				);
				inTransaction = (
					await listExpenseReportOwnRequests({
						organizationId: ORG,
						employeeId: ids.requester,
						now: NOW,
						database: tx,
					})
				).map((item) => item.id);
				throw rollback;
			})
			.catch((error: unknown) => {
				if (error !== rollback && !(error instanceof TransactionRollbackError)) throw error;
			});

		expect(inTransaction).toContain(ids.uncommitted);
		expect((await listed(ids.requester)).map((item) => item.id)).not.toContain(ids.uncommitted);
	});
});
