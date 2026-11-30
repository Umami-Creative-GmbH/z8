import { and, desc, eq, isNotNull } from "drizzle-orm";
import { workPolicyRegulation, workPolicyVersion } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";

/**
 * The longest holiday replacement window any § 12 arrangement (#2125) of the organization sets, in
 * days; 0 when none does. An upper bound of the days a reader must look at, over every version of
 * every policy. It says nothing about whom a window covers: that is each day's effective contract
 * (Organization ADR-0013).
 */
export async function loadLongestHolidayArrangementWindow(
	db: Pick<DatabaseClient, "select">,
	organizationId: string,
): Promise<number> {
	const [row] = await db
		.select({ days: workPolicyRegulation.collectiveArrangementHolidayWindowDays })
		.from(workPolicyRegulation)
		.innerJoin(
			workPolicyVersion,
			and(
				eq(workPolicyVersion.id, workPolicyRegulation.policyVersionId),
				eq(workPolicyVersion.organizationId, organizationId),
			),
		)
		.where(isNotNull(workPolicyRegulation.collectiveArrangementHolidayWindowDays))
		.orderBy(desc(workPolicyRegulation.collectiveArrangementHolidayWindowDays))
		.limit(1);
	return row?.days ?? 0;
}
