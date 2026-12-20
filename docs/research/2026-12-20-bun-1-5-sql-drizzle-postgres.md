# Bun 1.5 `Bun.SQL` with Drizzle ORM `0.45.x` for Z8 PostgreSQL

Assessed on 2026-12-20 against Bun `1.5.0` primary documentation and `oven-sh/bun` issue/source history (supplemented by offline constructor/API introspection on locally installed Bun `1.4.5`), Drizzle ORM `0.45.x` (`drizzle-orm@^0.45.4` in `apps/webapp/package.json`), `@better-auth/drizzle-adapter@1.7.27`, `drizzle-kit@0.31.11`, PgBouncer documentation, OpenTelemetry JS Contrib, and the Z8 repository.

This is a primary-source research deliverable for Wayfinder ticket [#2303](https://github.com/Umami-Creative-GmbH/z8/issues/2303). No database-backed queries were executed and no tracked repository files were modified. Empirical verification items are explicitly assigned to prototype ticket `#2310`.

---

## Executive Summary & Recommendation

**Recommendation: Do not treat `Bun.SQL` (`drizzle-orm/bun-sql`) as a drop-in replacement for `pg` (`drizzle-orm/node-postgres`) in Z8. Keep `pg` until prototype `#2310` proves the PgBouncer `prepare: false` path and resolves five structural contract changes.**

`Bun.SQL` natively aligns with Z8's most sensitive timekeeping invariant—decoding PostgreSQL `timestamp without time zone` (OID `1114`) in UTC and decoding `infinity`/`-infinity` to JS `Infinity`/`-Infinity`—and supports PostgreSQL `PGOPTIONS`, startup `connection` parameters, TLS options (including custom `ca` and `checkServerIdentity`), and `sql.reserve()`. However, six concrete incompatibilities block a straightforward driver swap:

| # | Area | Severity | Summary of Gap |
| --- | --- | --- | --- |
| 1 | **PgBouncer `prepare: false` parameter encoding** | **Blocker** | Z8 runs PgBouncer in `POOL_MODE: transaction`. Disabling prepared statements (`prepare: false`) has documented Bun bugs (`oven-sh/bun#39450`, `#30221`) where `Date` falls back to `.toString()` and plain objects (`jsonb`) serialize as `"[object Object]"`, plus array/typed-array edge cases (`#29551`, v1.5.0 `integer[]` → `Int32Array`). Must be proven clean on Bun `1.5.0` in `#2310`. |
| 2 | **PostgreSQL SQLSTATE error shape (`errno` vs `code`)** | **High (Breaking)** | `Bun.SQL.PostgresError` sets `error.code = "ERR_POSTGRES_SERVER_ERROR"` and puts the 5-char PostgreSQL SQLSTATE (`"23505"`, `"23503"`, `"23514"`, `"23P01"`, `"40001"`, `"42P01"`, `"55P03"`, `"57014"`) in **`error.errno`**. Z8 inspects `.code` / `.cause.code` across 15+ production modules and migration retry logic. |
| 3 | **Raw `db.execute()` & `pool.query()` result shapes** | **High (Breaking)** | `Bun.SQL` returns an `Array` with attached metadata (`.count`, `.command`, `.affectedRows`), not `pg.QueryResult` (`{ rows, rowCount }`). Z8 has **313 `db.execute()` calls across 133 production files** (**29 reading `.rows`/`.rowCount`**) plus direct `pool.query()` callers in billing, DB installers, scripts, and integration tests. |
| 4 | **Advisory lock forced eviction (`ReservedSQL`)** | **High (Verify)** | `pg` supports `client.release(true)` to destroy a connection if `pg_advisory_unlock` fails (`seat-delivery.ts`). `Bun.SQL`'s `ReservedSQL.release()` takes no `destroy` argument; `reserved.close()` must be empirically verified in `#2310` to close *only* the reserved socket without closing the parent pool or leaking `max` pool slots. |
| 5 | **OTel spans, Next.js `io()`, & performance observer** | **High (Breaking)** | `@opentelemetry/instrumentation-pg` and `pg.Connection` cease to exist. No official `@opentelemetry/instrumentation-bun-sql` exists in `opentelemetry-js-contrib` (`#3473`). `Z8_PERFORMANCE_OBSERVER` (`z8-fixture-native-observer-v2`) hardcodes `@opentelemetry/instrumentation-pg` span names and monkey-patches `pg.Connection.prototype.{query,execute}` as an independent wire counter. |
| 6 | **Pool option & ecosystem mismatches** | **Medium** | `Bun.SQL` ignores `options` (top-level) and `min` pool size, takes timeouts in **seconds** (not `pg`'s milliseconds), and cannot eliminate `pg` from the workspace while `drizzle-kit@0.31.11` (`db:push`) requires `pg` internally. `unit-project-guard.ts` (`PoolConfig.Client`) and `integration-database.ts` also require reimplementation. |

---

## 1. Timekeeping UTC Parsing & Session Enforcement

### Z8 Invariants (`docs/refs/timekeeping.md`, `apps/webapp/src/db/postgres-utc.ts`)

- Z8 stores canonical instants in UTC and audits event-local offsets separately (`docs/refs/timekeeping.md`).
- An audit of `apps/webapp/src/db/**` shows **721 `timestamp(...)` (`without time zone`, OID `1114`)** columns—including `time_entry.timestamp` (`apps/webapp/src/db/schema/time-tracking.ts:52`)—**595 `timestamp(..., { withTimezone: true })` (OID `1184`)** columns, and **50+ `date(..., { mode: "string" })`** columns.
- Today, `apps/webapp/src/db/postgres-utc.ts` enforces three invariants on `pg`:
  1. `defaults.parseInputDatesAsUTC = true` (serialize `Date` inputs as UTC).
  2. `types.setTypeParser(1114, parsePostgresTimestampWithoutTimeZoneAsUtc)` — parses OID `1114` text as UTC `Date`, handles `infinity` → `Infinity` / `-infinity` → `-Infinity`, and handles `BC` era dates (`apps/webapp/src/db/postgres-utc.test.ts`).
  3. `withUtcPostgresSession()` appends `-c timezone=UTC` to `PoolConfig.options` (merged with `env.PGOPTIONS`), mirrored by `PGOPTIONS="-c timezone=UTC"` in all four Dockerfiles (`docker/Dockerfile.{webapp,worker,migration,db-seed}`), Kubernetes manifests (`deploy/k8s/*.yaml`), Compose (`deploy/compose/docker-compose.yml`), `apps/webapp/drizzle.config.ts`, and `apps/webapp/scripts/migrate-with-lock.js`.

### Primary-Source Findings: `Bun.SQL` & Drizzle ORM `0.45.x`

1. **OID `1114` (`timestamp without time zone`) & `timestamptz` (OID `1184`) decoding:**
   - Unlike `node-postgres` and `postgres.js` (which parse OID `1114` in the host's local timezone by default), `Bun.SQL` decodes PostgreSQL `timestamp without time zone` (OID `1114`) as **UTC** across both binary and text/simple wire paths so that `Date` objects round-trip consistently regardless of host `TZ` ([oven-sh/bun PostgreSQL SQL implementation](https://github.com/oven-sh/bun)).
   - Since Bun 1.4, PostgreSQL `infinity` and `-infinity` sentinels for `date`, `timestamp`, and `timestamptz` decode to JS `Infinity` and `-Infinity` rather than `Invalid Date` ([oven-sh/bun](https://github.com/oven-sh/bun)). This matches Z8's `parsePostgresTimestampWithoutTimeZoneAsUtc` sentinel contract (`apps/webapp/src/db/postgres-utc.test.ts:31-38`).
   - **Drizzle ORM `0.45.x` mapper fix (`#4493`):** Earlier Drizzle versions broke on `bun-sql` because `Bun.SQL` returns native `Date` objects while Drizzle's `PgTimestamp`/`PgDate` mappers expected strings (especially for `{ mode: "string" }`, which Z8 uses on 50+ `date(...)` columns). Drizzle ORM `v0.45.0` resolved this (`drizzle-team/drizzle-orm#4493`, `#5062`: *"Fixed pg mappers not handling Date instances in bun-sql:postgresql driver responses for date, timestamp types"*). Z8 pins `drizzle-orm@^0.45.4` (`apps/webapp/package.json:138`), which includes this fix.

2. **`Date` input serialization:**
   - Under `prepare: true` (default extended/binary protocol), `Bun.SQL` encodes JS `Date` values natively as UTC timestamps.
   - **Critical caveat under `prepare: false`:** `oven-sh/bun#39450` (*"SQL : prepare: false changes parameter encoding — Date and plain objects stop binding"*) documents that enabling `prepare: false` alters parameter encoding so `Date` falls back to `.toString()` (locale/host-timezone formatted string!) instead of ISO/UTC binary binding. If unfixed in Bun `1.5.0`, this directly violates Z8's UTC timekeeping invariant under PgBouncer!

3. **Enforcing `timezone=UTC` on every pooled connection:**
   - **Silent trap verified by local Bun introspection (`bun 1.4.5`):** Passing `pg`-style top-level `options: "-c timezone=UTC"` to `new SQL({ options: "-c timezone=UTC" })` is **silently ignored** (`sql.options.query === ""`).
   - **`PGOPTIONS` environment variable:** Bun documents and natively reads `PGOPTIONS` (alongside `PGHOST`, `PGPORT`, `PGUSER`/`PGUSERNAME`, `PGPASSWORD`, `PGDATABASE`, `PGSSLMODE`, `PGCONNECT_TIMEOUT`, `PGAPPNAME`, `PGCHANNELBINDING`) ([Bun SQL documentation](https://bun.com/docs/runtime/sql)). Local introspection confirms that with `process.env.PGOPTIONS = "-c timezone=UTC"`, `new SQL({ hostname, port, ... })` automatically emits `options\0-c timezone=UTC\0` in the PostgreSQL StartupMessage (`sql.options.query`).
   - **`connection` startup parameter object (PostgreSQL-only):** Passing `connection: { timezone: "UTC" }` emits `timezone\0UTC\0` in every physical connection's StartupMessage ([Bun SQL documentation](https://bun.com/docs/runtime/sql)); passing `connection: { options: "-c timezone=UTC" }` emits `options\0-c timezone=UTC\0`.
   - **PgBouncer interaction:** PgBouncer natively tracks `TimeZone` as a standard startup parameter without error ([PgBouncer configuration reference](https://www.pgbouncer.org/config.html)), whereas `options` (e.g., `-c statement_timeout=...`) is rejected unless listed in `ignore_startup_parameters` (Z8's `deploy/compose/docker-compose.yml:76` currently sets only `IGNORE_STARTUP_PARAMETERS: extra_float_digits`). Therefore, `connection: { timezone: "UTC" }` is cleaner for PgBouncer than relying solely on `options`, while preserving any operator-supplied `PGOPTIONS` (`-c statement_timeout=...`, tested in `apps/webapp/src/test/vitest-projects.test.ts:59`).
   - **`onconnect` cannot enforce UTC:** In `Bun.SQL`, `onconnect` has signature `(err: Error | null) => void`—it is a notification callback, **not** a query-capable connection handle ([oven-sh/bun](https://github.com/oven-sh/bun)). It cannot issue `SET TIME ZONE 'UTC'`.

---

## 2. PgBouncer Transaction Pooling, Data Types, SSL, & Pool Configuration

### Z8 Topology (`deploy/compose/docker-compose.yml`, `apps/webapp/src/db/index.ts`, `postgres-ssl.ts`)

- Z8's Compose stack (`deploy/compose/docker-compose.yml:61-78`) runs `edoburu/pgbouncer:latest` with:
  - `POOL_MODE: transaction`
  - `MAX_CLIENT_CONN: 1000`, `DEFAULT_POOL_SIZE: 50`, `MIN_POOL_SIZE: 10`, `RESERVE_POOL_SIZE: 10`
  - `IGNORE_STARTUP_PARAMETERS: extra_float_digits`
  - `AUTH_TYPE: scram-sha-256`
- `webapp` and `worker` connect to `POSTGRES_HOST: pgbouncer` (`deploy/compose/docker-compose.yml:221, 241, 347`).

### Primary-Source Findings

1. **`new SQL({ prepare: false })` with `drizzle-orm/bun-sql`:**
   - By default (`prepare: true`), `Bun.SQL` uses PostgreSQL named prepared statements and caches up to 1,024 LRU statements per physical connection ([Bun SQL docs](https://bun.com/docs/runtime/sql)). Under PgBouncer `POOL_MODE: transaction`, named prepared statements fail with `prepared statement ... does not exist` or `already exists` (`oven-sh/bun#17044`, `#17173`) unless PgBouncer protocol-level prepared statement caching (`max_prepared_statements > 0`) is explicitly configured and verified, or `prepare: false` is set in code (`prepare=false` in the URL query string is forwarded to PostgreSQL and rejected).
   - `drizzle-orm/bun-sql`'s `BunSQLSession` / `BunSQLPreparedQuery` executes parameterized queries via `client.unsafe(query.sql, params)` (falling back from buggy tagged-template fragment paths in `drizzle-team/drizzle-orm`).
   - **Active/recent Bun bugs affecting Z8 column types under `prepare: false` & `Bun.SQL`:**
     - **Dates & JSONB (`oven-sh/bun#39450`, `#30221`):** Setting `prepare: false` changes parameter encoding—`Date` values fall back to `.toString()` and plain JS objects (`jsonb`) serialize as `"[object Object]"` instead of JSON strings. (Note: Drizzle's `PgJsonb.mapToDriverValue` calls `JSON.stringify()`, which may mask the object bug for Drizzle schema-mapped `jsonb` columns, *but* raw `db.execute(sql`...`)` parameters and `Date` parameters remain directly exposed unless fixed in Bun `1.5.0`!)
     - **Arrays (`oven-sh/bun#29551`, `#18775`, and Bun v1.5.0 regressions):** JS array serialization in `Bun.SQL` has had recurring edge cases with PostgreSQL array columns and `ANY($1)`, and a post-v1.5.0 issue reports `integer[]` decoding returning `Int32Array` on repeated queries instead of standard JS `number[]`.
     - **Enums (`pgEnum`):** Z8 defines dozens of `pgEnum` types (`apps/webapp/src/db/schema/enums.ts`). Because `Bun.SQL` sends text/OID-typed bindings differently between `prepare: true` and `prepare: false`, enum inserts, array-of-enum predicates, and custom-type casts require live verification under `prepare: false`.

2. **Pool configuration parity (`apps/webapp/src/db/index.ts:34-48`, `postgres-pool-config.ts`):**

| Z8 / `pg.Pool` Option | Z8 Default | `Bun.SQL` Equivalent | Critical Difference |
| --- | --- | --- | --- |
| `max` (`POSTGRES_POOL_MAX`) | `10` | `max` | Direct match. |
| `min` (`POSTGRES_POOL_MIN`) | `2` | **None** | **Not supported** by `Bun.SQL` (silently ignored, verified via local introspection). |
| `idleTimeoutMillis` | `30000` (ms) | `idleTimeout` (**seconds**, default `0`) | **Unit mismatch (1000×)!** Must pass `30`, not `30000`. |
| `connectionTimeoutMillis` (`POSTGRES_POOL_ACQUISITION_TIMEOUT_MS`) | `10000` (ms) | `connectionTimeout` (**seconds**, default `30`) | **Unit mismatch (1000×) + semantic difference!** Must convert ms→s; additionally, `pg`'s `connectionTimeoutMillis` bounds waiting for a free slot when `max` is saturated, whereas `Bun.SQL`'s `connectionTimeout` is documented for establishing new connections—pool-saturation wait behavior must be tested in `#2310`. |
| *(none)* | — | `maxLifetime` (seconds, default `0`) + TCP keepalive (~60s) | Bun enables automatic ~60s TCP keepalive and optional `maxLifetime` recycling ([Bun SQL docs](https://bun.com/docs/runtime/sql)). |

3. **SSL/TLS parity (`apps/webapp/src/db/postgres-ssl.ts`):**
   - `Bun.SQL` accepts `tls?: boolean | "disable" | "allow" | "prefer" | "require" | "verify-ca" | "verify-full" | BunFile | TLSOptions` ([Bun SQL docs](https://bun.com/docs/runtime/sql)).
   - `TLSOptions` supports `ca`, `cert`, `key`, `rejectUnauthorized`, and `checkServerIdentity?: (hostname: string, cert: PeerCertificate) => undefined | Error`. Bun's documentation states `checkServerIdentity` runs once per connection after certificate chain verification and before credentials are sent, and that supplying `ca`, `checkServerIdentity`, or `rejectUnauthorized: true` elevates the mode to `verify-full` (`sslMode: 4`).
   - **Exact mapping check against `getPostgresSslConfig()` (`apps/webapp/src/db/postgres-ssl.ts:34-59`) via local Bun introspection:**
     - `disable` → `tls: false` (`sslMode: 0`) — exact match.
     - `prefer` / `require` without CA → Z8 currently passes `{ rejectUnauthorized: false }` → Bun maps this to `sslMode: 2` (`require`, encrypted without CA verification). Note: if genuine fallback-to-plaintext `prefer` is desired when no CA is set, `tls: "prefer"` (`sslMode: 1`) differs from `{ rejectUnauthorized: false }` (`sslMode: 2`); current `pg` code also requires TLS when `{ rejectUnauthorized: false }` is passed.
     - `prefer` / `require` with CA → `{ ca, rejectUnauthorized: true }` → Bun maps to `sslMode: 4` (`verify-full`).
     - `verify-ca` → Z8 passes `{ ...(ca ? { ca } : {}), checkServerIdentity: () => undefined, rejectUnauthorized: true }` → Bun maps to `sslMode: 4` with `checkServerIdentity` attached. (Alternatively, when no custom CA is needed, `tls: "verify-ca"` maps directly to `sslMode: 3`.)
     - `verify-full` → `{ ...(ca ? { ca } : {}), rejectUnauthorized: true }` → Bun maps to `sslMode: 4` (`verify-full`).
   - Empirical check needed in `#2310`: verify `checkServerIdentity: () => undefined` with a custom `ca` and mismatched CN/SAN actually succeeds against a real TLS PostgreSQL endpoint in Bun `1.5.0` (historical Bun TLS issues like `oven-sh/bun#22870` dropped `checkServerIdentity` in some codepaths).

---

## 3. Session Advisory Locks & Forced Connection Teardown

### Z8 Call Sites

1. **Billing seat delivery (`apps/webapp/src/lib/effect/services/billing/seat-delivery.ts:68-93, 120-126`):**
   - Checks out a dedicated connection via `const client = await pool.connect()`.
   - Acquires a session-level advisory lock: `SELECT pg_advisory_lock(hashtextextended($1, 0))` (`billing-seat-sync:<orgId>`).
   - Executes Drizzle queries on that same pinned connection via `countBillableSeatsByType(drizzle({ client }), ...)` alongside raw `client.query(...)` statements, **holding the session lock across external async Stripe HTTP calls (`getQuantity`, `setQuantity`) with no open SQL transaction**.
   - In `finally`, runs `pg_advisory_unlock(...)`. If unlocking fails (e.g., network blip or aborted state), sets `destroy = true` and calls `client.release(destroy)` so `pg-pool` **destroys the physical socket instead of returning a still-locked connection to the pool**.
2. **Migration runner (`apps/webapp/scripts/migrate-with-lock.js:97-139`):**
   - Opens two dedicated `new Client(clientConfig)` connections: `lockClient` holds `SELECT pg_advisory_lock($1)` while `workClient` (or a spawned migrate command) runs `runBoundaryAwareMigrations`, then unlocks and calls `await lockClient.end()`.
3. **Schema installers (`apps/webapp/src/db/install-*.ts`):**
   - Four installer helpers (`install-on-call-frame-function.ts`, `install-employee-departure-access.ts`, `install-statutory-foundation.ts`, `install-vacation-leave-guards.ts`) use `pool.connect()` for `BEGIN` / `SET LOCAL search_path` / `SET LOCAL lock_timeout` / DDL / `COMMIT` / `ROLLBACK` / `client.release()`.

### Primary-Source Findings: `Bun.SQL` `sql.reserve()` & `ReservedSQL`

- **`sql.reserve()`** checks out an exclusive physical connection from the pool and returns a `ReservedSQL` handle ([Bun SQL docs](https://bun.com/docs/runtime/sql)).
- **`reserved.release()`** (and `[Symbol.dispose]()` / `[Symbol.asyncDispose]()` for `using` blocks) returns the connection to the pool. Subsequent unstarted queries on that handle reject with `ERR_POSTGRES_CONNECTION_CLOSED`.
- **No `release(destroy)` parameter:** Unlike `pg`'s `PoolClient.release(err?: Error | boolean)`, `ReservedSQL.release()` takes **no arguments**—it always returns the connection to the pool.
- **Forced eviction via `reserved.close()`:** Bun documentation and `oven-sh/bun` discussions distinguish `reserved.release()` (return to pool) from `reserved.close()` (close the reserved physical connection rather than returning it to the pool). However, because `ReservedSQL` shares surface area with `SQL`, **prototype `#2310` MUST empirically verify**:
  1. `await reserved.close()` closes **only** the reserved backend connection (immediately releasing `pg_advisory_lock` on PostgreSQL).
  2. `await reserved.close()` does **not** close the parent `SQL` pool.
  3. `await reserved.close()` properly releases the pool concurrency slot so repeated failed-unlock evictions do **not** exhaust `max` and deadlock the pool.
  - **Safe fallback pattern** (works today regardless of `reserved.close()` semantics): for `migrate-with-lock.js` (and if `reserved.close()` proves unsafe in `seat-delivery.ts`), instantiate a dedicated single-connection client `new SQL({ ...config, max: 1 })` and tear it down via `await lockSql.close()`.
- **Drizzle over `ReservedSQL`:** `seat-delivery.ts:121` passes a single checked-out `PoolClient` to `drizzle({ client })`. `drizzle-orm/bun-sql`'s `drizzle({ client })` is typed for `SQL` (and internally calls `client.unsafe()` and `client.begin()`). Prototype `#2310` must verify whether passing a `ReservedSQL` instance to `drizzle({ client: reserved })` type-checks and executes `countBillableSeatsByType` on the exact reserved connection without checking out a second pooled connection.

### Newly Surfaced Architectural Fog (Independent of Bun)

> **Warning:** `deploy/compose/docker-compose.yml:71, 221, 241` configures PgBouncer with `POOL_MODE: transaction` and points `webapp` and `worker` at `POSTGRES_HOST: pgbouncer`. Per [PgBouncer documentation](https://www.pgbouncer.org/features.html), **session-level `pg_advisory_lock` held outside an explicit transaction is incompatible with PgBouncer transaction pooling**: after the lock statement finishes, PgBouncer returns the server connection to its pool, so subsequent queries and `pg_advisory_unlock` may execute on a *different* backend session (failing to unlock and leaving an orphaned lock on another server connection!). This affects `seat-delivery.ts` on **both** `pg` and `Bun.SQL` whenever `pool` connects through PgBouncer in transaction mode. Verify in production topology whether billing seat delivery uses a direct/session-pooled connection or whether PgBouncer is currently masking/risking orphaned locks.

---

## 4. Better Auth & Drizzle Ecosystem Compatibility

### `@better-auth/drizzle-adapter@1.7.27`

- **Runtime compatibility:** Better Auth's `drizzleAdapter(db, { provider: "pg", schema: authDatabaseSchema, transaction: true })` (`apps/webapp/src/lib/auth.ts:413-417`) uses Drizzle's standard query builder and `db.transaction()` API, and officially supports `drizzle-orm/bun-sql` with `provider: "pg"` ([Better Auth / Drizzle Bun SQL setup](https://github.com/better-auth/better-auth)).
- **CLI schema generation (`auth:generate`):** Z8's `apps/webapp/src/lib/auth.cli.ts:36` intentionally passes a dummy `noDatabase = {} as Parameters<typeof drizzleAdapter>[0]` and never imports `@/db`. Switching `@/db` to `bun-sql` will not break `pnpm run auth:generate` (though running the CLI under Bun requires `bunx --bun` per Better Auth Bun issues).
- **Critical Z8 seam — `captureAuthTransactions(db)` (`apps/webapp/src/lib/auth/auth-transaction.ts:57-87`):**
  - Z8 wraps `db` in a `Proxy` handed to `drizzleAdapter` so that whenever Better Auth opens a transaction, the Drizzle transaction handle is stored in `AsyncLocalStorage`, nested `.transaction()` calls join without a savepoint, and property lookups on the proxied `db` reroute to the active transaction (`active && property in active ? active : target`).
  - Under `drizzle-orm/bun-sql`, `BunSQLSession.transaction()` delegates to `this.client.begin(async (tx) => ...)` and constructs a `BunSQLTransaction` extending `PgTransaction`. Prototype `#2310` must run the full auth/SCIM/member-coordination integration suites to confirm `BunSQLTransaction` exposes every property `drizzleAdapter` reads through the `Proxy` and that rollback semantics on nested failures match `NodePgTransaction`.

### `drizzle-kit@0.31.11` & `patches/drizzle-kit@0.31.11.patch`

- `drizzle-kit` does **not** import the application's `@/db` module; it reads `apps/webapp/drizzle.config.ts` (`dialect: "postgresql"`, `dbCredentials: { host, port, database, user, password, ssl }`) and connects to PostgreSQL using its own internal driver loader, which loads `pg` (`node-postgres`) for `push` / `pull` / `studio` ([Drizzle Kit PostgreSQL docs](https://orm.drizzle.team/docs/drizzle-config-file)).
- Inspecting `patches/drizzle-kit@0.31.11.patch` confirms it patches only PostgreSQL DDL ordering (creating referenced unique indexes before foreign keys) and `information_schema` / `pg_catalog` introspection queries across `api.js`, `api.mjs`, and `bin.cjs`. It has **zero dependency on `drizzle-orm/node-postgres` vs `drizzle-orm/bun-sql`**.
- **Consequence:** Migrating the app runtime to `Bun.SQL` does **not** let Z8 remove `pg` from `devDependencies` (or the migration image if `drizzle-kit` / `migrate-with-lock.js` still uses `pg`). Also note that `apps/webapp/drizzle.config.ts:2-3` imports `getPostgresSslConfig` and `withUtcPostgresSession` from `src/db/postgres-ssl.ts` and `src/db/postgres-utc.ts`—those helpers must keep returning `pg`-compatible `ConnectionOptions` and `PGOPTIONS` strings for `drizzle-kit` even if the app runtime migrates.

### Raw SQL Result Shapes (`db.execute` & `pool.query`)

- **`pg` / `drizzle-orm/node-postgres`:** `db.execute<T>(sql`...`)` returns `pg.QueryResult<T>` (`{ rows: T[], rowCount: number | null, command: string, fields: FieldDef[] }`).
- **`Bun.SQL` / `drizzle-orm/bun-sql`:** `Bun.SQL` returns an **`Array` of row objects** with attached metadata properties: `.count` (rows returned or written), `.command`, `.affectedRows`, `.lastInsertRowid` ([Bun SQL docs](https://bun.com/docs/runtime/sql)). It does **not** have `.rows` or `.rowCount`.
- **Z8 blast radius (audited in `apps/webapp/src`):**
  - **313 `db.execute(...)` call sites across 133 production files**, including **29 production call sites that explicitly destructure or read `.rows` / `.rowCount`** (e.g., `apps/webapp/src/lib/statutory/maternity/retention.ts:72,91`, `apps/webapp/src/lib/contracts/assign-employee-work-policy.ts:149`, `apps/webapp/src/lib/contracts/commit-contract-change.ts:143,323`, `apps/webapp/src/lib/employee-lifecycle/commands.ts:453,1653,1664,1705`, `apps/webapp/src/lib/employee-lifecycle/locks.ts:71,112`, `apps/webapp/src/lib/organization/equipment/retention.ts:261,368`, `apps/webapp/src/lib/jobs/scim-maintenance.ts:61`).
  - Multiple direct `pool.query()` callers in production/operational code (`seat-delivery.ts`, `install-*.ts`, `scripts/performance-fixture.ts`, `scripts/verify-approval-migration-recovery.ts`) and across `*.integration.test.ts`.
  - Every `.rows` / `.rowCount` consumer would fail at typecheck and runtime unless either refactored to a shared row-extraction helper (note `apps/webapp/src/app/[locale]/(app)/absences/mutations.ts:37` already uses `Array.isArray(value.rows) ? value.rows : ...`) or adapted in a compatibility shim.

### PostgreSQL Error Code Shapes (`error.code` vs `error.errno` vs `error.cause`)

- **`pg` + Drizzle (`drizzle-orm/node-postgres`):** Drizzle wraps driver rejections in `DrizzleQueryError` with `.cause` set to `pg.DatabaseError`. `pg.DatabaseError` exposes PostgreSQL's 5-char SQLSTATE on **`.code`** (e.g., `"23505"`) and constraint name on **`.constraint`**.
- **`Bun.SQL` + Drizzle (`drizzle-orm/bun-sql`):** Drizzle still wraps driver rejections in `DrizzleQueryError` with `.cause` set to `SQL.PostgresError` ([drizzle-team/drizzle-orm](https://github.com/drizzle-team/drizzle-orm)). However, on server-originated errors, **`Bun.SQL.PostgresError` sets:**
  - **`error.code`** = `"ERR_POSTGRES_SERVER_ERROR"` (Bun's wrapper error code, **NOT** the SQLSTATE!)
  - **`error.errno`** = PostgreSQL's 5-char SQLSTATE (`"23505"`, `"23503"`, `"23514"`, `"23P01"`, `"40001"`, `"42P01"`, `"55P03"`, `"57014"`, `"28P01"`, etc.) ([Bun SQL docs](https://bun.com/docs/runtime/sql))
  - **`error.constraint`** = constraint name (preserved!)
  - **`error.detail`**, **`error.column`**, **`error.table`**, **`error.schema`** (preserved!)
  - *(Note: local Bun `1.4.5` introspection showed manually invoking `new SQL.PostgresError(msg, { code: "23505" })` sets `.code`, whereas real PostgreSQL server errors decoded by Bun's Zig wire decoder set `.code = "ERR_POSTGRES_SERVER_ERROR"` and `.errno = "<SQLSTATE>"`—verify exact fields on live PG errors in `#2310`.)*
- **Z8 blast radius (audited):** Z8 inspects PostgreSQL SQLSTATE via `.code` / `.cause.code` across at least 15 production modules:
  - `apps/webapp/src/db/index.ts:83-85` (`EXPECTED_ERROR_CODES`: `"42P01"`)
  - `apps/webapp/src/lib/projects/constraint-violation.ts:15` (`"23505"`, `"23503"` + `.constraint`)
  - `apps/webapp/src/lib/absences/severe-disability/severe-disability.ts:404-409` (`sqlStateOf`: `"23P01"`)
  - `apps/webapp/src/lib/organization/personnel-number-uniqueness.ts:103,110` (`"23505"`, `"40001"`)
  - `apps/webapp/src/lib/personal-data-export/store.ts:55` (`"23505"` + `.constraint`)
  - `apps/webapp/src/lib/setup/config-cache.ts:43` (`"42P01"`)
  - `apps/webapp/src/lib/approvals/policies/manager-eligibility-db.ts:73` (`"42P01"`, `"42703"`)
  - `apps/webapp/src/lib/approvals/delivery/store.ts:1949` (`"23503"`)
  - `apps/webapp/src/lib/engagement/engagement-kind.ts:27` (`"23514"`)
  - `apps/webapp/src/app/[locale]/(app)/settings/employees/employee-lifecycle.actions.ts:86` (`"23514"`)
  - `apps/webapp/src/app/[locale]/(app)/settings/surcharges/actions.ts:772-773` (`"23505"`)
  - `apps/webapp/src/lib/approvals/server/time-correction-approvals.ts:3611` (`"23505"`)
  - `apps/webapp/src/lib/organization/equipment/{item-correction,setup}.ts` (`"23505"`)
  - `apps/webapp/src/lib/organization/vehicles/vehicles.ts:535,542` (`"23505"`, `"23503"`)
  - `apps/webapp/scripts/boundary-migration-engine.js:101-109` (`"55P03"`, `"57014"` lock/timeout retries)
- **Mitigation:** Introduce a single shared `extractPostgresSqlState(error)` utility that checks `/^[0-9A-Z]{5}$/` on both `candidate.errno` and `candidate.code` across the `.cause` chain (or normalize errors in the `Bun.SQL` client wrapper before rethrowing—note that mutating/normalizing `err.code` vs updating helpers must be evaluated carefully so `err instanceof SQL.PostgresError` and `DrizzleQueryError.cause` stay clean).

---

## 5. OpenTelemetry, Next.js `io()`, & Performance Fixture Observability

### Current Z8 Observability Architecture

Z8 has **four** distinct DB observation/control layers that currently rely on `pg`:

1. **Production `db.query` spans & Next.js `io()` deferral (`apps/webapp/src/db/index.ts:57-97`):**
   - `createInstrumentedPool(basePool)` wraps `pg.Pool` in a `Proxy` intercepting `prop === "query"`.
   - Before every query, it calls `await io()` (`next/cache`) to defer random-ID generation and DB I/O during Next.js Cache Components prerendering, then opens a `db.query` OTel span (`tracer = trace.getTracer("database")`) with `db.system: "postgresql"`, `db.operation: "query"`, `db.name`, records exceptions, and suppresses noisy logs for `42P01`.
2. **Effect-layer `db.query.<name>` spans (`apps/webapp/src/lib/effect/services/database.service.ts:28-54`):**
   - Wraps logical service operations in `db.query.<name>` spans and maps errors to `DatabaseError`. This layer is **driver-agnostic** and survives unchanged.
3. **OTel auto-instrumentation (`apps/webapp/src/instrumentation.node.ts:138-159`):**
   - `getNodeAutoInstrumentations()` activates `@opentelemetry/instrumentation-pg`, which produces low-level `pg.query*` and `pg-pool.connect` spans and (when `Z8_PERFORMANCE_OBSERVER=1`) invokes `observeFixturePgResponse` (`apps/webapp/src/lib/performance-fixture-observer.ts:49-60`) to attach `db.response.returned_rows` and `db.response.affected_rows` (strictly numeric, never SQL text/params/rows).
4. **Independent wire-level coverage & proof (`apps/webapp/src/instrumentation.node.ts:163-179`, `apps/webapp/src/lib/performance-fixture-native-coverage.ts:213-223, 463-485`):**
   - `FixtureNativeCoverage` counts spans with `instrumentationScope.name === "@opentelemetry/instrumentation-pg"` (`pg.query*` → `queries`; `pg-pool.connect` → `acquisitions`).
   - `installFixtureDriverCounter(pg.Connection, ...)` monkey-patches `pg.Connection.prototype.query` and `pg.Connection.prototype.execute` to count wire-level queries per active trace ID and prove `driverComplete: state.driverQueries === state.ended.queries` on `/visits/close` (`protocol: "z8-fixture-native-observer-v2"`).

### Primary-Source Findings: What Works & What Breaks on `Bun.SQL`

1. **No official OTel instrumentation for `Bun.SQL`:**
   - `@opentelemetry/instrumentation-pg` hooks `pg` / `pg-pool` module loads; it will emit **zero** spans for `Bun.SQL`.
   - `open-telemetry/opentelemetry-js-contrib` has **no official `Bun.SQL` instrumentation** (open feature request [`open-telemetry/opentelemetry-js-contrib#3473`](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3473)).
   - While Bun implements `node:diagnostics_channel` for HTTP/Node libraries, `Bun.SQL` does not currently publish standard PostgreSQL `diagnostics_channel` channels usable by OTel auto-instrumentation.
   - A community package (`@8monkey/opentelemetry-instrumentation-bun-sql`) exists, but it relies on patching `require("bun").SQL` before instantiation and does not implement Z8's `io()` deferral, privacy redaction rules, or `z8-fixture-native-observer-v2` proof contract.

2. **Wrapper / Proxy surface on `Bun.SQL` for `io()` + OTel spans:**
   - Local Bun introspection confirms a `new SQL(...)` instance is a callable function with own properties: `unsafe`, `begin`, `transaction`, `reserve`, `file`, `listen`, `notify`, `connect`, `flush`, `end`, `close`, `array`, `json`, `options`, `distributed`, `beginDistributed`, `commitDistributed`, `rollbackDistributed`.
   - `drizzle-orm/bun-sql` executes queries via **`client.unsafe(sql, params)`** and transactions via **`client.begin(async (tx) => ...)`** (passing a child `TransactionSQL` handle into the callback).
   - Therefore, replacing `createInstrumentedPool` requires an **`createInstrumentedSqlClient(baseSql)` Proxy** that intercepts:
     - `apply` trap (tagged template calls `` sql`...` ``)
     - `unsafe(query, params)` (the primary Drizzle execution path!)
     - `begin(...)` / `transaction(...)` — must call `await io()` before opening the transaction AND recursively wrap the `tx` handle passed to the callback so queries inside transactions are also traced!
     - `reserve()` — must call `await io()` AND wrap the returned `ReservedSQL` handle (and record a connection-acquisition span equivalent to `pg-pool.connect`).
     - `file(...)` (if ever used).
   - **Important subtle difference with `Bun.SQL` lazy queries:** `Bun.SQL` queries (`sql.unsafe(...)`, `` sql`...` ``) return a lazy `SQLQuery` Promise-like object that starts execution upon `.then()`/`await` (or `.execute()`). Wrapping `unsafe` in an `async` function loses `SQLQuery`-specific chained methods (`.values()`, `.raw()`, `.simple()`, `.cancel()`)! Drizzle's `BunSQLPreparedQuery` calls `.values()` for tuple mode (`raw` rows) in `all()`/`values()`! **Therefore, an `async` wrapper around `unsafe` will break Drizzle's `.values()` calls unless the wrapper wraps the returned `SQLQuery` (proxying `.then`/`.values`/`.raw`/`.simple` while awaiting `io()` and managing the OTel span inside `.then`)!** This is a critical implementation constraint to verify in `#2310`.

3. **Preserving `Z8_PERFORMANCE_OBSERVER` (`z8-fixture-native-observer-v2`):**
   - **Span parity:** The `Bun.SQL` wrapper can emit spans with a dedicated scope (e.g., `z8-bun-sql` or matching `FixtureNativeCoverage` recognition) and attach the exact same numeric-only response attributes (`db.response.returned_rows = result.length`, `db.response.affected_rows = result.affectedRows` when `Number.isSafeInteger`).
   - **Loss of independent wire-level proof:** Because `Bun.SQL` executes the PostgreSQL wire protocol in native Zig/C++, there is **no JS `Connection.prototype.{query,execute}` boundary** below the wrapper to independently monkey-patch via `installFixtureDriverCounter`. Counting `coverage.driverQuery(...)` inside the same `Bun.SQL` Proxy that creates the OTel span does not provide an *independent* wire-level cross-check against missed instrumentation (e.g., an unproxied `tx` or `ReservedSQL` handle bypassing the span wrapper). Note that `docs/refs/bun-adoption.md:72-76` already flags that Z8's performance evidence tooling requires requalification on Bun (due to V8 GC / zlib checks).

4. **Test-harness guards (`apps/webapp/src/db/unit-project-guard.ts`, `apps/webapp/src/test/integration-database.ts`):**
   - `unit-project-guard.ts` currently injects `UnitProjectRefusedClient extends pg.Client` into `PoolConfig.Client` so any accidental DB query or transaction in `Z8_TEST_PROJECT=unit` fails the test even if production code catches the error. `Bun.SQL` has no `Client` class override; migrating requires returning a refusing Proxy in `createSqlClient()` when `isUnitTestProject()` is true that records every `apply`/`unsafe`/`begin`/`reserve`/`connect` attempt into the same `Symbol.for("z8.unitProjectDatabaseRefusals")` store.
   - `integration-database.ts` (`openIntegrationPool`, `integrationDbModule`, `closeIntegrationPools`) currently instantiates `pg.Pool`, attaches `pool.on("error", () => {})` for backend-termination crash tests, and calls `drizzle-orm/node-postgres`. Migrating requires equivalent `Bun.SQL` pool management, error-event suppression (`onclose` / unhandled rejection behavior when `pg_terminate_backend` kills an idle pooled connection), and `sql.close()` teardown.

---

## Empirical Verification Matrix for Prototype Ticket `#2310`

Everything below **cannot** be certified from docs/source reading alone and **must** be executed against a live PostgreSQL + PgBouncer (`POOL_MODE: transaction`) instance on **Bun `1.5.0`** + **`drizzle-orm@0.45.4`**:

| # | Verification Experiment | Target Invariant | Pass Criterion |
| --- | --- | --- | --- |
| V1 | Run `TZ=America/New_York` and `TZ=Europe/Berlin` with `connection: { timezone: "UTC" }` (and with `PGOPTIONS="-c statement_timeout=15000 -c timezone=UTC"`) against direct PG and PgBouncer (`IGNORE_STARTUP_PARAMETERS: extra_float_digits`). | UTC session & PgBouncer startup handshake | `SHOW timezone` returns `UTC` on every pooled connection; PgBouncer accepts connection without `unsupported startup parameter`; `statement_timeout` behavior documented. |
| V2 | Round-trip `timestamp` (OID `1114`), `timestamptz` (OID `1184`), `date(..., { mode: "string" })`, `infinity`, `-infinity`, `0001-02-03 04:05:06 BC`, and microsecond timestamps under **both** `prepare: true` and `prepare: false` via Drizzle and raw `db.execute`. | Timekeeping UTC & Drizzle `0.45.x` mappers | Exact UTC millisecond equality, `Infinity`/`-Infinity` preserved, `date` string mode returns `"YYYY-MM-DD"`, **no `.toString()` local-time corruption (`#39450`)** under `prepare: false`. |
| V3 | Round-trip `jsonb` (nested objects, arrays, nulls), `text[]`, `uuid[]`, `integer[]` (repeated queries to test `Int32Array` regression), `pgEnum`, and `ANY(${ids})` via Drizzle query builder AND raw `db.execute` under `new SQL({ prepare: false })` through PgBouncer `POOL_MODE: transaction`. | PgBouncer transaction pooling data integrity | Zero `"[object Object]"` errors (`#30221`), `Array.isArray(...) === true` (not `Int32Array`), zero `prepared statement does not exist` errors under concurrent load. |
| V4 | Test all 5 `POSTGRES_SSL_MODE` values (`disable`, `prefer`, `require`, `verify-ca`, `verify-full`) with inline PEM (`POSTGRES_SSL_CA_CERT`) and file CA (`POSTGRES_SSL_ROOT_CERT_PATH`), including a mismatched-hostname cert for `verify-ca` vs `verify-full`. | `postgres-ssl.ts` TLS parity | `verify-ca` succeeds on valid CA + mismatched hostname; `verify-full` rejects mismatched hostname; `require` encrypts without CA; `disable` uses plaintext. |
| V5 | Saturate `max: 2` pool with 5 concurrent slow queries and `connectionTimeout: 1` (1s). | Pool acquisition timeout (`postgres-pool-config.ts`) | Verify whether waiting callers reject after 1s (matching `pg`'s `connectionTimeoutMillis`) or wait indefinitely until a slot frees. |
| V6 | Reserve a connection via `const r = await sql.reserve()`, take `pg_advisory_lock(k)`, simulate unlock failure, call `await r.close()`, then immediately test lock acquisition from a second connection and run `max + 5` subsequent queries on parent `sql`. | `seat-delivery.ts` forced eviction | Second connection acquires `pg_advisory_lock(k)` immediately; parent `sql` pool stays open; pool slot count does not leak. |
| V7 | Pass `ReservedSQL` directly into `drizzle({ client: reserved })` and run `countBillableSeatsByType` + `SELECT pg_backend_pid()`. | `seat-delivery.ts` pinned Drizzle queries | `pg_backend_pid()` matches the reserved connection holding the advisory lock; no second pooled connection is checked out. |
| V8 | Trigger real PG constraint/runtime errors (`23505`, `23503`, `23514`, `23P01`, `40001`, `42P01`, `55P03`) through Drizzle and inspect `error` and `error.cause`. | Error normalization contract | Confirm exact property names (`code`, `errno`, `constraint`, `detail`) on `DrizzleQueryError.cause` (`SQL.PostgresError`). |
| V9 | Run `db.execute(sql`SELECT 1 AS x`)` and `db.execute(sql`UPDATE ...`)` via `drizzle-orm/bun-sql` and inspect runtime return value + TypeScript type. | Raw query result shape | Confirm exact array/metadata properties (`.length`, `.count`, `.affectedRows`, absence of `.rows`/`.rowCount`). |
| V10 | Run Drizzle `select()` / `insert()` / `transaction()` / `db.query.*` through a `Proxy` wrapping `Bun.SQL` (`apply`, `unsafe`, `begin`, `reserve`) that preserves lazy `SQLQuery` methods (`.values()`, `.raw()`, `.simple()`) and calls `await io()` + `tracer.startActiveSpan("db.query", ...)`. | Next.js `io()` + OTel + Drizzle `.values()` | Tuple-mode Drizzle queries (`.values()`), nested transactions, `captureAuthTransactions(db)` (`auth-transaction.ts`), and `FixturePerformanceSpanProcessor` all pass. |
| V11 | Terminate an idle pooled backend via `pg_terminate_backend(pid)` during an integration test. | `integration-database.ts` crash resilience | Process does not crash with unhandled rejection; subsequent queries transparently reconnect on a healthy connection. |

---

## Primary Sources Cited

- **Bun SQL Documentation (`Bun.SQL`, options, TLS, `reserve()`, result metadata, `PostgresError`):** https://bun.com/docs/runtime/sql
- **Bun GitHub Issues & Source (`oven-sh/bun`):**
  - `oven-sh/bun#39450` — *SQL : prepare: false changes parameter encoding — Date and plain objects stop binding*
  - `oven-sh/bun#30221` — *Bun.SQL with prepare:false serializes object JSONB parameters as "[object Object]"*
  - `oven-sh/bun#17044`, `#17173` — PgBouncer transaction pooling & `prepare: false`
  - `oven-sh/bun#29551`, `#18775` — `bun:sql` JS array serialization for PostgreSQL array columns
  - `oven-sh/bun#22870` — TLS `rejectUnauthorized` / `checkServerIdentity` propagation edge cases
  - Local Bun `1.4.5` offline constructor/API introspection (`SQL`, `SQL.prototype`, `SQL.PostgresError`, `new SQL(...).options`)
- **Drizzle ORM Documentation & Source (`drizzle-team/drizzle-orm`):**
  - Drizzle Bun SQL guide: https://orm.drizzle.team/docs/get-started/bun-sql-new
  - Drizzle Kit config reference: https://orm.drizzle.team/docs/drizzle-config-file
  - `drizzle-team/drizzle-orm#4493`, `#5062` — `bun-sql` PostgreSQL `Date`/`timestamp` `{ mode: "string" }` mapper fix in `v0.45.0`
  - `drizzle-orm/src/bun-sql/session.ts` (`BunSQLSession`, `BunSQLPreparedQuery`, `BunSQLQueryResultHKT`, `client.unsafe()`, `client.begin()`)
- **Better Auth (`better-auth/better-auth`):**
  - `@better-auth/drizzle-adapter` (`provider: "pg"`, `transaction: true`): https://github.com/better-auth/better-auth
- **PgBouncer Documentation:**
  - Configuration (`ignore_startup_parameters`, `pool_mode`, tracked `TimeZone`): https://www.pgbouncer.org/config.html
  - Features matrix (transaction pooling & session-level advisory locks): https://www.pgbouncer.org/features.html
- **OpenTelemetry JS Contrib:**
  - `open-telemetry/opentelemetry-js-contrib#3473` — Feature request for `Bun.SQL` instrumentation (no official package yet)
- **Z8 Repository Files Inspected:**
  - `docs/refs/bun-adoption.md`
  - `docs/refs/timekeeping.md`
  - `apps/webapp/package.json`
  - `apps/webapp/drizzle.config.ts`
  - `patches/drizzle-kit@0.31.11.patch`
  - `apps/webapp/src/db/index.ts`
  - `apps/webapp/src/db/postgres-utc.ts` & `apps/webapp/src/db/postgres-utc.test.ts`
  - `apps/webapp/src/db/postgres-ssl.ts`
  - `apps/webapp/src/db/postgres-pool-config.ts`
  - `apps/webapp/src/db/unit-project-guard.ts`
  - `apps/webapp/src/db/schema/time-tracking.ts`
  - `apps/webapp/src/db/install-on-call-frame-function.ts`
  - `apps/webapp/src/lib/effect/services/billing/seat-delivery.ts`
  - `apps/webapp/src/lib/effect/services/database.service.ts`
  - `apps/webapp/src/lib/auth.ts`, `apps/webapp/src/lib/auth.cli.ts`, & `apps/webapp/src/lib/auth/auth-transaction.ts`
  - `apps/webapp/src/lib/projects/constraint-violation.ts`
  - `apps/webapp/src/lib/absences/severe-disability/severe-disability.ts`
  - `apps/webapp/src/lib/statutory/maternity/retention.ts`
  - `apps/webapp/src/lib/contracts/assign-employee-work-policy.ts`
  - `apps/webapp/src/instrumentation.node.ts`
  - `apps/webapp/src/lib/performance-fixture-native-coverage.ts`
  - `apps/webapp/src/lib/performance-fixture-observer.ts`
  - `apps/webapp/scripts/migrate-with-lock.js` & `apps/webapp/scripts/boundary-migration-engine.js`
  - `apps/webapp/src/test/integration-database.ts`, `integration-setup.ts`, `integration-harness.ts`, & `unit-setup.ts`
  - `deploy/compose/docker-compose.yml`
