import "server-only";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { vacationCarryoverRun } from "@/db/schema";

/** Whether the scheduled annual carryover from `fromYear` already finished for the organization. */
export async function hasVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<boolean> {
	const run = await db.query.vacationCarryoverRun.findFirst({
		where: and(
			eq(vacationCarryoverRun.organizationId, organizationId),
			eq(vacationCarryoverRun.fromYear, fromYear),
		),
		columns: { fromYear: true },
	});
	return run !== undefined;
}

/** Records the finished carryover; an overlapping run that recorded it first wins. */
export async function recordVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<void> {
	await db.insert(vacationCarryoverRun).values({ organizationId, fromYear }).onConflictDoNothing();
}
