import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { approvalRequest, approvalWorkflow, workPeriod } from "@/db/schema";
import { readApprovalAuthoritySnapshot } from "@/lib/approvals/authority";
import { mapConcurrently } from "@/lib/async/map-concurrently";
import type { OwnRequestSourceInput } from "@/lib/self-service-requests/aggregate-own-requests";
import type { TimeCorrectionOwnRequest } from "@/lib/self-service-requests/own-request";
import {
	type CanonicalTimeCorrectionRow,
	type LegacyTimeCorrectionRow,
	ownTimeCorrectionFromRequest,
	ownTimeCorrectionFromWorkflow,
	readLegacyTimeCorrectionMetadata,
} from "./own-time-correction-snapshots";
import { classifyPersistedTimeApprovalRequest } from "./time-approval-classification";

/*
 * The employee's own time corrections (#2237, spec #2233, Approvals ADR 0006), behind one
 * eligibility rule whatever the kind's lifecycle mode:
 *
 * - legacy, shadow, ready: the legacy requests classified as corrections;
 * - canonical: the compatibility requests, plus the canonical cancellations they no longer show
 *   (cancelling removes a compatibility request; its workflow keeps the history);
 * - complete: the historical legacy requests, plus every readable canonical workflow.
 *
 * A legacy request and the workflow it links to by exact ID are one request, listed as the legacy
 * one. Separate requests on one work period are separate items. Unreadable snapshots are dropped.
 *
 * My Requests lists them through the feed read; the timeline and the period submission blockers ask
 * the targeted read which of their work periods have a pending one.
 */

export type OwnTimeCorrectionDatabase = NonNullable<OwnRequestSourceInput["database"]>;
type Scope = Pick<OwnRequestSourceInput, "organizationId" | "employeeId">;

/** Which corrections a read asks for: the newest, or the pending ones on given work periods. */
type Selection = { read: "feed" } | { read: "pending"; workPeriodIds: readonly string[] };

/** The feed's limit: the newest legacy requests and the newest workflows, each. */
const FEED_LIMIT = 100;
type WorkflowStatus = (typeof approvalWorkflow.status.enumValues)[number];

/** My Requests' time correction source: the employee's own corrections, newest first per kind of row. */
export function listOwnTimeCorrections(
	input: OwnRequestSourceInput,
): Promise<TimeCorrectionOwnRequest[]> {
	return listOwnTimeCorrectionsIn(input.database ?? db, input, { read: "feed" });
}

/**
 * The employee's own pending time corrections on the given work periods, as the feed lists them,
 * but without its limit. Reads on the caller's database or transaction.
 */
export async function findOwnPendingTimeCorrections(
	database: OwnTimeCorrectionDatabase,
	input: Scope & { workPeriodIds: readonly string[] },
): Promise<TimeCorrectionOwnRequest[]> {
	if (input.workPeriodIds.length === 0) return [];
	const items = await listOwnTimeCorrectionsIn(database, input, {
		read: "pending",
		workPeriodIds: [...new Set(input.workPeriodIds)],
	});
	return items.filter((item) => item.status === "pending");
}

/** The one eligibility rule both reads share. */
async function listOwnTimeCorrectionsIn(
	database: OwnTimeCorrectionDatabase,
	input: Scope,
	selection: Selection,
): Promise<TimeCorrectionOwnRequest[]> {
	const scope = { organizationId: input.organizationId, employeeId: input.employeeId };
	const readRollout = () =>
		readApprovalAuthoritySnapshot(database, {
			organizationId: scope.organizationId,
			workflowType: "time_correction",
		});
	const readLegacy = () => listLegacyTimeCorrections(database, scope, selection);
	// A transaction shares one connection. Independent pool reads can overlap.
	const [rollout, legacy] =
		database === db
			? await Promise.all([readRollout(), readLegacy()])
			: [await readRollout(), await readLegacy()];
	if (rollout.authority === "legacy") return legacy.items;

	// While compatibility requests are written they show every current request; a cancellation
	// removes its request, so only cancelled workflows add anything.
	const listed: readonly WorkflowStatus[] | "any" = rollout.compatibilityWriting
		? ["cancelled"]
		: "any";
	// The targeted read wants only the pending ones among those.
	const statuses =
		selection.read === "feed"
			? listed
			: listed === "any" || listed.includes("pending")
				? (["pending"] as const)
				: [];
	const canonical = await listCanonicalTimeCorrections(database, scope, selection, statuses);
	return [...legacy.items, ...canonical.filter((item) => !legacy.workflowIds.has(item.id))];
}

