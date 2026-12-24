import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { vacationCarryoverRun } from "@/db/schema";

const SCHEDULED_CARRYOVER_LOCK = "vacation-carryover-run";

/**
 * Runs `carryOver` unless another scheduled carryover is still working; then returns undefined
 * without waiting. Two overlapping runs could otherwise both find no record, and the slower one would
 * write its amounts over carryover HR changed after the faster one finished.
 *
 * One lock covers all organizations, so a run holds a single pool connection however many
 * organizations it processes. It is a transaction lock because PgBouncer pools by transaction. The
 * transaction does nothing else: `carryOver` commits its work on its own connections.
 */
export async function withScheduledCarryoverLock<T>(
	carryOver: () => Promise<T>,
): Promise<T | undefined> {
	return db.transaction(async (tx) => {
		const { rows } = await tx.execute<{ acquired: boolean }>(
			sql`select pg_try_advisory_xact_lock(hashtextextended(${SCHEDULED_CARRYOVER_LOCK}, 0)) as acquired`,
		);
		return rows[0]?.acquired ? carryOver() : undefined;
	});
}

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

/** Records the finished carryover; repeating it changes nothing. */
export async function recordVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<void> {
	await db.insert(vacationCarryoverRun).values({ organizationId, fromYear }).onConflictDoNothing();
}
