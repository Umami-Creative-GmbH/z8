import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";

import { db } from "@/db";
import {
	absenceEntry,
	approvalRequest,
	complianceException,
	travelExpenseClaim,
	travelExpenseDecisionLog,
	travelExpenseReport,
	travelExpenseReportAdjustment,
	travelExpenseReportCycleClosure,
	travelExpenseReportItem,
} from "@/db/schema";
import type {
	TravelExpenseReportItemType,
	TravelExpenseReportKind,
} from "@/db/schema/travel-expense";
import { TRAVEL_EXPENSE_REPORT_SOURCE_TYPE } from "@/lib/approvals/evidence/travel-expense-report-store";
import {
	findOwnPendingTimeCorrections,
	listOwnTimeCorrections,
	type OwnTimeCorrectionDatabase,
} from "@/lib/approvals/server/own-time-corrections";
import {
	compareInstants,
	dateFromInstant,
	type Instant,
	instantFromDate,
	parseInstant,
} from "@/lib/datetime/temporal-core";

import { needsFix } from "./needs-fix";
import type {
	ComplianceExceptionKind,
	SelfServiceRequestAction,
	SelfServiceRequestCounts,
	SelfServiceRequestFilters,
	SelfServiceRequestItem,
	SelfServiceRequestResult,
	SelfServiceRequestSourceError,
	SelfServiceRequestSourceType,
	SelfServiceRequestStatus,
} from "./types";

/**
 * Transitional (spec #2233): the kinds still listed here rather than by their owning context.
 * Personal details change requests are listed by the personal details module (#2235), time
 * corrections by Approvals (#2237); each later slice moves one more kind out.
 */
export type LegacyRequestKind = Exclude<
	SelfServiceRequestSourceType,
	"personal_details_change" | "time_correction"
>;

/**
 * The kinds this loader still reads: the legacy kinds, and time corrections as Approvals lists
 * them (#2237), for its callers until they move to the requester seam.
 */
type CentralRequestKind = LegacyRequestKind | "time_correction";

/** Whose requests a legacy loader lists, read when. */
export interface LegacyRequestLoaderInput {
	employeeId: string;
	organizationId: string;
	now?: Date;
}

interface GetSelfServiceRequestsInput extends LegacyRequestLoaderInput {
	filters?: SelfServiceRequestFilters;
	/** The request sources to read; every one this loader reads when omitted. */
	sources?: readonly CentralRequestKind[];
	/** The zone the viewer reads request dates in, returned beside the requests. */
	timeZone: string;
}

/** Today's loader of each kind not yet listed by its owning context. */
export const LEGACY_REQUEST_LOADERS: Record<
	LegacyRequestKind,
	(input: LegacyRequestLoaderInput) => Promise<SelfServiceRequestItem[]>
> = {
	absence: (input) => loadAbsences(input),
	travel_expense: (input) => loadTravelExpenses(input),
	travel_expense_report: (input) => loadExpenseReports(input),
	compliance_exception: (input) => loadComplianceExceptions(input),
};

const CENTRAL_REQUEST_LOADERS: Record<
	CentralRequestKind,
	(input: LegacyRequestLoaderInput) => Promise<SelfServiceRequestItem[]>
> = { ...LEGACY_REQUEST_LOADERS, time_correction: (input) => loadTimeCorrections(input) };

type SourceLoadResult =
	| { items: SelfServiceRequestItem[]; sourceErrors: [] }
	| { items: []; sourceErrors: [SelfServiceRequestSourceError] };

interface AbsenceRow {
	id: string;
	employeeId: string;
	organizationId: string;
	status: "pending" | "approved" | "rejected";
	startDate: string;
	endDate: string;
	rejectionReason: string | null;
	approvedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	category?: { name: string; type: string; color: string | null } | null;
}