/**
 * The legacy correction requests, classified. The feed pages through the newest requests until it
 * has its limit of corrections; the targeted read takes every request on its work periods. Also
 * names the workflows these requests mirror, so those are not listed twice.
 */
async function listLegacyTimeCorrections(
	database: OwnTimeCorrectionDatabase,
	scope: Scope,
	selection: Selection,
): Promise<{ items: TimeCorrectionOwnRequest[]; workflowIds: Set<string> }> {
	const items: TimeCorrectionOwnRequest[] = [];
	const workflowIds = new Set<string>();
	const where = and(
		eq(approvalRequest.organizationId, scope.organizationId),
		eq(approvalRequest.requestedBy, scope.employeeId),
		eq(approvalRequest.entityType, "time_entry"),
		selection.read === "pending"
			? inArray(approvalRequest.entityId, [...selection.workPeriodIds])
			: undefined,
	);
	const collect = async (rows: LegacyTimeCorrectionRow[], limit: number) => {
		for (const listing of await classifyLegacyTimeCorrections(database, scope, rows)) {
			if (!listing) continue;
			if (listing.workflowId) workflowIds.add(listing.workflowId);
			items.push(listing.item);
			if (items.length === limit) return;
		}
	};

	if (selection.read === "pending") {
		const rows = (await database.query.approvalRequest.findMany({
			where,
		})) as LegacyTimeCorrectionRow[];
		await collect(rows, Number.POSITIVE_INFINITY);
		return { items, workflowIds };
	}

	let offset = 0;
	while (items.length < FEED_LIMIT) {
		const rows = (await database.query.approvalRequest.findMany({
			where,
			orderBy: [desc(approvalRequest.createdAt)],
			limit: FEED_LIMIT,
			offset,
		})) as LegacyTimeCorrectionRow[];
		if (rows.length === 0) break;
		await collect(rows, FEED_LIMIT);
		offset += rows.length;
		if (rows.length < FEED_LIMIT) break;
	}
	return { items, workflowIds };
}

/** Each request as a correction with the workflow it mirrors, or null when it is none or malformed. */
async function classifyLegacyTimeCorrections(
	database: OwnTimeCorrectionDatabase,
	scope: Scope,
	rows: LegacyTimeCorrectionRow[],
) {
	if (rows.length === 0) return [];
	const periods = await database.query.workPeriod.findMany({
		where: and(
			eq(workPeriod.organizationId, scope.organizationId),
			eq(workPeriod.employeeId, scope.employeeId),
			inArray(
				workPeriod.id,
				rows.map((row) => row.entityId),
			),
		),
		columns: { id: true, clockInId: true, clockOutId: true, pendingChanges: true },
	});
	const periodsById = new Map(periods.map((period) => [period.id, period]));
	// Limit evidence reads on the pool. A transaction shares one PostgreSQL connection.
	return mapConcurrently(rows, database === db ? 4 : 1, async (row) => {
		const metadata = readLegacyTimeCorrectionMetadata(row);
		if (!metadata) return null;
		const kind = await classifyPersistedTimeApprovalRequest(database, {
			organizationId: row.organizationId,
			request: row,
			period: periodsById.get(row.entityId),
		});
		if (kind !== "time_correction") return null;
		return { workflowId: metadata.workflowId, item: ownTimeCorrectionFromRequest(row, metadata) };
	});
}

/**
 * The readable canonical correction workflows in the given statuses (or any): the newest, or
 * those on the work periods.
 */
async function listCanonicalTimeCorrections(
	database: OwnTimeCorrectionDatabase,
	scope: Scope,
	selection: Selection,
	statuses: readonly WorkflowStatus[] | "any",
): Promise<TimeCorrectionOwnRequest[]> {
	if (statuses !== "any" && statuses.length === 0) return [];
	const rows = (await database.query.approvalWorkflow.findMany({
		where: and(
			eq(approvalWorkflow.organizationId, scope.organizationId),
			eq(approvalWorkflow.requesterEmployeeId, scope.employeeId),
			eq(approvalWorkflow.workflowType, "time_correction"),
			eq(approvalWorkflow.sourceType, "time_entry"),
			statuses === "any" ? undefined : inArray(approvalWorkflow.status, [...statuses]),
			selection.read === "pending"
				? inArray(approvalWorkflow.sourceId, [...selection.workPeriodIds])
				: undefined,
		),
		...(selection.read === "feed"
			? { orderBy: [desc(approvalWorkflow.createdAt)], limit: FEED_LIMIT }
			: {}),
	})) as CanonicalTimeCorrectionRow[];
	return rows.flatMap((row) => ownTimeCorrectionFromWorkflow(row, scope) ?? []);
}
