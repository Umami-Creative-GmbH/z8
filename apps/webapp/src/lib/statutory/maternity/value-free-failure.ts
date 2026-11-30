/**
 * Failures of queries that touch maternity protection (#2115). drizzle-orm repeats every bound value
 * in its error's message, `params` and cause, and PostgreSQL's detail may echo the row, so a raw one
 * would put who is protected, how and when into logs and trace spans. Every query on protection
 * records, or on what only protected employees are read for, runs in `withoutBoundValues`: inside
 * the caller's query callback, before `DatabaseService.query`'s span or an action's log sees it.
 */
import { unstable_rethrow } from "next/navigation";
import { DatabaseError, isAppError } from "@/lib/effect/errors";
import { errorLogSummary } from "@/lib/error-log-summary";
import { createLogger } from "@/lib/logger";

const logger = createLogger("Statutory:MaternityProtection");

/**
 * A failed maternity protection query: at most PostgreSQL's error code, no values, no cause. The
 * message names no rule or record, as it may reach restricted readers.
 */
export class MaternityProtectionFailure extends Error {
	readonly code: string | undefined;

	constructor(code: string | undefined) {
		super("The statutory check or record failed");
		this.name = "MaternityProtectionFailure";
		this.code = code;
	}
}

/** A refusal the caller is meant to see: it wraps no failed query. */
function isExpected(error: unknown): boolean {
	return (
		error instanceof MaternityProtectionFailure ||
		(isAppError(error) &&
			!(error instanceof DatabaseError) &&
			(error as { cause?: unknown }).cause === undefined)
	);
}

/**
 * Runs `work`; expected refusals pass through. Any other failure is logged as its
 * `errorLogSummary` and becomes a `MaternityProtectionFailure`. Put it around a whole transaction,
 * so a failed commit is covered too. Nesting is fine: a failure is logged and replaced once.
 */
export async function withoutBoundValues<T>(operation: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		unstable_rethrow(error);
		if (isExpected(error)) throw error;
		const summary = errorLogSummary(error);
		logger.error({ error: summary, operation }, "Maternity protection query failed");
		throw new MaternityProtectionFailure(summary.code);
	}
}