interface TravelExpenseRow {
	id: string;
	employeeId: string;
	organizationId: string;
	type: string;
	status: "draft" | "submitted" | "approved" | "rejected";
	tripStart: Date;
	tripEnd: Date;
	destinationCity: string | null;
	destinationCountry: string | null;
	calculatedAmount: string;
	calculatedCurrency: string;
	submittedAt: Date | null;
	decidedAt: Date | null;
	createdAt: Date;
	decisionLogs?: Array<{
		reason: string | null;
		comment: string | null;
		createdAt: Date;
	}>;
}

interface ExpenseReportRow {
	id: string;
	organizationId: string;
	employeeId: string;
	kind: TravelExpenseReportKind;
	status: "draft" | "submitted" | "returned" | "approved" | "rejected";
	tripPurpose: string | null;
	tripStartDate: string | null;
	tripEndDate: string | null;
	submissionCount: number;
	submittedAt: Date | null;
	decidedAt: Date | null;
	createdAt: Date;
}

interface StandaloneExpenseRow {
	organizationId: string;
	reportId: string;
	type: TravelExpenseReportItemType;
	description: string | null;
	mileageRoute: string | null;
}

interface ComplianceExceptionRow {
	id: string;
	organizationId: string;
	employeeId: string;
	exceptionType: ComplianceExceptionKind;
	status: "pending" | "approved" | "rejected" | "expired" | "used";
	plannedDurationMinutes: number | null;
	validFrom: Date;
	validUntil: Date;
	approvedAt: Date | null;
	rejectedAt: Date | null;
	rejectionReason: string | null;
	createdAt: Date;
}

const SOURCE_ERROR_MESSAGES: Record<CentralRequestKind, string> = {
	time_correction: "Time correction requests could not be loaded.",
	absence: "Absence requests could not be loaded.",
	travel_expense: "Earlier claims could not be loaded.",
	travel_expense_report: "Expense reports could not be loaded.",
	compliance_exception: "Compliance exceptions could not be loaded.",
};

const SOURCE_QUERY_LIMIT = 100;

export async function getSelfServiceRequests(
	input: GetSelfServiceRequestsInput,
): Promise<SelfServiceRequestResult> {
	const sources = input.sources ?? (Object.keys(CENTRAL_REQUEST_LOADERS) as CentralRequestKind[]);
	const sourceResults = await Promise.all(
		sources.map((sourceType) =>
			loadSource(sourceType, () => CENTRAL_REQUEST_LOADERS[sourceType](input)),
		),
	);

	const allItems = sourceResults.flatMap((result) => result.items);
	const sourceErrors = sourceResults.flatMap((result) => result.sourceErrors);
	const counts = countItems(allItems, input.now ?? new Date());
	const items = applyFilters(allItems, input.filters).sort(compareItems);

	return { items, counts, sourceErrors, timeZone: input.timeZone };
}

async function loadSource(
	sourceType: CentralRequestKind,
	loader: () => Promise<SelfServiceRequestItem[]>,
): Promise<SourceLoadResult> {
	try {
		return { items: await loader(), sourceErrors: [] };
	} catch {
		return {
			items: [],
			sourceErrors: [{ sourceType, message: SOURCE_ERROR_MESSAGES[sourceType] }],
		};
	}
}

/**
 * Transitional (spec #2233, until slice 6): the employee's time corrections as Approvals lists them,
 * in today's item shape, for the callers of this loader that still read corrections from it.
 */
async function loadTimeCorrections(
	input: LegacyRequestLoaderInput,
): Promise<SelfServiceRequestItem[]> {
	const items = await listOwnTimeCorrections({
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		now: instantFromDate(input.now ?? new Date()),
	});
	return items.map((item) => ({
		id: item.id,
		sourceType: item.sourceType,
		sourceId: item.facts.workPeriodId,
		organizationId: input.organizationId,
		employeeId: input.employeeId,
		status: item.status,
		submittedAt: dateFromInstant(parseInstant(item.submittedAt)),
		resolvedAt: item.resolvedAt ? dateFromInstant(parseInstant(item.resolvedAt)) : null,
		title: "time_correction",
		subtitle: "time_entry_correction",
		decisionReason: item.decisionReason,
		availableActions: item.actions,
		sourceHref: item.href,
	}));
}

