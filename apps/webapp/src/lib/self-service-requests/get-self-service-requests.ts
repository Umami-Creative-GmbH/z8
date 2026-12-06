import { listOwnTimeCorrections } from "@/lib/approvals/server/own-time-corrections";
import {
	compareInstants,
	dateFromInstant,
	instantFromDate,
	parseInstant,
} from "@/lib/datetime/temporal-core";

import { needsFix } from "./needs-fix";
import type {
	SelfServiceRequestCounts,
	SelfServiceRequestFilters,
	SelfServiceRequestItem,
	SelfServiceRequestResult,
	SelfServiceRequestSourceError,
	SelfServiceRequestSourceType,
} from "./types";

/**
 * Transitional (spec #2233): the kinds still listed here rather than by their owning context.
 * Personal details change requests are listed by the personal details module (#2235), absence
 * requests by Absences (#2236), time corrections by Approvals (#2237), earlier expense claims
 * (#2239) and expense reports (#2240) by Travel Expenses, compliance exceptions by the compliance
 * module (#2241): no kind is left.
 */
export type LegacyRequestKind = Exclude<
	SelfServiceRequestSourceType,
	| "personal_details_change"
	| "absence"
	| "time_correction"
	| "travel_expense_claim"
	| "travel_expense_report"
	| "compliance_exception"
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
> = {};

const CENTRAL_REQUEST_LOADERS: Record<
	CentralRequestKind,
	(input: LegacyRequestLoaderInput) => Promise<SelfServiceRequestItem[]>
> = { ...LEGACY_REQUEST_LOADERS, time_correction: (input) => loadTimeCorrections(input) };

type SourceLoadResult =
	| { items: SelfServiceRequestItem[]; sourceErrors: [] }
	| { items: []; sourceErrors: [SelfServiceRequestSourceError] };

const SOURCE_ERROR_MESSAGES: Record<CentralRequestKind, string> = {
	time_correction: "Time correction requests could not be loaded.",
};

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
