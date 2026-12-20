/**
 * THROWAWAY PROTOTYPE for Wayfinder #2310 (not for production merge).
 *
 * Demonstrates a Drizzle-compatible instrumented `Bun.SQL` wrapper that:
 * 1. Preserves lazy `SQLQuery` methods (`.values()`, `.raw()`, `.simple()`, `.cancel()`),
 *    which `drizzle-orm/bun-sql` relies on for `client.unsafe(query, params).values()`.
 * 2. Defers work via an injectable `io()` hook (Next.js `next/cache` `io()`) before
 *    opening spans or executing queries.
 * 3. Emits OpenTelemetry `db.query` and `db.pool.reserve` spans with numeric-only
 *    fixture response attributes (`db.response.returned_rows`, `db.response.affected_rows`).
 * 4. Recursively wraps `begin()` / `transaction()` / `savepoint()` transaction handles
 *    and `reserve()` handles so inner queries stay instrumented.
 * 5. Normalizes PostgreSQL SQLSTATE extraction across Bun's `error.errno` and pg's `error.code`.
 */

import { type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { SQL } from "bun";

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const EXPECTED_ERROR_CODES = new Set(["42P01"]);

export interface BunSqlObserverHooks {
	io?: () => Promise<void> | void;
	tracerName?: string;
	databaseName?: string;
	observeFixtureMetrics?: boolean;
	onQueryObserved?: (event: {
		operation: string;
		returnedRows?: number;
		affectedRows?: number;
		errorCode?: string;
	}) => void;
	onUnexpectedError?: (error: unknown, operation: string) => void;
}

/**
 * Extracts a 5-character PostgreSQL SQLSTATE from `Bun.SQL.PostgresError`,
 * `DrizzleQueryError`, or `pg.DatabaseError` across the `.cause` chain.
 */
export function extractPostgresSqlState(error: unknown): string | undefined {
	let current: unknown = error;
	const seen = new Set<unknown>();
	while (current && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		const record = current as { errno?: unknown; code?: unknown; cause?: unknown };
		if (typeof record.errno === "string" && SQLSTATE_PATTERN.test(record.errno)) {
			return record.errno;
		}
		if (typeof record.code === "string" && SQLSTATE_PATTERN.test(record.code)) {
			return record.code;
		}
		current = record.cause;
	}
	return undefined;
}

function attachNumericResultAttributes(span: Span, result: unknown): {
	returnedRows?: number;
	affectedRows?: number;
} {
	const metrics: { returnedRows?: number; affectedRows?: number } = {};
	if (Array.isArray(result)) {
		metrics.returnedRows = result.length;
		span.setAttribute("db.response.returned_rows", result.length);
		const maybeMeta = result as unknown[] & { affectedRows?: unknown; count?: unknown };
		const affected =
			typeof maybeMeta.affectedRows === "number"
				? maybeMeta.affectedRows
				: typeof maybeMeta.count === "number"
					? maybeMeta.count
					: undefined;
		if (affected !== undefined && Number.isSafeInteger(affected) && affected >= 0) {
			metrics.affectedRows = affected;
			span.setAttribute("db.response.affected_rows", affected);
		}
	}
	return metrics;
}

/**
 * Wraps a lazy `Bun.SQL` `SQLQuery` PromiseLike without eagerly invoking it.
 * Chained mode methods (`.values()`, `.raw()`, `.simple()`, `.cancel()`) stay intact
 * and execute inside the same `io()` + OTel span lifecycle when awaited.
 */
function wrapLazySqlQuery<T extends object>(
	createQuery: () => T,
	operation: string,
	hooks: BunSqlObserverHooks,
): T {
	const chainedOps: Array<{ prop: string | symbol; args: unknown[] }> = [];
	let executedPromise: Promise<unknown> | null = null;

	const run = (): Promise<unknown> => {
		if (executedPromise) return executedPromise;
		executedPromise = (async () => {
			if (hooks.io) {
				await hooks.io();
			}
			const tracer = trace.getTracer(hooks.tracerName ?? "database");
			return tracer.startActiveSpan(
				"db.query",
				{
					attributes: {
						"db.system": "postgresql",
						"db.operation": operation,
						"db.name": hooks.databaseName ?? "unknown",
					},
				},
				async (span) => {
					try {
						let queryObj: Record<PropertyKey, unknown> = createQuery() as Record<
							PropertyKey,
							unknown
						>;
						for (const step of chainedOps) {
							const fn = queryObj[step.prop];
							if (typeof fn !== "function") {
								throw new TypeError(
									`Chained SQLQuery method ${String(step.prop)} is not a function`,
								);
							}
							queryObj = Reflect.apply(fn, queryObj, step.args) as Record<
								PropertyKey,
								unknown
							>;
						}
						const result = await (queryObj as unknown as PromiseLike<unknown>);
						const metrics = hooks.observeFixtureMetrics
							? attachNumericResultAttributes(span, result)
							: {};
						hooks.onQueryObserved?.({ operation, ...metrics });
						span.setStatus({ code: SpanStatusCode.OK });
						span.end();
						return result;
					} catch (error) {
						const errorCode = extractPostgresSqlState(error);
						hooks.onQueryObserved?.({ operation, errorCode });
						span.recordException(error as Error);
						span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
						span.end();
						if (!EXPECTED_ERROR_CODES.has(errorCode ?? "")) {
							hooks.onUnexpectedError?.(error, operation);
						}
						throw error;
					}
				},
			);
		})();
		return executedPromise;
	};

	// Note: Bun.SQL queries are PromiseLike objects with chainable methods like `.values()`.
	// Returning a Proxy around a minimal target lets Drizzle call `.values()`, `.raw()`,
	// `.simple()` synchronously and then `await` the resulting PromiseLike.
	const proxy: Record<PropertyKey, unknown> = new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === "then") {
					return (
						onFulfilled?: (v: unknown) => unknown,
						onRejected?: (e: unknown) => unknown,
					) => run().then(onFulfilled, onRejected);
				}
				if (prop === "catch") {
					return (onRejected?: (e: unknown) => unknown) => run().catch(onRejected);
				}
				if (prop === "finally") {
					return (onFinally?: () => void) => run().finally(onFinally);
				}
				if (prop === "execute") {
					return () => run();
				}
				if (
					prop === "values" ||
					prop === "raw" ||
					prop === "simple" ||
					prop === "cancel"
				) {
					return (...args: unknown[]) => {
						chainedOps.push({ prop, args });
						return proxy;
					};
				}
				return undefined;
			},
		},
	);

	return proxy as unknown as T;
}

