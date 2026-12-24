import "server-only";

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { vacationCarryoverRun } from "@/db/schema";
import { createLogger } from "@/lib/logger";

const logger = createLogger("vacation-carryover-run");

const runOf = (organizationId: string, fromYear: number) =>
	and(
		eq(vacationCarryoverRun.organizationId, organizationId),
		eq(vacationCarryoverRun.fromYear, fromYear),
	);

/**
 * Claims the scheduled annual carryover from `fromYear`. False when it is completed or another run is
 * working on it: the slower of two overlapping runs would write its amounts over carryover HR changed
 * after the faster one finished. An uncompleted claim lapses after an hour, far longer than one
 * organization takes, so a later daily run takes over from a worker that crashed.
 */
export async function claimVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<boolean> {
	const claimed = await db
		.insert(vacationCarryoverRun)
		.values({ organizationId, fromYear })
		.onConflictDoUpdate({
			target: [vacationCarryoverRun.organizationId, vacationCarryoverRun.fromYear],
			set: { startedAt: sql`now()` },
			setWhere: and(
				isNull(vacationCarryoverRun.completedAt),
				sql`${vacationCarryoverRun.startedAt} < now() - interval '1 hour'`,
			),
		})
		.returning({ fromYear: vacationCarryoverRun.fromYear });
	return claimed.length > 0;
}

/** Records that the claimed carryover finished, so no later run repeats it. */
export async function completeVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<void> {
	await db
		.update(vacationCarryoverRun)
		.set({ completedAt: sql`now()` })
		.where(runOf(organizationId, fromYear));
}

/** Gives up a claim whose carryover failed. If that fails too, the claim lapses by itself. */
export async function releaseVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<void> {
	try {
		await db
			.delete(vacationCarryoverRun)
			.where(and(runOf(organizationId, fromYear), isNull(vacationCarryoverRun.completedAt)));
	} catch (error) {
		logger.error({ organizationId, fromYear, error }, "Failed to release the carryover claim");
	}
}

/** Whether the scheduled annual carryover from `fromYear` finished for the organization. */
export async function hasCompletedVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<boolean> {
	const run = await db.query.vacationCarryoverRun.findFirst({
		where: and(runOf(organizationId, fromYear), isNotNull(vacationCarryoverRun.completedAt)),
		columns: { fromYear: true },
	});
	return run !== undefined;
}
