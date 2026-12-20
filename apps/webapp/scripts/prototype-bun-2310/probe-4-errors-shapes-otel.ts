/**
 * Probe 4 (V8, V9, V10):
 * - V8: Trigger real PG errors (23505, 23503, 23514, 23P01, 40001, 42P01, 55P03, 57014)
 *       through Drizzle and inspect exact `error` and `error.cause` properties.
 * - V9: Inspect `db.execute()` return shape for SELECT, UPDATE, and UPDATE ... RETURNING.
 * - V10: Validate `apps/webapp/src/db/bun-sql.prototype.ts` (`createInstrumentedBunSqlClient`
 *        and `createRefusingBunSqlClient`) with OTel `InMemorySpanExporter`,
 *        `FixturePerformanceSpanProcessor`, `io()` ordering, Drizzle `.values()`,
 *        nested transactions (savepoints), `captureAuthTransactions(db)`, and expected `42P01` suppression.
 */

import { trace } from "@opentelemetry/api";
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	TracerProvider,
} from "@opentelemetry/sdk-trace";
import { SQL } from "bun";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { check, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
	createInstrumentedBunSqlClient,
	createRefusingBunSqlClient,
	extractPostgresSqlState,
} from "../../src/db/bun-sql.prototype";
import {
	captureAuthTransactions,
	currentAuthTransaction,
	queueAfterAuthTransactionCommit,
} from "../../src/lib/auth/auth-transaction";

const DIRECT_URL = process.env.PROTO_PG_DIRECT_URL!;

const protoItems = pgTable(
	"proto_2310_items",
	{
		id: text("id").primaryKey(),
		code: text("code").notNull(),
		amount: integer("amount").notNull(),
		parentId: text("parent_id"),
	},
	(t) => [
		uniqueIndex("proto_2310_items_code_uidx").on(t.code),
		check("proto_2310_items_amount_pos", sql`${t.amount} > 0`),
	],
);

type CheckResult = { id: string; pass: boolean; details: Record<string, unknown> };
const results: CheckResult[] = [];

function record(id: string, pass: boolean, details: Record<string, unknown>) {
	results.push({ id, pass, details });
	const tag = pass ? "PASS" : "FAIL";
	console.log(`[${tag}] ${id}: ${JSON.stringify(details)}`);
}

async function setupTables() {
	const admin = new SQL({ url: DIRECT_URL, max: 1 });
	try {
		await admin.unsafe(`DROP TABLE IF EXISTS proto_2310_excl`);
		await admin.unsafe(`DROP TABLE IF EXISTS proto_2310_items`);
		await admin.unsafe(`CREATE EXTENSION IF NOT EXISTS btree_gist`);
		await admin.unsafe(`
			CREATE TABLE proto_2310_items (
				id text PRIMARY KEY,
				code text NOT NULL UNIQUE,
				amount integer NOT NULL CONSTRAINT proto_2310_items_amount_pos CHECK (amount > 0),
				parent_id text REFERENCES proto_2310_items(id)
			)
		`);
		await admin.unsafe(`
			CREATE TABLE proto_2310_excl (
				id serial PRIMARY KEY,
				k text NOT NULL,
				r int4range NOT NULL,
				EXCLUDE USING gist (k WITH =, r WITH &&)
			)
		`);
	} finally {
		await admin.close();
	}
}

function inspectError(error: unknown) {
	const e = error as Record<string, unknown> | null;
	const c = (e?.cause as Record<string, unknown> | undefined) ?? undefined;
	return {
		topName: e?.name,
		topCode: e?.code,
		topErrno: e?.errno,
		causeName: c?.name,
		causeCode: c?.code,
		causeErrno: c?.errno,
		causeConstraint: c?.constraint,
		causeDetail: c?.detail,
		causeTable: c?.table,
		causeColumn: c?.column,
		extractedSqlState: extractPostgresSqlState(error),
	};
}

