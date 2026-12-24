import "server-only";

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { vacationCarryoverRun } from "@/db/schema";
import { createLogger } from "@/lib/logger";

const logger = createLogger("vacation-carryover-run");

/** One run's hold on the annual carryover of an organization and source year. */
export type VacationCarryoverClaim = { organizationId: string; fromYear: number; claimId: string };

const heldBy = (claim: VacationCarryoverClaim) =>
	and(
		eq(vacationCarryoverRun.organizationId, claim.organizationId),
		eq(vacationCarryoverRun.fromYear, claim.fromYear),
		eq(vacationCarryoverRun.claimId, claim.claimId),
	);

/**
 * Claims the scheduled annual carryover from `fromYear`. Null when it is completed or another run is
 * working on it: the slower of two overlapping runs would write its amounts over carryover HR changed
 * after the faster one finished. An uncompleted claim lapses after an hour, far longer than one
 * organization takes, so a later daily run takes over from a worker that crashed. Should that worker
 * still be alive, its old claim no longer lets it write, complete or release anything.
 */
export async function claimVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<VacationCarryoverClaim | null> {
	const [claimed] = await db
		.insert(vacationCarryoverRun)
		.values({ organizationId, fromYear })
		.onConflictDoUpdate({
			target: [vacationCarryoverRun.organizationId, vacationCarryoverRun.fromYear],
			set: { claimId: sql`gen_random_uuid()`, startedAt: sql`now()` },
			setWhere: and(
				isNull(vacationCarryoverRun.completedAt),
				sql`${vacationCarryoverRun.startedAt} < now() - interval '1 hour'`,
			),
		})
		.returning({ claimId: vacationCarryoverRun.claimId });
	return claimed ? { organizationId, fromYear, claimId: claimed.claimId } : null;
}

/** Ends the whole run of the organization, not only the current employee. */
export class VacationCarryoverClaimLostError extends Error {
	constructor() {
		super("Another run took over the annual carryover");
	}
}

/**
 * Throws, so that the transaction rolls back, when another run took the claim over. Until the
 * transaction ends, no other run can take it. Call it after locking the employee.
 */
export async function requireVacationCarryoverClaim(
	tx: Pick<typeof db, "select">,
	claim: VacationCarryoverClaim,
): Promise<void> {
	const [held] = await tx
		.select({ claimId: vacationCarryoverRun.claimId })
		.from(vacationCarryoverRun)
		.where(heldBy(claim))
		.for("share");
	if (!held) throw new VacationCarryoverClaimLostError();
}

/** Records that the claimed carryover finished, so no later run repeats it. */
export async function completeVacationCarryoverRun(claim: VacationCarryoverClaim): Promise<void> {
	await db
		.update(vacationCarryoverRun)
		.set({ completedAt: sql`now()` })
		.where(heldBy(claim));
}

/** Gives up a claim whose carryover failed. If that fails too, the claim lapses by itself. */
export async function releaseVacationCarryoverRun(claim: VacationCarryoverClaim): Promise<void> {
	try {
		await db
			.delete(vacationCarryoverRun)
			.where(and(heldBy(claim), isNull(vacationCarryoverRun.completedAt)));
	} catch (error) {
		logger.error({ ...claim, error }, "Failed to release the carryover claim");
	}
}

/** Whether the scheduled annual carryover from `fromYear` finished for the organization. */
export async function hasCompletedVacationCarryoverRun(
	organizationId: string,
	fromYear: number,
): Promise<boolean> {
	const run = await db.query.vacationCarryoverRun.findFirst({
		where: and(
			eq(vacationCarryoverRun.organizationId, organizationId),
			eq(vacationCarryoverRun.fromYear, fromYear),
			isNotNull(vacationCarryoverRun.completedAt),
		),
		columns: { fromYear: true },
	});
	return run !== undefined;
}