/**
 * Wraps a `Bun.SQL` client (or child `TransactionSQL` / `ReservedSQL`) with `io()` deferral,
 * OTel spans, recursive transaction/savepoint/reserve wrapping, and lazy `SQLQuery` preservation.
 */
export function createInstrumentedBunSqlClient<T extends object>(
	baseSql: T,
	hooks: BunSqlObserverHooks = {},
): T {
	return new Proxy(baseSql, {
		apply(target, thisArg, argArray) {
			return wrapLazySqlQuery(
				() => Reflect.apply(target as unknown as (...a: unknown[]) => object, thisArg, argArray),
				"query",
				hooks,
			);
		},
		get(target, prop, receiver) {
			if (prop === "unsafe") {
				return (query: string, params?: unknown[]) =>
					wrapLazySqlQuery(
						() =>
							(target as unknown as SQL).unsafe(
								query,
								params as never,
							) as unknown as object,
						"query",
						hooks,
					);
			}

			if (prop === "file") {
				return (path: string, params?: unknown[]) =>
					wrapLazySqlQuery(
						() =>
							(target as unknown as SQL).file(path, params as never) as unknown as object,
						"file",
						hooks,
					);
			}

			if (prop === "begin" || prop === "transaction" || prop === "savepoint") {
				return async (...args: unknown[]) => {
					if (hooks.io) {
						await hooks.io();
					}
					// Both `begin(cb)` and `begin(options, cb)` are valid signatures in Bun.SQL.
					const wrappedArgs = args.map((arg) =>
						typeof arg === "function"
							? (tx: object) => arg(createInstrumentedBunSqlClient(tx, hooks))
							: arg,
					);
					const fn = Reflect.get(target, prop, target);
					return Reflect.apply(fn as (...a: unknown[]) => unknown, target, wrappedArgs);
				};
			}

			if (prop === "reserve") {
				return async (...args: unknown[]) => {
					if (hooks.io) {
						await hooks.io();
					}
					const tracer = trace.getTracer(hooks.tracerName ?? "database");
					return tracer.startActiveSpan(
						"db.pool.reserve",
						{
							attributes: {
								"db.system": "postgresql",
								"db.operation": "reserve",
								"db.name": hooks.databaseName ?? "unknown",
							},
						},
						async (span) => {
							try {
								const fn = Reflect.get(target, prop, target);
								const reserved = (await Reflect.apply(
									fn as (...a: unknown[]) => Promise<object>,
									target,
									args,
								)) as object;
								span.setStatus({ code: SpanStatusCode.OK });
								span.end();
								return createInstrumentedBunSqlClient(reserved, hooks);
							} catch (error) {
								span.recordException(error as Error);
								span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
								span.end();
								throw error;
							}
						},
					);
				};
			}

			const value = Reflect.get(target, prop, target);
			if (typeof value === "function") {
				return value.bind(target);
			}
			// Preserve `receiver` for getters if needed, otherwise return target property
			void receiver;
			return value;
		},
	});
}

/**
 * Creates a unit-test refusing proxy analogous to `apps/webapp/src/db/unit-project-guard.ts`
 * since `Bun.SQL` has no `PoolConfig.Client` override.
 */
export function createRefusingBunSqlClient(onRefused: (operation: string) => void): SQL {
	const refuse = (op: string): never => {
		onRefused(op);
		throw new Error(
			`PostgreSQL access (${op}) is refused in unit tests: move database tests to *.integration.test.ts`,
		);
	};
	const callable = function () {
		return refuse("tagged-template");
	};
	return new Proxy(callable, {
		apply() {
			return refuse("tagged-template");
		},
		get(_target, prop) {
			if (
				prop === "unsafe" ||
				prop === "begin" ||
				prop === "transaction" ||
				prop === "reserve" ||
				prop === "connect" ||
				prop === "file"
			) {
				return () => refuse(String(prop));
			}
			if (prop === "close" || prop === "end") {
				return async () => {};
			}
			return undefined;
		},
	}) as unknown as SQL;
}