async function runV8() {
	const client = new SQL({ url: DIRECT_URL, max: 4, connection: { timezone: "UTC" } });
	const db = drizzle({ client, schema: { protoItems } });

	try {
		await db.insert(protoItems).values({ id: "i1", code: "C1", amount: 10 });

		const observed: Record<string, ReturnType<typeof inspectError>> = {};

		// 23505 unique_violation
		try {
			await db.insert(protoItems).values({ id: "i2", code: "C1", amount: 5 });
		} catch (err) {
			observed["23505"] = inspectError(err);
		}

		// 23503 foreign_key_violation
		try {
			await db.insert(protoItems).values({ id: "i3", code: "C3", amount: 5, parentId: "missing" });
		} catch (err) {
			observed["23503"] = inspectError(err);
		}

		// 23514 check_violation
		try {
			await db.insert(protoItems).values({ id: "i4", code: "C4", amount: -1 });
		} catch (err) {
			observed["23514"] = inspectError(err);
		}

		// 23P01 exclusion_violation
		await db.execute(sql`INSERT INTO proto_2310_excl (k, r) VALUES ('a', int4range(1, 10))`);
		try {
			await db.execute(sql`INSERT INTO proto_2310_excl (k, r) VALUES ('a', int4range(5, 15))`);
		} catch (err) {
			observed["23P01"] = inspectError(err);
		}

		// 42P01 undefined_table
		try {
			await db.execute(sql`SELECT * FROM proto_2310_does_not_exist_table`);
		} catch (err) {
			observed["42P01"] = inspectError(err);
		}

		// 55P03 lock_not_available (FOR UPDATE NOWAIT against a locked row)
		const locker = await client.reserve();
		try {
			await locker.unsafe("BEGIN");
			await locker.unsafe("SELECT * FROM proto_2310_items WHERE id = 'i1' FOR UPDATE");
			try {
				await db.execute(sql`SELECT * FROM proto_2310_items WHERE id = 'i1' FOR UPDATE NOWAIT`);
			} catch (err) {
				observed["55P03"] = inspectError(err);
			}
		} finally {
			await locker.unsafe("ROLLBACK");
			locker.release();
		}

		// 57014 query_canceled (statement_timeout)
		try {
			await db.transaction(async (tx) => {
				await tx.execute(sql`SET LOCAL statement_timeout = '50ms'`);
				await tx.execute(sql`SELECT pg_sleep(1)`);
			});
		} catch (err) {
			observed["57014"] = inspectError(err);
		}

		// 40001 serialization_failure
		{
			const r1 = await client.reserve();
			const r2 = await client.reserve();
			try {
				await r1.unsafe("BEGIN ISOLATION LEVEL SERIALIZABLE");
				await r2.unsafe("BEGIN ISOLATION LEVEL SERIALIZABLE");
				await r1.unsafe("SELECT sum(amount) FROM proto_2310_items");
				await r2.unsafe("SELECT sum(amount) FROM proto_2310_items");
				await r1.unsafe("INSERT INTO proto_2310_items (id, code, amount) VALUES ('s1', 'S1', 1)");
				await r2.unsafe("INSERT INTO proto_2310_items (id, code, amount) VALUES ('s2', 'S2', 2)");
				await r1.unsafe("COMMIT");
				try {
					await r2.unsafe("COMMIT");
				} catch (err) {
					observed["40001"] = inspectError(err);
				}
			} finally {
				await r1.unsafe("ROLLBACK").catch(() => {});
				await r2.unsafe("ROLLBACK").catch(() => {});
				r1.release();
				r2.release();
			}
		}

		const expectedStates = ["23505", "23503", "23514", "23P01", "42P01", "55P03", "57014", "40001"];
		const allExtracted = expectedStates.every((st) => observed[st]?.extractedSqlState === st);
		record("V8:postgres-sqlstate-error-shapes", allExtracted, {
			expectedStates,
			allExtracted,
			sample23505: observed["23505"],
			sample23503: observed["23503"],
			sample42P01: observed["42P01"],
			sample40001: observed["40001"],
			allSqlStates: Object.fromEntries(
				expectedStates.map((st) => [
					st,
					{
						causeCode: observed[st]?.causeCode ?? observed[st]?.topCode,
						causeErrno: observed[st]?.causeErrno ?? observed[st]?.topErrno,
						constraint: observed[st]?.causeConstraint,
					},
				]),
			),
		});
	} finally {
		await client.close();
	}
}

