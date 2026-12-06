import { and, eq, gt, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { complianceException } from "@/db/schema";
import { compareInstants, dateFromInstant, type Instant } from "@/lib/datetime/temporal-core";

/** The `compliance_exception` table, or an alias of it in a hand-written query. */
export interface ComplianceExceptionStatusColumns {
	status: PgColumn;
	validUntil: PgColumn;
}

/**
 * Matches the compliance exceptions still awaiting a decision at `now`: pending, with their
 * 24-hour validity window still open. Once `valid_until` passes, the Approval inbox lists an
 * exception as expired, so counts and lists that link there must leave it out too (#1977).
 *
 * Pass `exception` to match through an alias (`alias(complianceException, "exception")`); an
 * `update compliance_exception` matches through the table itself, the default.
 */
export function awaitingComplianceExceptionDecision(
	now: Instant,
	exception: ComplianceExceptionStatusColumns = complianceException,
): SQL {
	// `and` of two defined conditions is always one: it is only `undefined` for none.
	return and(
		eq(exception.status, "pending"),
		gt(exception.validUntil, dateFromInstant(now)),
	) as SQL;
}

/**
 * Whether a compliance exception has expired at `now`: left undecided past its 24-hour validity,
 * from `validUntil` on, or already stored as expired. The row-level twin of
 * `awaitingComplianceExceptionDecision`: a pending exception is expired exactly when that
 * predicate no longer matches it, so My Requests shows as expired what the counts leave out.
 */
export function complianceExceptionExpired(
	exception: { status: (typeof complianceException.$inferSelect)["status"]; validUntil: Instant },
	now: Instant,
): boolean {
	if (exception.status === "expired") return true;
	return exception.status === "pending" && compareInstants(exception.validUntil, now) <= 0;
}
