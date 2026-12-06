import "server-only";

import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
	approvalRequest,
	travelExpenseReport,
	travelExpenseReportAdjustment,
	travelExpenseReportCycleClosure,
	travelExpenseReportItem,
} from "@/db/schema";
import { TRAVEL_EXPENSE_REPORT_SOURCE_TYPE } from "@/lib/approvals/evidence/travel-expense-report-store";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type {
	ExpenseReportFacts,
	ExpenseReportOwnRequest,
} from "@/lib/self-service-requests/own-request";

type Database = NonNullable<OwnRequestSourceInput["database"]>;

/** The latest reports listed, as My Requests always has. */
const REPORT_LIMIT = 100;

/** Closures that send a report back to its employee with a reviewer's note. */
const NOTED_CLOSURE_KINDS = ["returned", "reopened"] as const;

const reportColumns = {
	id: true,
	kind: true,
	status: true,
	tripPurpose: true,
	tripStartDate: true,
	tripEndDate: true,
	submissionCount: true,
	submittedAt: true,
	decidedAt: true,
	createdAt: true,
} as const;

type ReportRow = Pick<typeof travelExpenseReport.$inferSelect, keyof typeof reportColumns>;
type StandaloneExpense = Pick<
	typeof travelExpenseReportItem.$inferSelect,
	"type" | "description" | "mileageRoute"
>;

/**
 * My Requests' expense report source (#2240, Approvals ADR 0006): the employee's latest expense
 * reports once submitted, as typed facts. Each is named by its trip purpose or its expense's
 * description or route; an adjustment report copies its original's name and days, so it also
 * names the report it adjusts. A returned report waits for the employee's fix and carries the
 * reviewer's note on its current cycle; a rejected one is final, with the rejection's reason.
 * Withdrawal stays on the report page, so no report here offers cancellation.
 */
export async function listExpenseReportOwnRequests(
	input: OwnRequestSourceInput,
): Promise<ExpenseReportOwnRequest[]> {
	const database = input.database ?? db;
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const rows = await database.query.travelExpenseReport.findMany({
		columns: reportColumns,
		where: and(
			eq(travelExpenseReport.organizationId, scope.organizationId),
			eq(travelExpenseReport.employeeId, scope.employeeId),
			ne(travelExpenseReport.status, "draft"),
		),
		orderBy: [desc(travelExpenseReport.createdAt)],
		limit: REPORT_LIMIT,
	});
	if (rows.length === 0) return [];
	// One after another: a caller's transaction shares one PostgreSQL connection.
	const returnNotes = await readReturnNotes(database, scope.organizationId, rows);
	const rejectionReasons = await readRejectionReasons(database, scope.organizationId, rows);
	const expenses = await readStandaloneExpenses(database, scope.organizationId, rows);
	const adjustmentLinks = await readAdjustmentLinks(database, scope.organizationId, rows);
	const adjusted = await nameAdjustedReports(database, scope, rows, expenses, adjustmentLinks);

	return rows.map((row) => {
		const status = row.status === "submitted" || row.status === "draft" ? "pending" : row.status;
		const expense = expenses.get(row.id);
		const adjustmentOf = adjusted.get(row.id);
		const facts: ExpenseReportFacts = {
			title: reportTitle(row, expense),
			reportKind: row.kind,
			itemType: row.kind === "standalone" ? (expense?.type ?? null) : null,
			startDate: row.tripStartDate,
			endDate: row.tripEndDate,
			...(adjustmentOf ? { adjustmentOf } : {}),
		};
		return {
			sourceType: "travel_expense_report",
			id: row.id,
			status,
			submittedAt: instantFromDate(row.submittedAt ?? row.createdAt).toString(),
			resolvedAt: row.decidedAt ? instantFromDate(row.decidedAt).toString() : null,
			decisionReason:
				status === "returned"
					? (returnNotes.get(row.id) ?? null)
					: status === "rejected"
						? (rejectionReasons.get(row.id) ?? null)
						: null,
			actions: status === "returned" ? ["fix", "view"] : ["view"],
			href: `/travel-expenses/reports/${row.id}`,
			facts,
		};
	});
}

/** A report's name: its trip purpose, or its (only) expense's description or route; null if none. */
function reportTitle(row: ReportRow, expense: StandaloneExpense | undefined): string | null {
	return (
		(row.kind === "trip"
			? row.tripPurpose?.trim()
			: expense?.description?.trim() || expense?.mileageRoute?.trim()) || null
	);
}

/** The (only) expense of each standalone report, which names it: its type, description or route. */
async function readStandaloneExpenses(
	database: Database,
	organizationId: string,
	rows: readonly ReportRow[],
) {
	const expenses = new Map<string, StandaloneExpense>();
	const standalone = rows.filter((row) => row.kind === "standalone");
	if (standalone.length === 0) return expenses;
	const items = await database.query.travelExpenseReportItem.findMany({
		columns: { reportId: true, type: true, description: true, mileageRoute: true },
		where: and(
			eq(travelExpenseReportItem.organizationId, organizationId),
			inArray(
				travelExpenseReportItem.reportId,
				standalone.map((row) => row.id),
			),
		),
		orderBy: [asc(travelExpenseReportItem.position)],
	});
	for (const { reportId, ...item } of items) {
		if (!expenses.has(reportId)) expenses.set(reportId, item);
	}
	return expenses;
}

