/**
 * The one place that reads a PostgreSQL error's SQLSTATE and its fields.
 *
 * `pg` puts the SQLSTATE in `.code`. Bun.SQL's `PostgresError` puts it in `.errno` and uses
 * `.code` for its own `ERR_POSTGRES_*` name. Drizzle (`DrizzleQueryError`) and Effect's
 * `DatabaseError` wrap either as `.cause`. So each error along the cause chain is read `.errno`
 * first, then `.code`, and only a 5-character SQLSTATE counts: a Node system error's numeric
 * `errno` or `ECONNREFUSED` never does.
 *
 * Mirrored by `scripts/boundary-migration-engine.js`, which runs without TypeScript; the
 * tests in `postgres-error.test.ts` hold both to the same behavior.
 */

const SQLSTATE = /^[0-9A-Z]{5}$/;
const MAX_CAUSE_DEPTH = 16;

/** The failing PostgreSQL error's SQLSTATE and the fields it names, all read from that one error. */
export interface PostgresErrorDetails {
	sqlState: string;
	message?: string;
	constraint?: string;
	detail?: string;
	table?: string;
	column?: string;
	schema?: string;
}

const DETAIL_FIELDS = ["message", "constraint", "detail", "table", "column", "schema"] as const;

function sqlStateOfOne(value: object): string | undefined {
	const { errno, code } = value as { errno?: unknown; code?: unknown };
	if (typeof errno === "string" && SQLSTATE.test(errno)) return errno;
	if (typeof code === "string" && SQLSTATE.test(code)) return code;
	return undefined;
}

/** The first error along `error`'s cause chain that carries a SQLSTATE, with its fields. */
export function extractPostgresErrorDetails(error: unknown): PostgresErrorDetails | undefined {
	const seen = new Set<unknown>();
	let current = error;
	for (
		let depth = 0;
		depth < MAX_CAUSE_DEPTH &&
		current !== null &&
		typeof current === "object" &&
		!seen.has(current);
		depth += 1
	) {
		seen.add(current);
		const sqlState = sqlStateOfOne(current);
		if (sqlState) {
			const details: PostgresErrorDetails = { sqlState };
			for (const field of DETAIL_FIELDS) {
				const value = (current as Record<string, unknown>)[field];
				if (typeof value === "string") details[field] = value;
			}
			return details;
		}
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}

/** The SQLSTATE along `error`'s cause chain, `.errno` before `.code`. */
export function extractPostgresSqlState(error: unknown): string | undefined {
	return extractPostgresErrorDetails(error)?.sqlState;
}

/**
 * Whether `error` is a PostgreSQL failure with `sqlState` (or one of several), and, when
 * `constraint` is given, on that named constraint (or one of several).
 */
export function isPostgresError(
	error: unknown,
	sqlState: string | readonly string[],
	constraint?: string | readonly string[],
): boolean {
	const details = extractPostgresErrorDetails(error);
	if (!details) return false;
	const states: readonly string[] = typeof sqlState === "string" ? [sqlState] : sqlState;
	if (!states.includes(details.sqlState)) return false;
	if (constraint === undefined) return true;
	const constraints: readonly string[] = typeof constraint === "string" ? [constraint] : constraint;
	return details.constraint !== undefined && constraints.includes(details.constraint);
}