/**
 * The work periods, among `workPeriodIds`, with a pending time correction that My Requests lists
 * as pending, where the employee can cancel it: Approvals' targeted read, by the rule My Requests
 * lists corrections by, without the feed's limit. Period submission readiness uses it so a blocker
 * promises My Requests only where the request can be found (#1302).
 */
export async function findTimeCorrectionsListedInMyRequests(
	database: OwnTimeCorrectionDatabase,
	input: { organizationId: string; employeeId: string; workPeriodIds: readonly string[] },
): Promise<Set<string>> {
	const pending = await findOwnPendingTimeCorrections(database, input);
	return new Set(pending.map((item) => item.facts.workPeriodId));
}

async function loadAbsences(input: LegacyRequestLoaderInput): Promise<SelfServiceRequestItem[]> {
	const rows = (await db.query.absenceEntry.findMany({
		where: and(
			eq(absenceEntry.organizationId, input.organizationId),
			eq(absenceEntry.employeeId, input.employeeId),
		),
		with: { category: true },
		orderBy: [desc(absenceEntry.createdAt)],
		limit: SOURCE_QUERY_LIMIT,
	})) as AbsenceRow[];

	return rows.map((row) => ({
		id: `absence:${row.id}`,
		sourceType: "absence",
		sourceId: row.id,
		organizationId: row.organizationId,
		employeeId: row.employeeId,
		status: row.status,
		submittedAt: row.createdAt,
		resolvedAt: absenceResolvedAt(row),
		title: row.category?.name ?? "absence",
		subtitle: `${row.startDate} to ${row.endDate}`,
		decisionReason: row.rejectionReason,
		availableActions: actionsFor(row.status, "absence"),
		sourceHref: "/absences",
	}));
}

async function loadTravelExpenses(
	input: LegacyRequestLoaderInput,
): Promise<SelfServiceRequestItem[]> {
	const rows = (await db.query.travelExpenseClaim.findMany({
		where: and(
			eq(travelExpenseClaim.organizationId, input.organizationId),
			eq(travelExpenseClaim.employeeId, input.employeeId),
			ne(travelExpenseClaim.status, "draft"),
		),
		with: {
			decisionLogs: {
				orderBy: [desc(travelExpenseDecisionLog.createdAt)],
				limit: 1,
			},
		},
		orderBy: [desc(travelExpenseClaim.createdAt)],
		limit: SOURCE_QUERY_LIMIT,
	})) as TravelExpenseRow[];

	return rows.flatMap((row) => {
		if (row.status === "draft") return [];

		const status = mapTravelExpenseStatus(row.status);
		const latestDecisionLog = row.decisionLogs?.[0];

		return [
			{
				id: `travel_expense:${row.id}`,
				sourceType: "travel_expense",
				sourceId: row.id,
				organizationId: row.organizationId,
				employeeId: row.employeeId,
				status,
				submittedAt: row.submittedAt ?? row.createdAt,
				resolvedAt: row.decidedAt,
				title: "travel_expense",
				subtitle: travelExpenseSubtitle(row),
				decisionReason: latestDecisionLog?.reason ?? latestDecisionLog?.comment ?? null,
				// An earlier claim is read-only once decided: a rejection is final, never a fix.
				availableActions: ["view"],
				sourceHref: `/travel-expenses/${row.id}`,
				details: { kind: "earlier_claim", claimType: row.type },
			},
		];
	});
}

/**
 * The employee's expense reports once submitted, each named by its trip purpose or its expense's
 * description or route. An adjustment report copies its original's purpose and dates, so it also
 * names the report it adjusts. A returned report waits for the employee's fix and carries the
 * reviewer's return note; a rejected one is final, with the rejection reason. Withdrawal stays on
 * the report page, so no request here offers cancellation.
 */