/** Which of these reports are adjustment reports (#615), mapped to the report each adjusts. */
async function readAdjustmentLinks(
	database: Database,
	organizationId: string,
	rows: readonly ReportRow[],
) {
	const adjustments = await database.query.travelExpenseReportAdjustment.findMany({
		columns: { reportId: true, originalReportId: true },
		where: and(
			eq(travelExpenseReportAdjustment.organizationId, organizationId),
			inArray(
				travelExpenseReportAdjustment.reportId,
				rows.map((row) => row.id),
			),
		),
	});
	return new Map(adjustments.map((link) => [link.reportId, link.originalReportId]));
}

/**
 * The report each adjustment adjusts, named as that report is. An original beyond the listed
 * reports is read by id, still only among the employee's own; one that cannot be read, or has no
 * name, is named null.
 */
async function nameAdjustedReports(
	database: Database,
	scope: { organizationId: string; employeeId: string },
	rows: readonly ReportRow[],
	listedExpenses: ReadonlyMap<string, StandaloneExpense>,
	links: ReadonlyMap<string, string>,
) {
	const adjusted = new Map<string, NonNullable<ExpenseReportFacts["adjustmentOf"]>>();
	if (links.size === 0) return adjusted;
	const reports = new Map(rows.map((row) => [row.id, row]));
	const expenses = new Map(listedExpenses);
	const unlisted = [...new Set(links.values())].filter((id) => !reports.has(id));
	if (unlisted.length > 0) {
		const originals = await database.query.travelExpenseReport.findMany({
			columns: reportColumns,
			where: and(
				eq(travelExpenseReport.organizationId, scope.organizationId),
				eq(travelExpenseReport.employeeId, scope.employeeId),
				inArray(travelExpenseReport.id, unlisted),
			),
		});
		for (const original of originals) reports.set(original.id, original);
		const originalExpenses = await readStandaloneExpenses(
			database,
			scope.organizationId,
			originals,
		);
		for (const [id, expense] of originalExpenses) expenses.set(id, expense);
	}
	for (const [reportId, originalReportId] of links) {
		const original = reports.get(originalReportId);
		adjusted.set(reportId, {
			reportId: originalReportId,
			title: original ? reportTitle(original, expenses.get(original.id)) : null,
		});
	}
	return adjusted;
}

/**
 * The reviewer's note on each returned report's current submission cycle: a reviewer returned
 * it, or an approver reopened its approval for correction (both leave the report "returned").
 */
async function readReturnNotes(
	database: Database,
	organizationId: string,
	rows: readonly ReportRow[],
) {
	const notes = new Map<string, string>();
	const returned = rows.filter((row) => row.status === "returned");
	if (returned.length === 0) return notes;
	const closures = await database.query.travelExpenseReportCycleClosure.findMany({
		columns: { reportId: true, submissionCycle: true, note: true },
		where: and(
			eq(travelExpenseReportCycleClosure.organizationId, organizationId),
			inArray(travelExpenseReportCycleClosure.kind, [...NOTED_CLOSURE_KINDS]),
			inArray(
				travelExpenseReportCycleClosure.reportId,
				returned.map((row) => row.id),
			),
		),
	});
	for (const row of returned) {
		const closure = closures.find(
			(candidate) =>
				candidate.reportId === row.id && candidate.submissionCycle === row.submissionCount,
		);
		if (closure?.note) notes.set(row.id, closure.note);
	}
	return notes;
}

/**
 * The reason of the final rejection behind each rejected report. Returning or withdrawing a cycle
 * also marks its approval request rejected; those requests are named by the cycle's closure and
 * skipped, so a final rejection without a reason shows none.
 */
async function readRejectionReasons(
	database: Database,
	organizationId: string,
	rows: readonly ReportRow[],
) {
	const reasons = new Map<string, string>();
	const reportIds = rows.filter((row) => row.status === "rejected").map((row) => row.id);
	if (reportIds.length === 0) return reasons;
	const requests = await database.query.approvalRequest.findMany({
		columns: { id: true, entityId: true, rejectionReason: true },
		where: and(
			eq(approvalRequest.organizationId, organizationId),
			eq(approvalRequest.entityType, TRAVEL_EXPENSE_REPORT_SOURCE_TYPE),
			eq(approvalRequest.status, "rejected"),
			inArray(approvalRequest.entityId, reportIds),
		),
		orderBy: [desc(approvalRequest.createdAt)],
	});
	const closures = await database.query.travelExpenseReportCycleClosure.findMany({
		columns: { approvalRequestId: true },
		where: and(
			eq(travelExpenseReportCycleClosure.organizationId, organizationId),
			inArray(travelExpenseReportCycleClosure.reportId, reportIds),
		),
	});
	const closedRequestIds = new Set(closures.map((closure) => closure.approvalRequestId));
	const decided = new Set<string>();
	for (const request of requests) {
		if (closedRequestIds.has(request.id) || decided.has(request.entityId)) continue;
		decided.add(request.entityId);
		if (request.rejectionReason) reasons.set(request.entityId, request.rejectionReason);
	}
	return reasons;
}
