import { and, eq, gt, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { complianceException } from "@/db/schema";
import { compareInstants, type Instant } from "@/lib/datetime/temporal-core";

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
	// To the microsecond PostgreSQL stores, truncated as the row-level rule compares: a `Date`
	// would drop the microseconds, and a cast of nanoseconds would round them.
	const at = now.round({ smallestUnit: "microsecond", roundingMode: "trunc" }).toString();
	// `and` of two defined conditions is always one: it is only `undefined` for none.
	return and(
		eq(exception.status, "pending"),
		gt(exception.validUntil, sql`${at}::timestamptz`),
	) as SQL;
}

/**
 * A compliance exception's instant column read as an ISO instant to the microsecond PostgreSQL
 * stores, for `parseInstant`: the precision `awaitingComplianceExceptionDecision` compares at.
 */
export function complianceExceptionInstant(column: PgColumn): SQL<string> {
	return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/**
 * Whether a compliance exception has expired at `now`: left undecided past its 24-hour validity,
 * from `validUntil` on, or already stored as expired. The row-level twin of
 * `awaitingComplianceExceptionDecision`: a pending exception is expired exactly when that
 * predicate no longer matches it, so My Requests shows as expired what the counts leave out.
 * Pass `validUntil` as stored, to the microsecond (`complianceExceptionInstant`), never through a
 * `Date`, which drops the microseconds.
 */
export function complianceExceptionExpired(
	exception: { status: (typeof complianceException.$inferSelect)["status"]; validUntil: Instant },
	now: Instant,
): boolean {
	if (exception.status === "expired") return true;
	return exception.status === "pending" && compareInstants(exception.validUntil, now) <= 0;
}