async function runV9() {
	const client = new SQL({ url: DIRECT_URL, max: 2, connection: { timezone: "UTC" } });
	const db = drizzle({ client, schema: { protoItems } });
	try {
		const selectRes = (await db.execute(sql`SELECT 1 AS x UNION ALL SELECT 2 AS x`)) as unknown as Record<
			string,
			unknown
		>;
		const updateRes = (await db.execute(
			sql`UPDATE proto_2310_items SET amount = amount + 1 WHERE id = 'i1'`,
		)) as unknown as Record<string, unknown>;
		const updateReturningRes = (await db.execute(
			sql`UPDATE proto_2310_items SET amount = amount + 1 WHERE id = 'i1' RETURNING id, amount`,
		)) as unknown as Record<string, unknown>;

		const summarize = (val: Record<string, unknown>) => ({
			isArray: Array.isArray(val),
			length: Array.isArray(val) ? val.length : null,
			count: val.count,
			affectedRows: val.affectedRows,
			command: val.command,
			hasRowsProp: "rows" in val,
			hasRowCountProp: "rowCount" in val,
			sample: Array.isArray(val) ? val[0] : null,
		});

		const selectSummary = summarize(selectRes);
		const updateSummary = summarize(updateRes);
		const updateRetSummary = summarize(updateReturningRes);

		record("V9:db-execute-result-shapes", selectSummary.isArray && !selectSummary.hasRowsProp, {
			select: selectSummary,
			update: updateSummary,
			updateReturning: updateRetSummary,
		});
	} finally {
		await client.close();
	}
}

