/**
 * The rows of a raw SQL result (`db.execute()`, `tx.execute()`), whatever the driver.
 *
 * `drizzle-orm/node-postgres` answers with pg's `QueryResult` (`{ rows, rowCount, ... }`);
 * `drizzle-orm/bun-sql` answers with Bun.SQL's result, a native `Array` of the rows. Unit tests
 * mock the `{ rows }` shape. Read rows through here, never `.rows`, so code works on both
 * drivers without patching any prototype.
 */

/** A raw SQL result: a native Array of rows, or an object carrying them as `rows`. */
export type SqlRowsResult<T> = readonly T[] | { readonly rows: readonly T[] };

/** The rows of a raw SQL result; the same array the driver returned. */
export function sqlRows<T>(result: SqlRowsResult<T>): T[] {
	return (Array.isArray(result) ? result : (result as { rows: readonly T[] }).rows) as T[];
}

/**
 * The rows of an untyped value that should be a raw SQL result, or undefined when it is
 * neither shape. For seams that receive results as `unknown` and refuse malformed ones.
 */
export function readSqlRows(result: unknown): unknown[] | undefined {
	if (Array.isArray(result)) return result;
	if (result !== null && typeof result === "object" && "rows" in result) {
		const { rows } = result;
		if (Array.isArray(rows)) return rows;
	}
	return undefined;
}