async function loadExpenseReports(
	input: LegacyRequestLoaderInput,
): Promise<SelfServiceRequestItem[]> {
	const rows = (
		(await db.query.travelExpenseReport.findMany({
			where: and(
				eq(travelExpenseReport.organizationId, input.organizationId),
				eq(travelExpenseReport.employeeId, input.employeeId),
				ne(travelExpenseReport.status, "draft"),
			),
			orderBy: [desc(travelExpenseReport.createdAt)],
			limit: SOURCE_QUERY_LIMIT,
		})) as ExpenseReportRow[]
	).filter(
		(row) =>
			row.status !== "draft" &&
			row.organizationId === input.organizationId &&
			row.employeeId === input.employeeId,
	);
	const [returnNotes, rejectionReasons, standaloneExpenses, adjustmentLinks] = await Promise.all([
		loadReturnNotes(input.organizationId, rows),
		loadReportRejectionReasons(input.organizationId, rows),
		loadStandaloneExpenses(input.organizationId, rows),
		loadAdjustmentLinks(input.organizationId, rows),
	]);
	const adjustmentOf = await nameAdjustedReports(input, rows, standaloneExpenses, adjustmentLinks);

	return rows.map((row) => {
		const status = mapExpenseReportStatus(row.status);
		const expense = standaloneExpenses.get(row.id);
		const adjusted = adjustmentOf.get(row.id);
		return {
			id: `travel_expense_report:${row.id}`,
			sourceType: "travel_expense_report",
			sourceId: row.id,
			organizationId: row.organizationId,
			employeeId: row.employeeId,
			status,
			submittedAt: row.submittedAt ?? row.createdAt,
			resolvedAt: row.decidedAt,
			title: expenseReportTitle(row, expense),
			subtitle: expenseReportSubtitle(row),
			details: {
				kind: "expense_report",
				reportKind: row.kind,
				itemType: row.kind === "standalone" ? (expense?.type ?? null) : null,
				...(adjusted ? { adjustmentOf: adjusted } : {}),
			},
			decisionReason:
				status === "returned"
					? (returnNotes.get(row.id) ?? null)
					: status === "rejected"
						? (rejectionReasons.get(row.id) ?? null)
						: null,
			availableActions: status === "returned" ? ["fix", "view"] : ["view"],
			sourceHref: `/travel-expenses/reports/${row.id}`,
		};
	});
}

/** A report's name: its trip purpose, or its (only) expense's description or route; "" if none. */
function expenseReportTitle(row: ExpenseReportRow, expense: StandaloneExpenseRow | undefined) {
	return (
		(row.kind === "trip"
			? row.tripPurpose?.trim()
			: expense?.description?.trim() || expense?.mileageRoute?.trim()) || ""
	);
}

/** Which of these reports are adjustment reports (#615), mapped to the report each adjusts. */
async function loadAdjustmentLinks(organizationId: string, rows: ExpenseReportRow[]) {
	const links = new Map<string, string>();
	if (rows.length === 0) return links;
	const adjustments = (await db.query.travelExpenseReportAdjustment.findMany({
		columns: { organizationId: true, reportId: true, originalReportId: true },
		where: and(
			eq(travelExpenseReportAdjustment.organizationId, organizationId),
			inArray(
				travelExpenseReportAdjustment.reportId,
				rows.map((row) => row.id),
			),
		),
	})) as Array<{ organizationId: string; reportId: string; originalReportId: string }>;
	for (const adjustment of adjustments) {
		if (adjustment.organizationId !== organizationId) continue;
		links.set(adjustment.reportId, adjustment.originalReportId);
	}
	return links;
}

/**
 * The report each adjustment adjusts, named as that report is. An original beyond the listed
 * reports is read by id, still only among the employee's own; one that cannot be read, or has no
 * name, is named null.
 */