async function runV10() {
	// Set up real OpenTelemetry InMemorySpanExporter (OTel SDK v3 takes `{ exporter }`)
	const exporter = new InMemorySpanExporter();
	const provider = new TracerProvider({
		spanProcessors: [new SimpleSpanProcessor({ exporter })],
	});
	trace.setGlobalTracerProvider(provider);

	const eventLog: string[] = [];
	const observedQueries: Array<{ operation: string; returnedRows?: number; affectedRows?: number; errorCode?: string }> = [];
	const unexpectedErrors: string[] = [];

	const baseSql = new SQL({ url: DIRECT_URL, max: 4, connection: { timezone: "UTC" } });
	const instrumentedSql = createInstrumentedBunSqlClient(baseSql, {
		io: async () => {
			eventLog.push("io");
			await Promise.resolve();
		},
		tracerName: "database",
		databaseName: "proto_2310",
		observeFixtureMetrics: true,
		onQueryObserved: (ev) => {
			eventLog.push(`observed:${ev.operation}`);
			observedQueries.push(ev);
		},
		onUnexpectedError: (err) => {
			unexpectedErrors.push(extractPostgresSqlState(err) ?? String(err));
		},
	});

	const db = drizzle({ client: instrumentedSql, schema: { protoItems } });

	try {
		// 10a. Drizzle select() (calls client.unsafe().values()!), insert().returning(), db.query.*
		const inserted = await db
			.insert(protoItems)
			.values({ id: "v10-1", code: "V10-1", amount: 50 })
			.returning();
		const selected = await db.select().from(protoItems).where(eq(protoItems.id, "v10-1"));
		const relational = await db.query.protoItems.findFirst({
			where: eq(protoItems.id, "v10-1"),
		});

		// 10b. Nested transaction (savepoint)
		await db.transaction(async (tx) => {
			await tx
				.insert(protoItems)
				.values({ id: "v10-tx", code: "V10-TX", amount: 25 });
			await tx.transaction(async (nested) => {
				await nested
					.update(protoItems)
					.set({ amount: 30 })
					.where(eq(protoItems.id, "v10-tx"));
			});
		});

		// 10c. Expected 42P01 suppression vs unexpected 23505 logging
		try {
			await db.execute(sql`SELECT * FROM proto_2310_missing_42p01`);
		} catch {
			// expected
		}
		try {
			await db.insert(protoItems).values({ id: "v10-dup", code: "V10-1", amount: 1 });
		} catch {
			// expected unexpected error
		}

		// 10d. Reserved connection through instrumented wrapper
		const r = await instrumentedSql.reserve();
		try {
			await r.unsafe("SELECT 1 AS reserved_ok");
		} finally {
			r.release();
		}

		// 10e. captureAuthTransactions(db) — commit & rollback + queueAfterAuthTransactionCommit
		const authDb = captureAuthTransactions(db);
		let commitHookRan = false;
		let rollbackHookRan = false;
		let activeInsideTx = false;

		await authDb.transaction(async () => {
			activeInsideTx = currentAuthTransaction() !== null;
			// Write through proxied `authDb` (must reroute to active BunSQLTransaction!)
			await authDb.insert(protoItems).values({ id: "v10-auth-ok", code: "AUTH-OK", amount: 99 });
			// Nested transaction must join without savepoint
			await authDb.transaction(async () => {
				await authDb
					.update(protoItems)
					.set({ amount: 100 })
					.where(eq(protoItems.id, "v10-auth-ok"));
			});
			await queueAfterAuthTransactionCommit(async () => {
				commitHookRan = true;
			});
		});

		try {
			await authDb.transaction(async () => {
				await authDb
					.insert(protoItems)
					.values({ id: "v10-auth-rb", code: "AUTH-RB", amount: 77 });
				await queueAfterAuthTransactionCommit(async () => {
					rollbackHookRan = true;
				});
				// Nested failure must roll back entire coordinated transaction!
				await authDb.transaction(async () => {
					throw new Error("nested-auth-abort");
				});
			});
		} catch {
			// expected rollback
		}

		const [committedRow] = await db.select().from(protoItems).where(eq(protoItems.id, "v10-auth-ok"));
		const [rolledBackRow] = await db.select().from(protoItems).where(eq(protoItems.id, "v10-auth-rb"));

		// 10f. Unit-project refusing proxy check
		const refusedOps: string[] = [];
		const refusing = createRefusingBunSqlClient((op) => refusedOps.push(op));
		for (const call of [
			() => refusing.unsafe("SELECT 1"),
			() => refusing.begin(async () => {}),
			() => refusing.reserve(),
		]) {
			try {
				await call();
			} catch {
				// expected
			}
		}

		await provider.forceFlush();
		const spans = exporter.getFinishedSpans();
		const querySpans = spans.filter((s) => s.name === "db.query");
		const reserveSpans = spans.filter((s) => s.name === "db.pool.reserve");
		const firstEventWasIo = eventLog[0] === "io";
		const spansHaveNumericAttrs = querySpans.some(
			(s) => typeof s.attributes["db.response.returned_rows"] === "number",
		);
		const noSqlTextInSpanAttrs = spans.every(
			(s) => !("db.statement" in s.attributes) && !("drizzle.query.text" in s.attributes),
		);

		const pass =
			inserted.length === 1 &&
			selected[0]?.amount === 50 &&
			relational?.code === "V10-1" &&
			querySpans.length >= 10 &&
			reserveSpans.length === 1 &&
			firstEventWasIo &&
			spansHaveNumericAttrs &&
			noSqlTextInSpanAttrs &&
			unexpectedErrors.length === 1 &&
			unexpectedErrors[0] === "23505" &&
			activeInsideTx &&
			commitHookRan &&
			!rollbackHookRan &&
			committedRow?.amount === 100 &&
			rolledBackRow === undefined &&
			refusedOps.length === 3;

		record("V10:instrumented-wrapper-otel-io-auth-tx", pass, {
			insertedOk: inserted.length === 1,
			selectedAmount: selected[0]?.amount,
			relationalCode: relational?.code,
			querySpanCount: querySpans.length,
			reserveSpanCount: reserveSpans.length,
			firstEventWasIo,
			spansHaveNumericAttrs,
			noSqlTextInSpanAttrs,
			unexpectedErrorsLogged: unexpectedErrors,
			authTx: {
				activeInsideTx,
				commitHookRan,
				rollbackHookRan,
				committedAmount: committedRow?.amount,
				rolledBackAbsent: rolledBackRow === undefined,
			},
			refusedOps,
		});
	} finally {
		await baseSql.close();
		await provider.shutdown();
	}
}

await setupTables();
await runV8();
await runV9();
await runV10();

console.log(`PROBE4_SUMMARY_JSON:${JSON.stringify(results)}`);
