# Database Schema Reference

## Open This When

- You are adding/changing DB tables or relations.
- You are creating migrations.
- You are changing Better Auth fields that affect DB schema.
- You are reading raw SQL results (`db.execute()`) or checking PostgreSQL errors.

## Read First

- `apps/webapp/src/db/schema/`: primary app schema modules.
- `apps/webapp/src/db/schema.ts`: compatibility re-export.
- `apps/webapp/src/db/auth-schema.ts`: generated Better Auth tables.
- `apps/webapp/src/db/index.ts`: combined schema typing and Drizzle client.
- `apps/webapp/drizzle/`: SQL migration files and journal metadata.

## Migration Safety Rules

1. Add new migrations under `apps/webapp/drizzle/`.
2. Ensure journal `when` ordering always increases.
3. If prod might skip an older migration, add a new idempotent recovery migration instead of only rewriting old metadata.
4. Regenerate Better Auth schema before relying on new auth columns in app code.

## Raw SQL Results and Errors

Z8 is moving from `pg` to Bun.SQL (`drizzle-orm/bun-sql`, spec #2320). The two drivers shape results
and errors differently, so code must not depend on either:

- Read the rows of `db.execute()` / `tx.execute()` with `sqlRows(result)` from `@/db/sql-rows`, never
  `result.rows`: Bun.SQL returns a native Array. A seam that receives the result as `unknown` uses
  `readSqlRows(result)`, which returns `undefined` for anything else.
- Read a PostgreSQL error's SQLSTATE with `isPostgresError(error, "23505", constraint?)`,
  `extractPostgresSqlState` or `extractPostgresErrorDetails` from `@/db/postgres-error`, never
  `error.code`: Bun.SQL keeps the SQLSTATE in `.errno` and its own `ERR_POSTGRES_*` name in `.code`.
  `scripts/boundary-migration-engine.js` mirrors the helper.

`src/test/raw-sql-rows-reads.test.ts` and `src/test/raw-sqlstate-checks.test.ts` fail on new raw reads.

## Commands

```bash
bun run --cwd apps/webapp db:push
bun run --cwd apps/webapp auth:generate
bun run --cwd apps/webapp auth:migrate
```

`db:push` first installs `z8_on_call_frame_is_valid` (#2132), the SQL function the on-call
frame CHECK constraints on `employee_employment_history` and `contract_template_version` call.
Drizzle declares those constraints, so `drizzle-kit push` fails on a fresh database with
`function z8_on_call_frame_is_valid(jsonb) does not exist` unless the function exists first. The
installer runs only the idempotent `CREATE OR REPLACE FUNCTION` statement of migration `0365`,
the function's one source of truth. To install it before a direct `drizzle-kit push`, or to repair
a pushed database:

```bash
phase run -- bun run --cwd apps/webapp db:install-on-call-frame
```

`db:push` then runs Drizzle's schema push and installs the employee departure
access functions from migration `0072`. Direct `drizzle-kit push` only applies the
TypeScript schema; it does not install SQL functions. Without these functions,
setup and settings access queries fail with
`function employee_departure_denies_access(text, uuid, timestamp with time zone) does not exist`.

For a database already pushed, run the repair with the same Phase environment:

```bash
phase run -- bun run --cwd apps/webapp db:install-departure-access
```

The repair is transactional and safe to repeat. It installs both access functions
without changing tenant rows or the migration ledger. It does not apply other
custom SQL migrations; production deployments must still use the migration runner.

`db:push` then re-applies the idempotent statutory migrations: the foundation `0333`,
`0345` (agricultural short-term work), the ArbZG working-time average's `0366` and `0367`, the
severe disability periods' and reviews' `0369` and `0371`, the ArbZG Sunday rest's `0372` and `0374`,
`0376`, whose trigger keeps maternity willingness events append-only, `0377` and `0378` with the
maternity baselines, and `0380`, which lets the maternity retention job alone erase expired maternity
acknowledgements (`src/db/install-statutory-foundation.ts`). They install the platform-managed German
baselines in
`statutory_threshold`, the triggers that keep those baselines read-only and statutory
acknowledgements immutable, `btree_gist`, and the overlap exclusion constraints. Push alone leaves the statutory monitors with
no baselines. To repair a database already pushed:

```bash
phase run -- bun run --cwd apps/webapp db:install-statutory-foundation
```

`db:push` finally re-applies the guard triggers of the vacation leave records (spec #2057,
migrations `0346`–`0353`): HR's designations, leave notices, opportunity assessments, loss
reviews, incapacity findings, notice expiries, corrections and reversals are final, and only
these SQL triggers enforce that. The installer runs only their idempotent `CREATE OR REPLACE
FUNCTION`, `DROP TRIGGER IF EXISTS` and `CREATE TRIGGER` statements. Their CHECK constraints are
declared in Drizzle under the migrations' names, so push builds them. To repair a database
already pushed:

```bash
phase run -- bun run --cwd apps/webapp db:install-vacation-leave-guards
```