async function nameAdjustedReports(
	input: LegacyRequestLoaderInput,
	rows: ExpenseReportRow[],
	standaloneExpenses: Map<string, StandaloneExpenseRow>,
	links: Map<string, string>,
) {
	const adjusted = new Map<string, { reportId: string; title: string | null }>();
	if (links.size === 0) return adjusted;
	const reports = new Map(rows.map((row) => [row.id, row]));
	const expenses = new Map(standaloneExpenses);
	const unlisted = [...new Set(links.values())].filter((id) => !reports.has(id));
	if (unlisted.length > 0) {
		const originals = (
			(await db.query.travelExpenseReport.findMany({
				where: and(
					eq(travelExpenseReport.organizationId, input.organizationId),
					eq(travelExpenseReport.employeeId, input.employeeId),
					inArray(travelExpenseReport.id, unlisted),
				),
			})) as ExpenseReportRow[]
		).filter(
			(row) => row.organizationId === input.organizationId && row.employeeId === input.employeeId,
		);
		for (const original of originals) reports.set(original.id, original);
		for (const [id, expense] of await loadStandaloneExpenses(input.organizationId, originals)) {
			expenses.set(id, expense);
		}
	}
	for (const [reportId, originalReportId] of links) {
		const original = reports.get(originalReportId);
		adjusted.set(reportId, {
			reportId: originalReportId,
			title: original ? expenseReportTitle(original, expenses.get(original.id)) || null : null,
		});
	}
	return adjusted;
}

/** Closures that send a report back to its employee with a reviewer's note. */
const NOTED_CLOSURE_KINDS = ["returned", "reopened"] as const;

/**
 * The reviewer's note on each returned report's current submission cycle: a reviewer returned
 * it, or an approver reopened its approval for correction (both leave the report "returned").
 */
async function loadReturnNotes(organizationId: string, rows: ExpenseReportRow[]) {
	const returned = rows.filter((row) => row.status === "returned");
	const notes = new Map<string, string>();
	if (returned.length === 0) return notes;
	const closures = await db.query.travelExpenseReportCycleClosure.findMany({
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
				candidate.organizationId === organizationId &&
				candidate.reportId === row.id &&
				(NOTED_CLOSURE_KINDS as readonly string[]).includes(candidate.kind) &&
				candidate.submissionCycle === row.submissionCount,
		);
		if (closure?.note) notes.set(row.id, closure.note);
	}
	return notes;
}

/**
 * The reason of the final rejection behind each rejected report. Returning a cycle also marks its
 * approval request rejected, with the return note as its reason; those requests are named by the
 * cycle's closure and skipped, so a final rejection without a reason shows none.
 */
async function loadReportRejectionReasons(organizationId: string, rows: ExpenseReportRow[]) {
	const rejected = rows.filter((row) => row.status === "rejected");
	const reasons = new Map<string, string>();
	if (rejected.length === 0) return reasons;
	const reportIds = rejected.map((row) => row.id);
	const [requests, closures] = await Promise.all([
		db.query.approvalRequest.findMany({
			where: and(
				eq(approvalRequest.organizationId, organizationId),
				eq(approvalRequest.entityType, TRAVEL_EXPENSE_REPORT_SOURCE_TYPE),
				eq(approvalRequest.status, "rejected"),
				inArray(approvalRequest.entityId, reportIds),
			),
			orderBy: [desc(approvalRequest.createdAt)],
		}) as Promise<
			Array<{
				id: string;
				organizationId: string;
				entityType: string;
				entityId: string;
				status: string;
				rejectionReason: string | null;
			}>
		>,
		db.query.travelExpenseReportCycleClosure.findMany({
			where: and(
				eq(travelExpenseReportCycleClosure.organizationId, organizationId),
				inArray(travelExpenseReportCycleClosure.reportId, reportIds),
			),
		}),
	]);
	const closedRequestIds = new Set(
		closures
			.filter((closure) => closure.organizationId === organizationId)
			.map((closure) => closure.approvalRequestId),
	);
	const decided = new Set<string>();
	for (const request of requests) {
		if (
			request.organizationId !== organizationId ||
			request.entityType !== TRAVEL_EXPENSE_REPORT_SOURCE_TYPE ||
			request.status !== "rejected" ||
			closedRequestIds.has(request.id) ||
			decided.has(request.entityId)
		) {
			continue;
		}
		decided.add(request.entityId);
		if (request.rejectionReason) reasons.set(request.entityId, request.rejectionReason);
	}
	return reasons;
}

