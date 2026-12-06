import type { db } from "@/db";
import {
	compareInstants,
	type Instant,
	parseInstant,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { createLogger } from "@/lib/logger";
import { needsFix } from "./needs-fix";
import type { MyRequestsItem, OwnRequestFeed, OwnRequestVariants } from "./own-request";
import type { SelfServiceRequestCounts, SelfServiceRequestSourceType } from "./types";

const logger = createLogger("MyRequests");

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** What every source is asked: whose requests, read when, and on which database. */
export interface OwnRequestSourceInput {
	organizationId: string;
	employeeId: string;
	/** The signed-in employee's user; a source that reads by user lists nothing without it. */
	userId?: string;
	/** The one reading time of this feed. */
	now: Instant;
	/** The caller's database or transaction; the application database when omitted. */
	database?: Database | Transaction;
}

/** One kind's source: the employee's own requests of that kind, exactly its variant. */
export type OwnRequestSource<Kind extends SelfServiceRequestSourceType> = (
	input: OwnRequestSourceInput,
) => Promise<OwnRequestVariants[Kind][]>;

/** A source for every kind. */
export type OwnRequestSources = {
	[Kind in SelfServiceRequestSourceType]: OwnRequestSource<Kind>;
};

export interface AggregateOwnRequestsInput extends Omit<OwnRequestSourceInput, "now"> {
	/** The reading time; the current instant when omitted. */
	now?: Instant;
	/** The kinds to read; every kind when omitted. */
	kinds?: readonly SelfServiceRequestSourceType[];
}

/**
 * The employee's own requests across the given sources, merged, counted and
 * ordered. It formats nothing and takes no time zone.
 */
export async function aggregateOwnRequests(
	sources: OwnRequestSources,
	input: AggregateOwnRequestsInput,
): Promise<OwnRequestFeed> {
	const { kinds, now = systemClock.nowInstant(), ...scope } = input;
	const selected = kinds ?? (Object.keys(sources) as SelfServiceRequestSourceType[]);
	const loaded = await Promise.all(
		selected.map((kind) => loadSource(kind, sources[kind], { ...scope, now })),
	);
	const items: MyRequestsItem[] = loaded.flatMap((result) => result.items).sort(compareItems);
	return {
		items,
		counts: countItems(items, now),
		failedKinds: loaded.flatMap((result) => (result.failed ? [result.kind] : [])),
	};
}

/** The window of "recent" decisions, up to and including its first instant. */
const RECENT_DECISION_HOURS = 30 * 24;

/** Counts every loaded request, before any filter. */
function countItems(items: readonly MyRequestsItem[], now: Instant): SelfServiceRequestCounts {
	const recentCutoff = now.subtract({ hours: RECENT_DECISION_HOURS });
	return {
		pending: items.filter((item) => item.status === "pending").length,
		requiredFixes: items.filter(needsFix).length,
		// A rejection that needs a fix is counted, and shown, as a required fix only.
		recentDecisions: items.filter(
			(item) =>
				(item.status === "approved" || item.status === "rejected") &&
				item.resolvedAt !== null &&
				!needsFix(item) &&
				compareInstants(parseInstant(item.resolvedAt), recentCutoff) >= 0,
		).length,
		total: items.length,
	};
}

/** Work the employee must fix first, then requests in review, then the rest; latest first in each. */
function compareItems(a: MyRequestsItem, b: MyRequestsItem): number {
	return (
		statusRank(a) - statusRank(b) || compareInstants(relevantInstant(b), relevantInstant(a))
	);
}

function statusRank(item: MyRequestsItem): number {
	if (needsFix(item)) return 0;
	if (item.status === "pending") return 1;
	return 2;
}

function relevantInstant(item: MyRequestsItem): Instant {
	return parseInstant(item.resolvedAt ?? item.submittedAt);
}

/** One source's requests, or its failure, logged with its kind and organization. */
async function loadSource(
	kind: SelfServiceRequestSourceType,
	source: OwnRequestSources[SelfServiceRequestSourceType],
	input: OwnRequestSourceInput,
): Promise<{ kind: SelfServiceRequestSourceType; items: MyRequestsItem[]; failed: boolean }> {
	try {
		// Called inside the try, so a source that throws before returning its promise is caught too.
		return { kind, items: await source(input), failed: false };
	} catch (error) {
		logger.error(
			{ error, sourceType: kind, organizationId: input.organizationId },
			"An own-request source failed to load",
		);
		return { kind, items: [], failed: true };
	}
}
