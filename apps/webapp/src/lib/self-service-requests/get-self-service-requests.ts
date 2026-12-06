import { and, desc, eq, ne } from "drizzle-orm";

import { db } from "@/db";
import {
	absenceEntry,
	travelExpenseClaim,
	travelExpenseDecisionLog,
} from "@/db/schema";
import {
	findOwnPendingTimeCorrections,
	listOwnTimeCorrections,
	type OwnTimeCorrectionDatabase,
} from "@/lib/approvals/server/own-time-corrections";
import {
	compareInstants,
	dateFromInstant,
	instantFromDate,
	parseInstant,
} from "@/lib/datetime/temporal-core";

import { needsFix } from "./needs-fix";
import type {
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
 * corrections by Approvals (#2237), expense reports by Travel Expenses (#2240), compliance
 * exceptions by the compliance module (#2241); each later slice moves one more kind out.
 */
export type LegacyRequestKind = Exclude<
	SelfServiceRequestSourceType,
	"personal_details_change" | "time_correction" | "travel_expense_report" | "compliance_exception"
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

const SOURCE_ERROR_MESSAGES: Record<CentralRequestKind, string> = {
	time_correction: "Time correction requests could not be loaded.",
	absence: "Absence requests could not be loaded.",
	travel_expense: "Earlier claims could not be loaded.",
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