/**
 * The employee's ArbZG compliance exceptions, view-only: they are requested and used from time
 * tracking. A used exception shows as the approval it was; an expired one passed its 24-hour
 * window undecided. The window is shown in the viewer's time zone.
 */
async function loadComplianceExceptions(
	input: LegacyRequestLoaderInput,
): Promise<SelfServiceRequestItem[]> {
	const rows = (
		(await db.query.complianceException.findMany({
			where: and(
				eq(complianceException.organizationId, input.organizationId),
				eq(complianceException.employeeId, input.employeeId),
			),
			orderBy: [desc(complianceException.createdAt)],
			limit: SOURCE_QUERY_LIMIT,
		})) as ComplianceExceptionRow[]
	).filter(
		(row) => row.organizationId === input.organizationId && row.employeeId === input.employeeId,
	);
	if (rows.length === 0) return [];
	const now = instantFromDate(input.now ?? new Date());

	return rows.map((row) => {
		const status = complianceExceptionStatus(row, now);
		return {
			id: `compliance_exception:${row.id}`,
			sourceType: "compliance_exception",
			sourceId: row.id,
			organizationId: row.organizationId,
			employeeId: row.employeeId,
			status,
			submittedAt: row.createdAt,
			resolvedAt:
				status === "approved" ? row.approvedAt : status === "rejected" ? row.rejectedAt : null,
			title: row.exceptionType,
			subtitle: "",
			decisionReason: status === "rejected" ? row.rejectionReason : null,
			availableActions: ["view"],
			sourceHref: "/time-tracking",
			details: {
				kind: "compliance_exception",
				exceptionType: row.exceptionType,
				plannedDurationMinutes: row.plannedDurationMinutes,
				validFrom: row.validFrom,
				validUntil: row.validUntil,
			},
		};
	});
}

/**
 * A used exception was approved first. A pending one whose window has passed can no longer be
 * decided: it reads as expired even before anything persists that status.
 */
function complianceExceptionStatus(
	row: ComplianceExceptionRow,
	now: Instant,
): SelfServiceRequestStatus {
	if (row.status === "used") return "approved";
	if (row.status === "pending" && compareInstants(instantFromDate(row.validUntil), now) <= 0) {
		return "expired";
	}
	return row.status;
}

function mapExpenseReportStatus(status: ExpenseReportRow["status"]): SelfServiceRequestStatus {
	return status === "submitted" || status === "draft" ? "pending" : status;
}

/**
 * The trip's stored calendar dates ("YYYY-MM-DD to YYYY-MM-DD"), or the one it has, as
 * `formatPlainDateRange` shows them; empty without either or for a standalone report.
 */
function expenseReportSubtitle(row: ExpenseReportRow): string {
	if (row.tripStartDate && row.tripEndDate) return `${row.tripStartDate} to ${row.tripEndDate}`;
	return row.tripStartDate ?? row.tripEndDate ?? "";
}

/** The (only) expense of each standalone report, which names it: its type, description or route. */
async function loadStandaloneExpenses(organizationId: string, rows: ExpenseReportRow[]) {
	const standalone = rows.filter((row) => row.kind === "standalone");
	const expenses = new Map<string, StandaloneExpenseRow>();
	if (standalone.length === 0) return expenses;
	const items = (await db.query.travelExpenseReportItem.findMany({
		columns: {
			organizationId: true,
			reportId: true,
			position: true,
			type: true,
			description: true,
			mileageRoute: true,
		},
		where: and(
			eq(travelExpenseReportItem.organizationId, organizationId),
			inArray(
				travelExpenseReportItem.reportId,
				standalone.map((row) => row.id),
			),
		),
		orderBy: [asc(travelExpenseReportItem.position)],
	})) as StandaloneExpenseRow[];
	for (const item of items) {
		if (item.organizationId !== organizationId || expenses.has(item.reportId)) continue;
		expenses.set(item.reportId, item);
	}
	return expenses;
}

