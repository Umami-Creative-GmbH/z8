/**
 * Probe 1 (V1, V2, V3):
 * - V1: Non-UTC TZ (`America/New_York`, `Europe/Berlin`) + `connection: { timezone: "UTC" }`,
 *       top-level `options`, and `PGOPTIONS` against Direct PG and PgBouncer.
 * - V2: Round-trip `timestamp` (OID 1114), `timestamptz` (OID 1184), `date({ mode: "string" })`,
 *       `date({ mode: "date" })`, `infinity`, `-infinity`, `0001-02-03 04:05:06 BC`, microseconds,
 *       and DST boundary instants under `prepare: true` and `prepare: false` via Drizzle and raw `db.execute`.
 * - V3: `jsonb`, `text[]`, `uuid[]`, `integer[]` (repeated queries for Int32Array check),
 *       `pgEnum`, `ANY(...)`, and concurrent transactions under `prepare: false` via PgBouncer.
 */

import { SQL } from "bun";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import {
	date,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";

const DIRECT_URL = process.env.PROTO_PG_DIRECT_URL!;
const PGBOUNCER_URL = process.env.PROTO_PGBOUNCER_URL!;
const HOST_TZ = process.env.TZ ?? "(unset)";

const protoStatusEnum = pgEnum("proto_2310_status", ["pending", "approved", "rejected"]);

const protoEvents = pgTable("proto_2310_events", {
	id: uuid("id").primaryKey(),
	label: text("label").notNull(),
	tsNoTz: timestamp("ts_no_tz").notNull(),
	tsWithTz: timestamp("ts_with_tz", { withTimezone: true }).notNull(),
	dateStr: date("date_str", { mode: "string" }).notNull(),
	dateObj: date("date_obj", { mode: "date" }).notNull(),
	status: protoStatusEnum("status").notNull(),
	meta: jsonb("meta").$type<{ nested: { ok: boolean; list: (number | null)[] }; note: string | null }>(),
	tags: text("tags").array(),
	nums: integer("nums").array(),
	refIds: uuid("ref_ids").array(),
});

type CheckResult = { id: string; pass: boolean; details: Record<string, unknown> };
const results: CheckResult[] = [];

function record(id: string, pass: boolean, details: Record<string, unknown>) {
	results.push({ id, pass, details });
	const tag = pass ? "PASS" : "FAIL";
	console.log(`[${tag}] ${id}: ${JSON.stringify(details)}`);
}

async function setupSchema(directUrl: string) {
	const admin = new SQL({ url: directUrl, max: 1 });
	try {
		await admin.unsafe(`DROP TABLE IF EXISTS proto_2310_events`);
		await admin.unsafe(`DROP TYPE IF EXISTS proto_2310_status`);
		await admin.unsafe(`CREATE TYPE proto_2310_status AS ENUM ('pending', 'approved', 'rejected')`);
		await admin.unsafe(`
			CREATE TABLE proto_2310_events (
				id uuid PRIMARY KEY,
				label text NOT NULL,
				ts_no_tz timestamp NOT NULL,
				ts_with_tz timestamptz NOT NULL,
				date_str date NOT NULL,
				date_obj date NOT NULL,
				status proto_2310_status NOT NULL,
				meta jsonb,
				tags text[],
				nums integer[],
				ref_ids uuid[]
			)
		`);
	} finally {
		await admin.close();
	}
}

async function runV1() {
	// 1a. Direct PG: top-level `options` silently ignored?
	const savedPgOptions = process.env.PGOPTIONS;
	delete process.env.PGOPTIONS;
	try {
		const ignoredClient = new SQL({
			url: DIRECT_URL,
			// @ts-expect-error testing whether pg-style top-level options is ignored
			options: "-c timezone=UTC",
			max: 1,
		});
		const row = await ignoredClient.unsafe("SHOW timezone");
		const optQuery = (ignoredClient as unknown as { options?: { query?: string } }).options?.query;
		await ignoredClient.close();
		record(`V1a[${HOST_TZ}]:top-level-options-check`, true, {
			shownTimezone: row[0]?.TimeZone,
			startupQuery: optQuery,
			note: "Documents whether pg-style top-level `options` is silently ignored by Bun.SQL",
		});
	} finally {
		if (savedPgOptions !== undefined) process.env.PGOPTIONS = savedPgOptions;
	}

	// 1b. Direct PG: connection: { timezone: "UTC" } across multiple pooled connections
	{
		const client = new SQL({
			url: DIRECT_URL,
			max: 3,
			connection: { timezone: "UTC" },
		});
		try {
			const tzs = await Promise.all(
				Array.from({ length: 6 }, () => client.unsafe("SELECT current_setting('TIMEZONE') AS tz, pg_backend_pid() AS pid")),
			);
			const allUtc = tzs.every((r) => r[0]?.tz === "UTC");
			record(`V1b[${HOST_TZ}]:direct-connection-timezone-UTC`, allUtc, {
				hostTz: HOST_TZ,
				observed: tzs.map((r) => ({ tz: r[0]?.tz, pid: r[0]?.pid })),
			});
		} finally {
			await client.close();
		}
	}

	// 1c. PgBouncer (IGNORE_STARTUP_PARAMETERS: extra_float_digits): connection: { timezone: "UTC" }
	{
		const client = new SQL({
			url: PGBOUNCER_URL,
			max: 3,
			prepare: false,
			connection: { timezone: "UTC" },
		});
		try {
			const rows = await Promise.all(
				Array.from({ length: 6 }, () => client.unsafe("SELECT current_setting('TIMEZONE') AS tz")),
			);
			const allUtc = rows.every((r) => r[0]?.tz === "UTC");
			record(`V1c[${HOST_TZ}]:pgbouncer-connection-timezone-UTC`, allUtc, {
				observed: rows.map((r) => r[0]?.tz),
			});
		} catch (error) {
			record(`V1c[${HOST_TZ}]:pgbouncer-connection-timezone-UTC`, false, {
				error: String(error),
			});
		} finally {
			await client.close();
		}
	}

	// 1d. PgBouncer with PGOPTIONS="-c timezone=UTC" (matches Z8 Dockerfiles!)
	{
		const prev = process.env.PGOPTIONS;
		process.env.PGOPTIONS = "-c timezone=UTC";
		let client: SQL | undefined;
		try {
			client = new SQL({
				url: PGBOUNCER_URL,
				max: 2,
				prepare: false,
			});
			const rows = await client.unsafe("SELECT current_setting('TIMEZONE') AS tz");
			record(`V1d[${HOST_TZ}]:pgbouncer-PGOPTIONS-timezone-UTC`, rows[0]?.tz === "UTC", {
				tz: rows[0]?.tz,
			});
		} catch (error) {
			record(`V1d[${HOST_TZ}]:pgbouncer-PGOPTIONS-timezone-UTC`, false, {
				error: String(error),
				code: (error as { code?: string; errno?: string })?.code,
				errno: (error as { errno?: string })?.errno,
			});
		} finally {
			await client?.close();
			if (prev === undefined) delete process.env.PGOPTIONS;
			else process.env.PGOPTIONS = prev;
		}
	}

	// 1e. Direct PG & PgBouncer with PGOPTIONS="-c statement_timeout=15000 -c timezone=UTC"
	for (const [label, url, prepare] of [
		["direct", DIRECT_URL, true],
		["pgbouncer", PGBOUNCER_URL, false],
	] as const) {
		const prev = process.env.PGOPTIONS;
		process.env.PGOPTIONS = "-c statement_timeout=15000 -c timezone=UTC";
		let client: SQL | undefined;
		try {
			client = new SQL({ url, max: 2, prepare });
			const rows = await client.unsafe(
				"SELECT current_setting('TIMEZONE') AS tz, current_setting('statement_timeout') AS st",
			);
			record(`V1e[${HOST_TZ}]:${label}-PGOPTIONS-statement-timeout`, true, {
				tz: rows[0]?.tz,
				statementTimeout: rows[0]?.st,
			});
		} catch (error) {
			const errno = (error as { errno?: string })?.errno;
			const expectedPgBouncerReject = label === "pgbouncer" && errno === "08P01";
			record(`V1e[${HOST_TZ}]:${label}-PGOPTIONS-statement-timeout`, expectedPgBouncerReject, {
				expectedPgBouncerReject,
				error: String(error),
				code: (error as { code?: string })?.code,
				errno,
			});
		} finally {
			await client?.close();
			if (prev === undefined) delete process.env.PGOPTIONS;
			else process.env.PGOPTIONS = prev;
		}
	}
}

async function runV2ForConfig(modeLabel: string, url: string, prepare: boolean) {
	const prev = process.env.PGOPTIONS;
	delete process.env.PGOPTIONS;
	const client = new SQL({
		url,
		max: 4,
		prepare,
		connection: { timezone: "UTC" },
	});
	const db = drizzle({ client, schema: { protoEvents } });

	try {
		// Standard UTC instants including DST transitions in America/New_York & Europe/Berlin and microseconds
		const samples = [
			{
				id: crypto.randomUUID(),
				label: `${modeLabel}-dst-spring-ny`,
				ts: new Date("2026-03-08T07:30:45.123Z"), // NY spring forward
				dateStr: "2026-03-08",
				dateObj: new Date("2026-03-08T00:00:00.000Z"),
			},
			{
				id: crypto.randomUUID(),
				label: `${modeLabel}-dst-fall-berlin`,
				ts: new Date("2026-10-25T01:15:30.987Z"), // Berlin fall back
				dateStr: "2026-10-25",
				dateObj: new Date("2026-10-25T00:00:00.000Z"),
			},
			{
				id: crypto.randomUUID(),
				label: `${modeLabel}-midnight-edge`,
				ts: new Date("2024-01-02T03:04:05.678Z"),
				dateStr: "2024-01-02",
				dateObj: new Date("2024-01-02T00:00:00.000Z"),
			},
		];

		// Drizzle insert + select round-trip
		let drizzleRoundTripOk = true;
		const drizzleDiffs: unknown[] = [];
		for (const s of samples) {
			try {
				await db.insert(protoEvents).values({
					id: s.id,
					label: s.label,
					tsNoTz: s.ts,
					tsWithTz: s.ts,
					dateStr: s.dateStr,
					dateObj: s.dateObj,
					status: "approved",
					meta: { nested: { ok: true, list: [1, null, 3] }, note: "utc-check" },
					tags: ["alpha", "beta"],
					nums: [10, 20, 30],
					refIds: [s.id],
				});
				const [row] = await db.select().from(protoEvents).where(eq(protoEvents.id, s.id));
				const tsNoTzIso = row?.tsNoTz instanceof Date ? row.tsNoTz.toISOString() : String(row?.tsNoTz);
				const tsWithTzIso = row?.tsWithTz instanceof Date ? row.tsWithTz.toISOString() : String(row?.tsWithTz);
				const dateObjIso = row?.dateObj instanceof Date ? row.dateObj.toISOString() : String(row?.dateObj);
				const match =
					tsNoTzIso === s.ts.toISOString() &&
					tsWithTzIso === s.ts.toISOString() &&
					row?.dateStr === s.dateStr &&
					dateObjIso === s.dateObj.toISOString();
				if (!match) {
					drizzleRoundTripOk = false;
					drizzleDiffs.push({
						label: s.label,
						expected: { ts: s.ts.toISOString(), dateStr: s.dateStr, dateObj: s.dateObj.toISOString() },
						actual: { tsNoTzIso, tsWithTzIso, dateStr: row?.dateStr, dateObjIso },
					});
				}
			} catch (error) {
				drizzleRoundTripOk = false;
				drizzleDiffs.push({ label: s.label, error: String(error) });
			}
		}
		record(`V2a[${HOST_TZ}][${modeLabel}]:drizzle-utc-roundtrip`, drizzleRoundTripOk, {
			checked: samples.length,
			diffs: drizzleDiffs,
		});

		// Raw db.execute(sql`...`) with JS Date parameter (tests oven-sh/bun#39450!)
		try {
			const inputDate = new Date("2026-07-15T18:45:12.345Z");
			const rawRes = (await db.execute(
				sql`SELECT ${inputDate}::timestamp AS ts_no_tz, ${inputDate}::timestamptz AS ts_with_tz, to_char(${inputDate}::timestamp, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pg_text`,
			)) as unknown as Array<{ ts_no_tz: unknown; ts_with_tz: unknown; pg_text: string }>;
			const row = rawRes[0];
			const noTzIso = row?.ts_no_tz instanceof Date ? row.ts_no_tz.toISOString() : String(row?.ts_no_tz);
			const withTzIso = row?.ts_with_tz instanceof Date ? row.ts_with_tz.toISOString() : String(row?.ts_with_tz);
			const ok =
				noTzIso === inputDate.toISOString() &&
				withTzIso === inputDate.toISOString() &&
				row?.pg_text === inputDate.toISOString();
			record(`V2b[${HOST_TZ}][${modeLabel}]:raw-date-param-binding`, ok, {
				expected: inputDate.toISOString(),
				noTzIso,
				withTzIso,
				pgText: row?.pg_text,
			});
		} catch (error) {
			record(`V2b[${HOST_TZ}][${modeLabel}]:raw-date-param-binding`, false, {
				error: String(error),
			});
		}

		// Sentinels: infinity, -infinity, BC date, and microsecond truncation check
		try {
			const sentinelRows = (await db.execute(sql`
				SELECT
					'infinity'::timestamp AS pos_inf_ts,
					'-infinity'::timestamp AS neg_inf_ts,
					'infinity'::timestamptz AS pos_inf_tstz,
					'-infinity'::timestamptz AS neg_inf_tstz,
					'0001-02-03 04:05:06 BC'::timestamp AS bc_ts,
					'2026-06-15 12:34:56.123456'::timestamp AS micro_ts
			`)) as unknown as Array<Record<string, unknown>>;
			const r = sentinelRows[0] ?? {};
			const bcIso = r.bc_ts instanceof Date ? r.bc_ts.toISOString() : String(r.bc_ts);
			const microIso = r.micro_ts instanceof Date ? r.micro_ts.toISOString() : String(r.micro_ts);
			const ok =
				r.pos_inf_ts === Infinity &&
				r.neg_inf_ts === -Infinity &&
				r.pos_inf_tstz === Infinity &&
				r.neg_inf_tstz === -Infinity &&
				bcIso === "0000-02-03T04:05:06.000Z" &&
				microIso === "2026-06-15T12:34:56.123Z";
			record(`V2c[${HOST_TZ}][${modeLabel}]:sentinels-bc-microseconds`, ok, {
				pos_inf_ts: String(r.pos_inf_ts),
				neg_inf_ts: String(r.neg_inf_ts),
				pos_inf_tstz: String(r.pos_inf_tstz),
				neg_inf_tstz: String(r.neg_inf_tstz),
				bc_ts: bcIso,
				micro_ts: microIso,
			});
		} catch (error) {
			record(`V2c[${HOST_TZ}][${modeLabel}]:sentinels-bc-microseconds`, false, {
				error: String(error),
			});
		}
	} finally {
		await client.close();
		if (prev !== undefined) process.env.PGOPTIONS = prev;
	}
}

async function runV3() {
	const prev = process.env.PGOPTIONS;
	delete process.env.PGOPTIONS;
	const client = new SQL({
		url: PGBOUNCER_URL,
		max: 6,
		prepare: false,
		connection: { timezone: "UTC" },
	});
	const db = drizzle({ client, schema: { protoEvents } });

	try {
		// 3a. Drizzle jsonb, text[], uuid[], integer[] (repeated queries for Int32Array check!), pgEnum
		const id1 = crypto.randomUUID();
		const id2 = crypto.randomUUID();
		const payload = { nested: { ok: true, list: [1, null, 42] }, note: null };
		await db.insert(protoEvents).values([
			{
				id: id1,
				label: "v3-row-1",
				tsNoTz: new Date("2026-05-01T10:00:00.000Z"),
				tsWithTz: new Date("2026-05-01T10:00:00.000Z"),
				dateStr: "2026-05-01",
				dateObj: new Date("2026-05-01T00:00:00.000Z"),
				status: "pending",
				meta: payload,
				tags: ["one", "two,with,comma", 'quote"test'],
				nums: [1, 2, 3, -4],
				refIds: [id1, id2],
			},
			{
				id: id2,
				label: "v3-row-2",
				tsNoTz: new Date("2026-05-02T10:00:00.000Z"),
				tsWithTz: new Date("2026-05-02T10:00:00.000Z"),
				dateStr: "2026-05-02",
				dateObj: new Date("2026-05-02T00:00:00.000Z"),
				status: "rejected",
				meta: { nested: { ok: false, list: [] }, note: "hello" },
				tags: [],
				nums: [],
				refIds: [],
			},
		]);

		// Query repeatedly (5 times) to detect post-1.5.0 Int32Array regression on repeated integer[] reads!
		const repeatedNumsInfo: Array<{ iter: number; isArray: boolean; ctor: string; val: unknown }> = [];
		let drizzleTypesOk = true;
		let sampleMeta: unknown = null;
		let sampleTags: unknown = null;
		let sampleRefIds: unknown = null;
		for (let i = 0; i < 5; i++) {
			const [row] = await db.select().from(protoEvents).where(eq(protoEvents.id, id1));
			const numsCtor = row?.nums?.constructor?.name ?? typeof row?.nums;
			const isArr = Array.isArray(row?.nums);
			sampleMeta = row?.meta;
			sampleTags = row?.tags;
			sampleRefIds = row?.refIds;
			repeatedNumsInfo.push({ iter: i, isArray: isArr, ctor: numsCtor, val: row?.nums ? Array.from(row.nums) : row?.nums });
			if (
				!row ||
				!Bun.deepEquals(row.meta, payload) ||
				!Array.isArray(row.tags) ||
				row.tags[1] !== "two,with,comma" ||
				row.tags[2] !== 'quote"test' ||
				row.status !== "pending" ||
				!isArr ||
				!Array.isArray(row.refIds) ||
				row.refIds.length !== 2
			) {
				drizzleTypesOk = false;
			}
		}
		record(`V3a[${HOST_TZ}]:pgbouncer-prepare-false-drizzle-types`, drizzleTypesOk, {
			sampleMeta,
			sampleTags,
			sampleRefIds,
			repeatedNumsInfo,
		});

		// 3b. Raw db.execute with plain JS object (jsonb - tests oven-sh/bun#30221!)
		try {
			const plainObj = { hello: "world", count: 7, nested: { a: true } };
			const rawJsonRes = (await db.execute(
				sql`SELECT ${plainObj}::jsonb AS j`,
			)) as unknown as Array<{ j: unknown }>;
			const ok = Bun.deepEquals(rawJsonRes[0]?.j, plainObj);
			record(`V3b[${HOST_TZ}]:pgbouncer-prepare-false-raw-jsonb-object`, ok, {
				actual: rawJsonRes[0]?.j,
				type: typeof rawJsonRes[0]?.j,
			});
		} catch (error) {
			record(`V3b[${HOST_TZ}]:pgbouncer-prepare-false-raw-jsonb-object`, false, {
				error: String(error),
			});
		}

		// 3c-1. Drizzle `inArray()` over uuid column under prepare: false
		try {
			const inArrRes = await db
				.select({ id: protoEvents.id, status: protoEvents.status })
				.from(protoEvents)
				.where(inArray(protoEvents.id, [id1, id2]));
			record(`V3c1[${HOST_TZ}]:pgbouncer-prepare-false-drizzle-inArray`, inArrRes.length === 2, {
				count: inArrRes.length,
			});
		} catch (error) {
			record(`V3c1[${HOST_TZ}]:pgbouncer-prepare-false-drizzle-inArray`, false, {
				error: String(error),
			});
		}

		// 3c-2. Raw `client.unsafe("... ANY($1::uuid[])", [[id1, id2]])` (tests oven-sh/bun#29551!)
		try {
			const rawArrRes = await client.unsafe(
				"SELECT id, status FROM proto_2310_events WHERE id = ANY($1::uuid[]) ORDER BY label",
				[[id1, id2]],
			);
			record(`V3c2[${HOST_TZ}]:pgbouncer-prepare-false-raw-unsafe-js-array`, rawArrRes.length === 2, {
				count: rawArrRes.length,
			});
		} catch (error) {
			record(`V3c2[${HOST_TZ}]:pgbouncer-prepare-false-raw-unsafe-js-array`, false, {
				error: String(error),
			});
		}

		// 3d. Compare Bun SQL array helper client.unsafe with client.array()
		try {
			const helperArr = (client as unknown as { array?: (v: unknown[], t?: string) => unknown }).array;
			const rawTypedArr = helperArr
				? await client.unsafe(
						"SELECT id FROM proto_2310_events WHERE id = ANY($1) ORDER BY label",
						[helperArr([id1, id2], "UUID")],
					)
				: null;
			record(`V3d[${HOST_TZ}]:pgbouncer-prepare-false-client-array-helper`, Array.isArray(rawTypedArr) && rawTypedArr.length === 2, {
				hasArrayHelper: typeof helperArr === "function",
				count: Array.isArray(rawTypedArr) ? rawTypedArr.length : null,
			});
		} catch (error) {
			record(`V3d[${HOST_TZ}]:pgbouncer-prepare-false-client-array-helper`, false, {
				error: String(error),
			});
		}

		// 3e. Concurrent transactions through PgBouncer POOL_MODE: transaction under prepare: false
		try {
			const txCount = 20;
			const txResults = await Promise.all(
				Array.from({ length: txCount }, (_, idx) =>
					db.transaction(async (tx) => {
						const rowId = crypto.randomUUID();
						await tx.insert(protoEvents).values({
							id: rowId,
							label: `v3-tx-${idx}`,
							tsNoTz: new Date("2026-05-03T12:00:00.000Z"),
							tsWithTz: new Date("2026-05-03T12:00:00.000Z"),
							dateStr: "2026-05-03",
							dateObj: new Date("2026-05-03T00:00:00.000Z"),
							status: idx % 2 === 0 ? "approved" : "pending",
							meta: { nested: { ok: true, list: [idx] }, note: `tx-${idx}` },
							tags: [`t${idx}`],
							nums: [idx, idx + 1],
							refIds: [rowId],
						});
						const [fetched] = await tx.select().from(protoEvents).where(eq(protoEvents.id, rowId));
						return fetched?.label === `v3-tx-${idx}`;
					}),
				),
			);
			const allPassed = txResults.every(Boolean);
			record(`V3e[${HOST_TZ}]:pgbouncer-prepare-false-concurrent-tx`, allPassed, {
				txCount,
				passed: txResults.filter(Boolean).length,
			});
		} catch (error) {
			record(`V3e[${HOST_TZ}]:pgbouncer-prepare-false-concurrent-tx`, false, {
				error: String(error),
			});
		}

		// 3f. Control check: prepare: true through PgBouncer POOL_MODE: transaction (does it fail?)
		{
			const prepClient = new SQL({
				url: PGBOUNCER_URL,
				max: 4,
				prepare: true,
				connection: { timezone: "UTC" },
			});
			try {
				await Promise.all(
					Array.from({ length: 16 }, (_, idx) =>
						prepClient.unsafe("SELECT $1::int AS n, pg_sleep(0.02)", [idx]),
					),
				);
				record(`V3f[${HOST_TZ}]:pgbouncer-prepare-true-control`, true, {
					note: "Succeeded under PgBouncer (check if PgBouncer max_prepared_statements is > 0 by default)",
				});
			} catch (error) {
				record(`V3f[${HOST_TZ}]:pgbouncer-prepare-true-control`, false, {
					expectedFailureUnderTxPool: true,
					error: String(error),
				});
			} finally {
				await prepClient.close();
			}
		}
	} finally {
		await client.close();
		if (prev !== undefined) process.env.PGOPTIONS = prev;
	}
}

await setupSchema(DIRECT_URL);
await runV1();
await runV2ForConfig("direct-prepare-true", DIRECT_URL, true);
await runV2ForConfig("direct-prepare-false", DIRECT_URL, false);
await runV2ForConfig("pgbouncer-prepare-false", PGBOUNCER_URL, false);
await runV3();

console.log(`PROBE1_SUMMARY_JSON:${JSON.stringify(results)}`);
