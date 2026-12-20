# Prototype Findings: Next.js 16.4 Standalone, Bun Worker Preload, and `bun compile` on Bun `1.5.0`

- **Ticket:** [Umami-Creative-GmbH/z8#2308](https://github.com/Umami-Creative-GmbH/z8/issues/2308) (parent map: `#2300`; informs `#2309`)
- **Branch:** `prototype/2308-bun-1-5-nextjs-worker-preload` (throwaway — do not merge)
- **Date:** 2026-12-20
- **Environment:** Bun `1.5.0` (`1.5.0+9749a871a`), Node `v26.9.0`, Next.js `16.4.6` (Turbopack), Docker `27.5.1` (`oven/bun:1.5.0-slim`, `oven/bun:1.5.0-alpine`, `postgres:17-alpine`, `valkey/valkey:8`)

## Executive Verdict

| # | Gate / Question | Verdict | Key Empirical Finding |
|---|---|---|---|
| **V1** | `cacheComponents` + `partialPrefetching` (`oven-sh/bun#39847`) | **PASS** | **0 `unhandledRejection` leaks** (`0` on Bun `1.5.0`, `0` on Node `26.9.0`) across `/en/sign-in`, `/de/sign-in`, `/en/licenses`, `/en/forgot-password` (HTML PPR), full RSC, and RSC partial prefetch (`/_tree`). |
| **V2** | `next build` with `experimental.workerThreads: true` (`#28274`) | **PASS** | `CI=true bun --bun next build` succeeded cleanly in `1m49s` (`64s` compile, `10.1s` TS, `433` static/PPR routes across 4 workers; 0 N-API/SWC crashes). |
| **V3** | `patches/next@16.4.6.patch` + `ServerResponse` abort | **PASS** | `bun test scripts/performance/next-stream-completion.test.mjs` passed all 6 `(CJS/ESM) × (complete / active-stream-abort / close-wait-abort)` cases with balanced OTel SERVER spans (`281ms`). |
| **V4** | Standalone tracing, Sharp native, `readOnlyRootFilesystem`, UID `1001` | **PASS** (with notes) | `bun install` (`linker = "isolated"`) uses relative `.bun/` symlinks matching pnpm's layout. Native `sharp@0.35.5` installs & encodes PNG cleanly on both `slim` and `alpine`. `docker run --read-only --tmpfs /tmp --user 1001:1001` runs cleanly when `HOME=/tmp TMPDIR=/tmp`. |
| **V5** | OTel SDK + Pino OTLP worker transport + `SIGTERM` | **PASS** | **1:1 span parity with Node 26.9.0** (`512` spans on both: `http: 17`, `pg: 20`, `ioredis: 14`, `aws-sdk: 3`, `net: 10`, `database: 8`, `next.js: 440`). `pino-opentelemetry-transport` exported 5 OTLP log batches (`26 KB`) with `trace_id`/`span_id`. `SetupPrivacySpanProcessor` leaked `0` `/setup` spans. Real Linux POSIX `SIGTERM` exited cleanly with code `0`. |
| **V6** | `fumadocs-mdx` `postinstall` in `oven/bun:1.5.0-slim` | **PASS** | `bun install` ran `$ fumadocs-mdx` (`6.98ms`), generated `.source/`, and `bun --bun next build` built all `103` docs pages in `18s` total. Both `oven/bun` images ship `/usr/local/bun-node-fallback-bin/node -> /usr/local/bin/bun`. |
| **V7** | Worker preload (`Bun.plugin`) + React Email + `worker.ts` + ops scripts | **PASS** | `apps/webapp/src/worker-preload.bun-prototype.mjs` passed `15/15` checks: plain Bun still rejects `server-only`; `--preload` allows static ESM, dynamic ESM, and CJS `require("server-only")` while preserving `React.useState`; real `renderEmailVerification` rendered `3618` bytes; `src/worker.ts` booted in `392ms` against live Valkey + Postgres and reconciled all BullMQ v6 schedulers; all `9` ops scripts booted without `tsx`; Node `--import` dual-runtime parity preserved. |
| **V8** | Bun 1.5.0 ICU `79.1` & Temporal timezone smoke | **PASS** | `13/13` Temporal + DST + extreme offset (`Pacific/Kiritimati`, `America/Los_Angeles`, `Europe/Berlin`) + 6-locale `Intl.DateTimeFormat` assertions passed under `TZ=UTC`, `TZ=America/Los_Angeles`, and `TZ=Pacific/Kiritimati`. |
| **V9** | `oven/bun:1.5.0-slim` vs `oven/bun:1.5.0-alpine` | **SLIM RECOMMENDED** | Uncompressed base delta is only `33.75 MB` (`115.76 MB` slim vs `82.01 MB` alpine). Neither ships `tini` or `curl`; both default to UID `1000` (`bun`). `slim` avoids musl Sharp/SWC packaging gaps and was `~13%` faster on amd64 JSON CPU bench (`45ms` vs `51ms` on `x64-musl-baseline`). |
| **V10** | `bun compile` (AOT) for `db-seed`, `migration`, `worker` | **YES for `migration` & `db-seed`; NO for `worker`** | `migration` and `db-seed` AOT binaries executed end-to-end against live Postgres 17 (`3.83s` / `125ms`). `worker` AOT surprised us by booting BullMQ v6.7.8 schedulers AND running `sharp` + `tolgee`, **but** crashes on `pino-opentelemetry-transport`, produces a `218 MB` binary, trims only `0.1 MB`, and breaks ad-hoc ops scripts + `ioredis` healthcheck. |

---

## Detailed Findings

### 1. Next.js 16.4.6 Standalone (`server.js`), OTel, Pino, and `SIGTERM`

- **Prototype harness:** `scripts/prototype-bun-2308/verify-nextjs-standalone.mjs` + `scripts/prototype-bun-2308/unhandled-rejection-probe.mjs`
- **Build (`V2`):** `CI=true SKIP_ENV_VALIDATION=1 NEXT_DEPLOYMENT_ID=proto2308 bun --bun ./node_modules/next/dist/bin/next build` completed cleanly with `cacheComponents: true`, `partialPrefetching: true`, `experimental.workerThreads: true`, and `cpus: 4`.
- **Side-by-side runtime comparison (`Bun 1.5.0` vs `Node 26.9.0`) against live Postgres 17 + Valkey 8 + mock S3 + local OTLP collector:**

| Metric | Bun `1.5.0` (`bun server.js`) | Node `26.9.0` (`node server.js`) |
|---|---|---|
| `unhandledRejection` count (`#39847`) | **0** | **0** |
| `GET /en/sign-in` (514 KB PPR) | `200` (`310ms`) | `200` (`361ms`) |
| `GET /de/sign-in` (576 KB PPR) | `200` (`63ms`) | `200` (`86ms`) |
| `GET /en/licenses` (743 KB PPR) | `200` (`16ms`) | `200` (`32ms`) |
| `GET /en/sign-in` (RSC full, 446 KB) | `200` (`32ms`) | `200` (`70ms`) |
| `GET /en/sign-in` (RSC partial prefetch `/_tree`) | `200` (`8ms`) | `200` (`27ms`) |
| `GET /api/health` (warm) | `200` (`6ms`) | `200` (`6ms`) |
| OTLP trace spans exported | `512` (`319.7 KB`) | `512` (`321.6 KB`) |
| OTLP auto-instrumentation scopes | `http:17`, `pg:20`, `ioredis:14`, `aws-sdk:3`, `net:10`, `database:8`, `next.js:440` | `http:17`, `pg:20`, `ioredis:13`, `aws-sdk:3`, `net:11`, `database:8`, `next.js:440` |
| Pino OTLP worker logs (`/v1/logs`) | `5` batches (`26.4 KB`), `trace_id` present | `7` batches (`56.4 KB`), `trace_id` present |
| `SetupPrivacySpanProcessor` `/setup` leak | `false` (0 leaked) | `false` (0 leaked) |

- **Notes & nuances:**
  - `TimeoutNaNWarning: NaN is not a number` appeared identically on **both** Bun and Node (pre-existing app/dependency warning, not a Bun regression).
  - `scripts/performance/next-stream-completion.test.mjs` (`V3`) passed `1/1` (all 6 CJS/ESM × complete/abort cases) in `281ms` under `bun test`.
  - **Linux POSIX `SIGTERM` + K8s `readOnlyRootFilesystem: true` + UID `1001`:** Verified in `oven/bun:1.5.0-slim` with `--read-only --tmpfs /tmp --user 1001:1001 -e HOME=/tmp -e TMPDIR=/tmp` — `process.on("SIGTERM")` ran its async cleanup and exited cleanly with code `0`.

### 2. Worker Preload Replacement & Ops Scripts (`V7`)

- **Prototype file:** `apps/webapp/src/worker-preload.bun-prototype.mjs`
- **Verification script:** `scripts/prototype-bun-2308/verify-worker-preload.mjs`
- **Key findings:**
  - `Bun.plugin` with `onResolve({ filter: /^server-only$/ })` + virtual namespace `onLoad` intercepts **static ESM `import`**, **dynamic `import()`**, AND **CJS `createRequire()("server-only")`** cleanly on Bun `1.5.0` (verified both standalone and with the `onLoad` path fallback).
  - Client React build (`React.useState`) is preserved, and `renderEmailVerification` renders a full `3,618`-byte HTML email cleanly.
  - Keeping the `else` branch with `await import("node:module")` gives **100% dual-runtime parity** with `node --import`, enabling zero-risk phased migration.
  - `bun --preload ./src/worker-preload.bun-prototype.mjs src/worker.ts` booted in `392ms` against live Valkey 8 + Postgres 17 and reconciled all BullMQ v6 job schedulers with zero errors.
  - All 9 operational scripts (`close-open-work-periods.ts`, `repair-work-records-anomalies.ts`, `attach-missing-work-records.ts`, `reconcile-kiosk-seats.ts`, `obliterate-job-queue.ts`, `minimise-purged-document-audits.ts`, `backfill-former-employees.ts`, `backfill-member-employees.ts`, `repair-inbox-decision-surcharges.ts`) executed cleanly under `bun --preload` without `tsx`.

### 3. `bun compile` (AOT) Probes (`V10`)

- **Verification scripts:** `scripts/prototype-bun-2308/verify-bun-compile.mjs`, `verify-live-worker-and-aot.mjs`, `verify-aot-worker-blockers.mjs`, `verify-docker-linux.mjs`

| Target | Entrypoint | Windows AOT (`--trim`) | Linux amd64 AOT (`--trim`) | Windows `--no-aot` | Live Execution Result | Trim Blockers | Recommendation |
|---|---|---|---|---|---|---|---|
| **`migration`** | `scripts/migrate-with-lock.js` | `71.76 MB` (`6.8 MB` trimmed) | **`54.8 MB`** (`23.6 MB` trimmed) | `155.25 MB` | **PASS** with `DRIZZLE_MIGRATIONS_FOLDER` (ran 321 migrations + Drain Gate 1 in `3.83s`). Confirmed `ENOENT` on `B:\~BUN\drizzle\meta\_journal.json` without env override. | `postgres-bytea` (`new Function`), `drizzle-migrate-command.js` (`createRequire`) | **Strong AOT candidate** (set `DRIZZLE_MIGRATIONS_FOLDER=/app/drizzle` + copy `/app/drizzle` or `--asset`; decouple `drizzle-kit` fallback). |
| **`db-seed`** | `src/db/seed/do-seed.ts` | `86.59 MB` (`1.3 MB` trimmed) | **`86.1 MB`** (`83 MiB`, `2.2 MB` trimmed) | `157.21 MB` | **PASS** (ran all 6 system work-policy presets against migrated Postgres 17 in `125ms` total / `27ms` seeder time). **Builder catch:** fails with `TS4112` on `src/db/unit-project-guard.ts:46` in prod-only `docker/targets/db-seed` unless `@types/pg` + `@types/node` are present in the builder stage (because `bun compile` type-checks). | `zod@4.6.7` (`new Function`), `pino@10.4.0` / `thread-stream`, `unit-project-guard.ts` | **Strong AOT candidate** (compile in builder stage with `@types/pg` + `@types/node`, copy single binary into minimal runtime image). |
| **`worker`** | `src/worker.ts` | `217.75 MB` (`0.1 MB` trimmed) | N/A | `180.27 MB` | **PARTIAL / BLOCKED**: Surprises — `bullmq@6.7.8` registered all schedulers (`223ms`), `sharp` encoded PNG (`97 B`), and `tolgee` `loadNamespaces` succeeded. **Hard blocker:** `pino-opentelemetry-transport` crashes at runtime (`unable to determine transport target for "pino-opentelemetry-transport"`). Also drops the 5 ad-hoc ops scripts + K8s `ioredis` healthcheck and balloons binary to `218 MB`. | `zod`, `pino`, `thread-stream`, `bullmq` (`child.js` dynamic Worker), `tolgee` (`TS100064`), `sharp` | **Keep interpreted on `oven/bun:1.5.0-slim`** (`bun --preload ./src/worker-preload.mjs src/worker.ts`). |

### 4. Base Images (`oven/bun:1.5.0-slim` vs `oven/bun:1.5.0-alpine`) & Surprises (`V4`, `V6`, `V9`)

- **Important corrections to prior research (`#2302`):**
  1. Both `oven/bun:1.5.0-slim` and `oven/bun:1.5.0-alpine` ship `/usr/local/bun-node-fallback-bin/node -> /usr/local/bin/bun` (so `#!/usr/bin/env node` shebangs work out of the box — `fumadocs-mdx` ran cleanly with zero edits!). Note that `node --version` fails on the fallback wrapper (`Missing script to execute`), so K8s/Docker commands should still invoke `bun` explicitly.
  2. **Neither** `slim` nor `alpine` ships `curl` or `tini` (prior research expected `curl` in `alpine`). Install `tini` explicitly (`/usr/bin/tini` on slim, `/sbin/tini` on alpine) and switch Docker `HEALTHCHECK` to `bun -e "fetch(...)"` (eliminating `curl` from runtime images).
  3. Uncompressed image delta is smaller than expected: **`115.76 MB`** (`slim`) vs **`82.01 MB`** (`alpine`) — only **`33.75 MB`** difference.
  4. Both images default to `uid=1000(bun) gid=1000(bun)`, whereas all 4 Z8 K8s manifests enforce `runAsUser: 1001` / `fsGroup: 1001`.
  5. Under Bun's `linker = "isolated"`, `node_modules/<pkg>` resolves to relative symlinks under `node_modules/.bun/<pkg>@<ver>+<hash>/node_modules/<pkg>`, matching pnpm's relative symlink structure so `docker/scripts/standalone-runtime-files.mjs` + Linux `tar` preservation stays compatible (verify full `Dockerfile.webapp` build during implementation).

## Re-running the Prototype Probes

```bash
# 1. Worker preload, React Email, worker.ts graph, & 9 ops scripts (no Docker required)
bun scripts/prototype-bun-2308/verify-worker-preload.mjs

# 2. Next.js stream abort + OTel span balance (no Docker required)
bun test scripts/performance/next-stream-completion.test.mjs

# 3. Bun 1.5.0 ICU 79.1 + Temporal timezone smoke (no Docker required)
bun scripts/prototype-bun-2308/verify-icu-temporal.mjs

# 4. bun compile AOT size & blocker probes (no Docker required)
bun scripts/prototype-bun-2308/verify-bun-compile.mjs
bun scripts/prototype-bun-2308/verify-aot-worker-blockers.mjs

# 5. Linux Docker slim vs alpine, POSIX SIGTERM, readOnlyRootFilesystem, Sharp, & Linux AOT size
bun scripts/prototype-bun-2308/verify-docker-linux.mjs

# 6. Full Next.js standalone + OTel + Pino + live Postgres/Valkey (requires build + Postgres/Valkey)
POSTGRES_PORT=55432 REDIS_PORT=56379 bun scripts/prototype-bun-2308/verify-nextjs-standalone.mjs --runtime=bun
POSTGRES_PORT=55432 REDIS_PORT=56379 bun scripts/prototype-bun-2308/verify-live-worker-and-aot.mjs
```
