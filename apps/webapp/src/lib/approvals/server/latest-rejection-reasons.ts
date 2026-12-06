import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";
import type { db } from "@/db";
import { approvalRequest } from "@/db/schema";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * The reason of the latest rejected approval request of each given entity, by entity id, for its
 * requester to read. A latest rejection without a reason gives none, whatever earlier ones said.
 *
 * `exceptRequestIds` names requests marked rejected without a final rejection behind them (the
 * owning context knows which, such as a returned or withdrawn submission); they are skipped.
 * Reads on the caller's database or transaction. The caller passes only entities of the requester.
 */
export async function readLatestRejectionReasons(
	database: Database | Transaction,
	input: {
		organizationId: string;
		entityType: string;
		entityIds: readonly string[];
		exceptRequestIds: ReadonlySet<string>;
	},
): Promise<Map<string, string>> {
	const reasons = new Map<string, string>();
	if (input.entityIds.length === 0) return reasons;
	const requests = await database.query.approvalRequest.findMany({
		columns: { id: true, entityId: true, rejectionReason: true },
		where: and(
			eq(approvalRequest.organizationId, input.organizationId),
			eq(approvalRequest.entityType, input.entityType),
			eq(approvalRequest.status, "rejected"),
			inArray(approvalRequest.entityId, [...input.entityIds]),
		),
		orderBy: [desc(approvalRequest.createdAt)],
	});
	const decided = new Set<string>();
	for (const request of requests) {
		if (input.exceptRequestIds.has(request.id) || decided.has(request.entityId)) continue;
		decided.add(request.entityId);
		if (request.rejectionReason) reasons.set(request.entityId, request.rejectionReason);
	}
	return reasons;
}
