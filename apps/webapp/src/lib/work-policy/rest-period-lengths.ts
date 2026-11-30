import { and, eq, isNotNull, max, min } from "drizzle-orm";
import { workPolicyRegulation, workPolicyVersion } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";

/**
 * The shortest and longest minimum rest period any work policy of the organization sets, in minutes;
 * null when none does. Bounds over every version of every policy, superseded ones too: they say whether
 * the policy covering an employee can matter at all. They say nothing about whom a policy covers: that
 * is each day's effective contract (Organization ADR-0013).
 */
export async function loadRestPeriodLengths(
	db: Pick<DatabaseClient, "select">,
	organizationId: string,
): Promise<{ readonly shortest: number; readonly longest: number } | null> {
	const [row] = await db
		.select({
			shortest: min(workPolicyRegulation.minRestPeriodMinutes),
			longest: max(workPolicyRegulation.minRestPeriodMinutes),
		})
		.from(workPolicyRegulation)
		.innerJoin(
			workPolicyVersion,
			and(
				eq(workPolicyVersion.id, workPolicyRegulation.policyVersionId),
				eq(workPolicyVersion.organizationId, organizationId),
			),
		)
		.where(isNotNull(workPolicyRegulation.minRestPeriodMinutes));
	if (!row || row.shortest === null || row.longest === null) return null;
	return { shortest: row.shortest, longest: row.longest };
}