function absenceResolvedAt(row: AbsenceRow): Date | null {
	if (row.status === "approved") {
		return row.approvedAt;
	}

	if (row.status === "rejected") {
		return row.approvedAt ?? row.updatedAt;
	}

	return null;
}

function mapTravelExpenseStatus(status: TravelExpenseRow["status"]): SelfServiceRequestStatus {
	return status === "approved" || status === "rejected" ? status : "pending";
}

function travelExpenseSubtitle(row: TravelExpenseRow): string {
	const destination = [row.destinationCity, row.destinationCountry].filter(Boolean).join(", ");
	const amount = `${row.calculatedAmount} ${row.calculatedCurrency}`;

	return destination ? `${destination} · ${amount}` : amount;
}

function actionsFor(
	status: SelfServiceRequestStatus,
	sourceType?: SelfServiceRequestSourceType,
): SelfServiceRequestAction[] {
	if (status === "rejected") {
		return ["fix", "view"];
	}

	if (status === "pending" && (sourceType === "absence" || sourceType === "time_correction")) {
		return ["cancel", "view"];
	}

	return ["view"];
}

function countItems(items: SelfServiceRequestItem[], now: Date): SelfServiceRequestCounts {
	const recentCutoff = instantFromDate(now)
		.toZonedDateTimeISO("UTC")
		.subtract({ days: 30 })
		.toInstant();

	return {
		pending: items.filter((item) => item.status === "pending").length,
		requiredFixes: items.filter(legacyNeedsFix).length,
		// A rejection that needs a fix is counted, and shown, as a required fix only.
		recentDecisions: items.filter((item) => {
			if (
				(item.status !== "approved" && item.status !== "rejected") ||
				item.resolvedAt === null ||
				legacyNeedsFix(item)
			) {
				return false;
			}

			return compareInstants(instantFromDate(item.resolvedAt), recentCutoff) >= 0;
		}).length,
		total: items.length,
	};
}

function applyFilters(
	items: SelfServiceRequestItem[],
	filters: SelfServiceRequestFilters | undefined,
): SelfServiceRequestItem[] {
	const search = filters?.search?.trim().toLowerCase();

	return items.filter((item) => {
		if (filters?.status && filters.status !== "all" && item.status !== filters.status) {
			return false;
		}

		if (
			filters?.sourceType &&
			filters.sourceType !== "all" &&
			item.sourceType !== filters.sourceType
		) {
			return false;
		}

		if (!search) {
			return true;
		}

		return [item.title, item.subtitle, item.decisionReason]
			.filter((value): value is string => Boolean(value))
			.some((value) => value.toLowerCase().includes(search));
	});
}

function compareItems(a: SelfServiceRequestItem, b: SelfServiceRequestItem): number {
	const statusDelta = statusRank(a) - statusRank(b);

	if (statusDelta !== 0) {
		return statusDelta;
	}

	return relevantDate(b).getTime() - relevantDate(a).getTime();
}

/** Work the employee must fix first, then requests in review, then every final decision. */
function statusRank(item: SelfServiceRequestItem): number {
	if (legacyNeedsFix(item)) {
		return 0;
	}

	if (item.status === "pending") {
		return 1;
	}

	return 2;
}

function legacyNeedsFix(item: SelfServiceRequestItem): boolean {
	return needsFix({ status: item.status, actions: item.availableActions });
}

function relevantDate(item: SelfServiceRequestItem): Date {
	return item.resolvedAt ?? item.submittedAt;
}
