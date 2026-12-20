# Bun 1.5.0 Runtime Compatibility for Next.js 16.4 Standalone, Worker Preload, Container Base Images, and `bun compile`

- **Date:** 2026-12-20
- **Ticket:** [Umami-Creative-GmbH/z8#2302](https://github.com/Umami-Creative-GmbH/z8/issues/2302) (parent map: `#2300`; unblocks prototype `#2308` and decision `#2309`)
- **Targets assessed:** Bun `1.5.0` (released 2026-12-18), Next.js `16.4.6`, Docker `oven/bun:1.5.0-alpine` vs `oven/bun:1.5.0-slim`, and Z8 containerized workloads (`webapp`, `worker`, `migration`, `db-seed`, `docs`, `marketing`).
- **Prior baseline:** `docs/refs/bun-adoption.md` (assessed 2026-11-16 on Bun `1.4.4`, Node `26.13.0`, pnpm `12.21.0`).

---

## Executive Summary

1. **Next.js 16.4.6 on Bun 1.5.0 is NOT a drop-in production swap yet — `cacheComponents` + `partialPrefetching` and OpenTelemetry auto-instrumentation are the primary risk gates.** Bun 1.5.0 bumps its Node compatibility target to `26.12.1` and ICU to `79.1`, and fixes the earlier `setTimeout`/`_idleStart` Cache Components timer bug (`oven-sh/bun#26508` / `#36859`). However, upstream issue `oven-sh/bun#39847` documents that combining `cacheComponents: true` + `partialPrefetching: true` under `bun server.js` leaks internal `NEXT_PRERENDER_INTERRUPTED` rejections as `unhandledRejection` events on every request (0 leaks on Node). In addition, `experimental.workerThreads: true` during `next build` has N-API/worker teardown crash history (`oven-sh/bun#28274`), `@opentelemetry/auto-instrumentations-node` loses ESM hooks because Bun lacks `node:module.register`, `patches/next@16.4.6.patch` must be migrated to root `package.json` `patchedDependencies` and validated against Bun's `node:http` `ServerResponse` close/abort semantics, and `docker/scripts/standalone-runtime-files.mjs` assumes pnpm's symlink tree.
2. **`apps/webapp/src/worker-preload.mjs` remains blocked on Bun 1.5.0 — replace with a `Bun.plugin` preload (interpreted) or build-time plugin (bundled).** Bun 1.5.0 still does **not** implement `node:module.registerHooks` (`oven-sh/bun#27369`, `#41168`). Global `--conditions=react-server` is unusable because it switches `react` to its server build and breaks React Email (`apps/webapp/src/worker-preload.test.ts`). Use `bun --preload` with `Bun.plugin()` targeting `server-only` (verifying both ESM `import` and CJS `require` interception, with an `onLoad` fallback on `node_modules/server-only/index.js` if runtime `onResolve` skips bare specifiers), or resolve `server-only` at build time when bundling.
3. **Prefer `oven/bun:1.5.0-slim` (Debian/glibc) over `oven/bun:1.5.0-alpine` (musl) as the default base image for `webapp` and `worker`.** Both official `oven/bun` images ship `ca-certificates` and create user `bun` at **UID 1000** (requiring explicit UID `1001` alignment with Z8's K8s `runAsUser: 1001` manifests), and **neither** pre-installs `tini` or `node` (breaking `Dockerfile.worker` / `deploy/k8s/worker.yaml` `node -e` healthchecks). While `oven/bun:alpine` ships a native musl Bun binary (`x64-musl-baseline`, `aarch64-musl`) at ~40–45 MB compressed, `slim` eliminates `@img/sharp-linuxmusl-*` / `@next/swc-*-musl` packaging mismatches (`apps/webapp/next.config.ts` currently omits `linuxmusl` Sharp packages from `serverExternalPackages`), avoids `x64-musl-baseline` (non-AVX2) CPU penalties, and avoids musl DNS/thread-stack quirks.
4. **`bun compile` (Bun 1.5 AOT) is well-suited to `db-seed` and viable for `migration` (with explicit `DRIZZLE_MIGRATIONS_FOLDER`), but is a poor fit for `worker` today.** Bun 1.5's `bun compile` (`bun build --compile --aot` + `--trim`) handles the 72 static-string `import()` calls in `worker.ts` and `cron/registry.ts`, but `worker` has four hard AOT blockers: `sharp` (native `.node` addon + `libvips-cpp.so`), `bullmq` (runtime Lua script loading against `/$bunfs/`, `oven-sh/bun#8086`), `pino` worker transports (`thread-stream/lib/worker.js`), and the 5 ad-hoc operational scripts + `ioredis` healthcheck shipped inside `Dockerfile.worker`. Neither `@react-pdf/renderer` nor `exceljs` is currently in the `worker` target (`docker/targets/worker/package.json`), though both carry severe AOT risks (external TTF fonts, Yoga WASM, `pako` internal paths, Node streams) if ever added to a compiled binary.

---

## Bun 1.5.0 Runtime Baseline

Bun `1.5.0` was released on 2026-12-18 ([Bun 1.5 Blog Post](https://bun.com/blog/bun-1-5), [GitHub Release `bun-v1.5.0`](https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0)). Changes directly relevant to Z8's containerized workloads:

- **Node.js compatibility target bumped to `26.12.1`** (`process.versions.node`; [Bun v1.5.0 Release](https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0)). Z8 currently targets Node `26` in all six Dockerfiles (`ARG NODE_VERSION=26`).
- **Bundled ICU upgraded to `79.1` (Unicode 18.0, CLDR 49)** ([Bun v1.5.0 Release](https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0)). Localized `Intl.DateTimeFormat` / `Intl.NumberFormat` / calendar outputs may differ slightly from Node 26's ICU version and must be verified against Z8's timezone and i18n test suites (`pnpm test:temporal-timezone-smoke`).
- **Ahead-of-Time (AOT) native compiler (`bun compile`)** with `--trim` to strip unused Bun/Node built-ins and `bun check --aot --explain=trim` to audit trimming blockers ([Bun 1.5 Blog Post](https://bun.com/blog/bun-1-5), [Bun Executables Docs](https://bun.com/docs/bundler/executables)).
- **Idle server CPU reduction (71%–91%)**, faster gzip/Brotli compression, and HTTP/2 in `Bun.serve` ([Bun 1.5 Blog Post](https://bun.com/blog/bun-1-5)).
- **POSIX backslash path handling:** Backslashes (`\`) are treated literally in POSIX module/path contexts, aligning closer to Node.js ([Bun v1.5.0 Release](https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0)).

---

## 1. Next.js 16.4.6 on Bun 1.5.0

### 1.1 `next build` and `output: "standalone"` (`bun server.js` / `bun --bun`)

- **Shebang enforcement (`bun --bun`):** `bun run` honors `#!/usr/bin/env node` shebangs and invokes Node if present in `$PATH`. Running `next build` or `next start` genuinely on Bun requires `bun --bun` ([Bun Next.js Guide](https://bun.com/guides/ecosystem/nextjs); noted in `docs/refs/bun-adoption.md:79-85`). Inside a Node-less `oven/bun` container, running `bun server.js` directly executes Next.js's emitted `apps/webapp/.next/standalone/apps/webapp/server.js` on Bun.
- **Z8 standalone layout and tracing scripts:**
  - `apps/webapp/next.config.ts:81-83` sets `output: isInstantNavigationTest ? undefined : "standalone"`, `outputFileTracingRoot: workspaceRoot`, `reactCompiler: true`, and `turbopack: { root: workspaceRoot }`.
  - `docker/Dockerfile.webapp:81-85` runs `next build`, then invokes `docker/scripts/standalone-runtime-files.mjs`, tars the listed paths into `apps/webapp/.next/standalone`, and later verifies the runtime image via `docker/scripts/verify-standalone.mjs /app --native` (`docker/Dockerfile.webapp:106`).
  - **pnpm-layout coupling:** `docker/scripts/standalone-runtime-files.mjs:16-20` explicitly restores `apps/webapp/node_modules/<name>` symlinks ("Restore the app's pnpm links so Node can also resolve these packages by their original names") and traces `pino-opentelemetry-transport` using `next/dist/compiled/@vercel/nft` (`nodeFileTrace`). Under `bun install`, Bun's `node_modules` linker (hoisted by default vs isolated `.bun/` store) differs from pnpm's `.pnpm` symlink layout. Both `standalone-runtime-files.mjs` and `verify-standalone.mjs` (which asserts `realpath` for all 10 `runtimePackages` and `@opentelemetry/sdk-logs` remains inside `/app`) must be adapted and tested under Bun's chosen linker in `#2308`.
- **Read-only root filesystem in Kubernetes:** `deploy/k8s/webapp.yaml:236-245` enforces `readOnlyRootFilesystem: true` with only `/tmp` mounted as `emptyDir`. In `#2308`, verify that `bun server.js` writes nothing outside `/tmp` (e.g., no writes to `$HOME/.bun` or `.next/cache` at runtime) and respects `TMPDIR=/tmp`.

### 1.2 `cacheComponents: true` and `partialPrefetching: true`

- **Z8 configuration:** `apps/webapp/next.config.ts:86-87` enables both `cacheComponents: true` and `partialPrefetching: true`.
- **Resolved timer bug:** Earlier Bun releases failed Next.js 16 Cache Components because Next.js relies on Node's `setTimeout` `_idleStart` timer-rescheduling semantics for runtime prerender control flow ([`oven-sh/bun#26508`](https://github.com/oven-sh/bun/issues/26508)). That timer-rescheduling path was resolved upstream in [`oven-sh/bun#36859`](https://github.com/oven-sh/bun/issues/36859).
- **Critical remaining risk (`oven-sh/bun#39847`):** Follow-up issue [`oven-sh/bun#39847`](https://github.com/oven-sh/bun/issues/39847) (*"Next.js 16 `cacheComponents` + `partialPrefetching`: every request leaks `unhandledRejection` (`NEXT_PRERENDER_INTERRUPTED`, `Date.now()` bailout) under `bun server.js` — Node leaks 0"*) reports that when `cacheComponents` and `partialPrefetching` are combined under `bun server.js`, Next.js's internal `NEXT_PRERENDER_INTERRUPTED` control-flow rejections escape as `unhandledRejection` events on every request (whereas Node leaks zero).
  - **Impact on Z8:** Unhandled rejections can flood logs/telemetry, trigger false alerts, leak promise state, or terminate the process depending on unhandled-rejection handling. **This is a go/no-go gate for `#2308`** — prototype `#2308` must serve real Z8 routes under `bun server.js` with `process.on("unhandledRejection", ...)` instrumentation and verify zero leaked `NEXT_PRERENDER_INTERRUPTED` rejections across both hard and soft partial-prefetched navigations (including Z8's `test:navigation` / `@next/playwright` instant tests).

### 1.3 `experimental.workerThreads: true` and `experimental.cpus`

- **Z8 configuration:** `apps/webapp/next.config.ts:91-94` sets `experimental.cpus: Math.max(1, Math.min(4, availableParallelism() - 1))` and `experimental.workerThreads: true` ("Transfer large prerender result batches without JSON IPC string limits" across 3,000+ localized pages).
- **Upstream risk:** [`oven-sh/bun#28274`](https://github.com/oven-sh/bun/issues/28274) documented segmentation faults / crashes during Next.js 16 `next build` caused by native N-API thread-safe functions (`napi_release_threadsafe_function`, used by `@next/swc`) racing with worker thread event-loop teardown in Bun's JavaScriptCore runtime. Broader `node:worker_threads` parity and cleanup edge cases are tracked under [`oven-sh/bun#15964`](https://github.com/oven-sh/bun/issues/15964).
- **Architectural mitigation option:** Even if `bun --bun next build` hits worker-thread/N-API instability on Bun 1.5.0, Next.js build-time runtime and production runtime are separable (`next build` in Node builder stage vs `bun server.js` in runtime stage), or `experimental.workerThreads` behavior can be benchmarked directly in `#2308`.

### 1.4 `patches/next@16.4.6.patch` and HTTP Stream Abort Semantics

- **What the patch does:** `patches/next@16.4.6.patch` patches both `dist/esm/server/pipe-readable.js` and `dist/server/pipe-readable.js` in `next@16.4.6`:
  1. Adds `finished.resolve()` inside `res.once('close', ...)`.
  2. Guards `res.end()` with `if (res.destroyed || res.writableFinished) return;`.
  - Its purpose is verified by `scripts/performance/next-stream-completion.test.mjs`, which proves that client disconnects during active streaming or `waitUntil` closure do not strand `pipeToNodeResponse` or leak OpenTelemetry `BaseServer.handleRequest` SERVER spans.
- **Two compatibility requirements for Bun 1.5.0:**
  1. **Patch registration location:** Currently registered in `pnpm-workspace.yaml:110-112` (`patchedDependencies`). Bun **only** reads `patchedDependencies` from the **root `package.json`** ([Bun Patch Docs](https://bun.com/docs/pm/cli/patch)). Both `next@16.4.6` and `drizzle-kit@0.31.11` must be moved to root `package.json`'s `patchedDependencies` when switching package manager, and `bun install` must be verified to apply both cleanly.
  2. **Bun `node:http` `ServerResponse` disconnect semantics:** Bun's `node:http` implementation has tracked edge cases around missing `'close'` events on aborted requests ([`oven-sh/bun#28976`](https://github.com/oven-sh/bun/issues/28976)), `ReadableStream.cancel()` not firing on mid-stream client disconnect ([`oven-sh/bun#28636`](https://github.com/oven-sh/bun/issues/28636)), and `writableFinished`/`destroyed` state sync ([`oven-sh/bun#25632`](https://github.com/oven-sh/bun/issues/25632)). Running `scripts/performance/next-stream-completion.test.mjs` under Bun 1.5.0 exercises all 6 `(CommonJS | ESM) × (complete | active-stream-abort | close-wait-abort)` cases directly and must pass with balanced OTel spans in `#2308`.

### 1.5 `pino-opentelemetry-transport` (Pino Worker Thread)

- **Z8 usage:** `apps/webapp/src/lib/logger.ts:5-23` configures `pino` (`10.4.0`) with `transport: { target: "pino-opentelemetry-transport" }` (`5.0.0`) whenever `NODE_ENV !== "development"` and `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Both `pino` and `pino-opentelemetry-transport` are listed in `serverExternalPackages` (`apps/webapp/next.config.ts:119-121`) and traced separately by `docker/scripts/standalone-runtime-files.mjs:10-13`.
- **Bun 1.5 compatibility:** Under interpreted Bun with `node_modules` present on disk (`bun server.js`), `pino`'s underlying `thread-stream` spawns a `node:worker_threads` worker and resolves `"pino-opentelemetry-transport"` from disk. Bun's `node:worker_threads` implementation supports standard `pino` + `thread-stream` execution ([`oven-sh/bun` worker/pino tracking](https://github.com/oven-sh/bun/issues/15964)), though transport flush on `SIGTERM` and OTLP log export delivery must be verified against a live OTLP receiver in `#2308` (see Section 4 for why `pino` worker transports break under `bun compile`).

### 1.6 `@opentelemetry/sdk-node` and `@opentelemetry/auto-instrumentations-node`

- **Z8 usage:** `apps/webapp/src/instrumentation.ts:9-12` gates on `process.env.NEXT_RUNTIME === "nodejs"` and dynamically imports `apps/webapp/src/instrumentation.node.ts`, which initializes `NodeSDK` (`@opentelemetry/sdk-node` `0.301.2`), `getNodeAutoInstrumentations` (`@opentelemetry/auto-instrumentations-node` `0.83.1`), `OTLPTraceExporter`, `BatchSpanProcessor`, `SetupPrivacySpanProcessor`, optional fixture observer hooks (`@opentelemetry/instrumentation-http` `requestHook`, `@opentelemetry/instrumentation-pg` `responseHook`, `Reflect.get(pg, "Connection")`), and a `SIGTERM` handler calling `sdk.shutdown()`.
- **Bun 1.5 compatibility gaps:**
  - **No ESM auto-instrumentation hooks:** `@opentelemetry/auto-instrumentations-node` instruments ESM modules via `import-in-the-middle`, which requires `node:module.register()`. Because Bun does not implement `node:module.register` or `registerHooks` ([`oven-sh/bun#27369`](https://github.com/oven-sh/bun/issues/27369), [`#41168`](https://github.com/oven-sh/bun/issues/41168)), ESM auto-instrumentation hooks will not attach.
  - **Partial CJS auto-instrumentation coverage:** Bun has landed fixes for `node:http` tracing and `diagnostics_channel` subscriptions, so CJS `require-in-the-middle` hooks may attach for CJS-loaded externals (`http`, `pg`), **but** native Bun primitives (`Bun.serve`, Bun's native `fetch`) are not patched by Node OTel auto-instrumentations, and subtle silent span drops are a known failure mode under Bun.
  - **Verification requirement:** `#2308` must run `bun server.js` with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing to a local OTLP collector and assert that (1) `NEXT_RUNTIME === "nodejs"` fires `registerNodeRuntime()`, (2) incoming HTTP SERVER spans, `pg` client query spans, and `SetupPrivacySpanProcessor` filtering all appear end-to-end, (3) `pino`'s `trace.getActiveSpan()` mixin (`apps/webapp/src/lib/logger.ts:31-40`) populates `trace_id`/`span_id` across async boundaries, and (4) `SIGTERM` flushes pending spans via `sdk.shutdown()`.

### 1.7 `fumadocs-mdx` (`postinstall` in `apps/docs`)

- **Z8 usage:** `apps/docs/package.json:9` declares `"postinstall": "fumadocs-mdx"` (`fumadocs-mdx@^15.6.4`), which generates `.source/` from `apps/docs/source.config.ts` and `apps/docs/content`. `docker/Dockerfile.docs:41-46` and `57-64` explicitly copy `source.config.ts` and `content` into the dependency install stages so `postinstall` succeeds, and runs Next via `node node_modules/next/dist/bin/next start -p 3001` (not standalone).
- **Bun 1.5 compatibility:**
  - **Lifecycle script policy:** Bun blocks third-party dependency lifecycle scripts by default unless listed in `trustedDependencies` (or Bun's built-in allowlist), whereas **workspace package `postinstall` scripts execute during `bun install`** ([Bun Lifecycle Scripts Docs](https://bun.com/docs/pm/lifecycle); empirically confirmed on Bun 1.4.4 in `docs/refs/bun-adoption.md:33`).
  - **Node-less container shebang risk:** In `oven/bun` images, `/usr/bin/node` does **not** exist. When `apps/docs`'s `postinstall` runs `fumadocs-mdx` (whose bin carries `#!/usr/bin/env node`), verify in `#2308` that Bun 1.5's `bun install` executes the bin under Bun without failing with `env: 'node': No such file or directory` (and that `fumadocs-mdx` does not spawn a child `node` process internally). If it does, invoking `bun --bun fumadocs-mdx` (or upgrading to Fumadocs MDX v16+, which drops `postinstall` via its Macro API / `fumadocs-mdx/next` `postInstall` Bun preload — [Fumadocs MDX Docs](https://fumadocs.dev)) resolves it.

---

## 2. Worker Preload Replacement (`apps/webapp/src/worker-preload.mjs`)

### 2.1 Status of `node:module.registerHooks` in Bun 1.5.0

- **Still NOT supported in Bun 1.5.0.** Both `module.registerHooks()` and `module.register()` remain unimplemented in Bun ([`oven-sh/bun#27369`](https://github.com/oven-sh/bun/issues/27369): *"Bun does not support `module.registerHooks`"*; [`oven-sh/bun#41168`](https://github.com/oven-sh/bun/issues/41168); [Bun Node.js Compatibility Docs](https://bun.com/docs/runtime/nodejs-compat)).
- Consequently, `apps/webapp/src/worker-preload.mjs:9` (`import { registerHooks } from "node:module"`) continues to fail on Bun 1.5.0 with the exact error recorded in `docs/refs/bun-adoption.md:57-68`.

### 2.2 Why Global `--conditions=react-server` Cannot Be Used

- As documented in `apps/webapp/src/worker-preload.mjs:4-8` and asserted by `apps/webapp/src/worker-preload.test.ts:38-45`, setting `--conditions=react-server` globally switches `react` itself to `react.react-server.js`, removing client hooks (`React.useState` becomes `undefined`) and breaking React Email template rendering (`react-email` / `@react-email/ui`, loaded by the worker's `"email"` job in `apps/webapp/src/worker.ts:152-155`).
- Any replacement must satisfy all three invariants in `apps/webapp/src/worker-preload.test.ts`:
  1. Without the preload, `import("server-only")` still throws its client-component guard error.
  2. With the preload, **both** ESM (`import "server-only"` — static and dynamic) **and** CJS (`createRequire(import.meta.url)("server-only")`) succeed.
  3. `react` resolves to its default (client-capable) build where `typeof React.useState === "function"`.

### 2.3 Full Z8 Call-Site Inventory

The preload is currently wired into:
- `docker/Dockerfile.worker:52`: `CMD ["tsx", "--import", "./src/worker-preload.mjs", "src/worker.ts"]`
- `deploy/k8s/worker.yaml:36-41`: hardcoded `command: ["tsx", "--import", "./src/worker-preload.mjs", "src/worker.ts"]`
- `docker/targets/worker/include.txt:2`: explicitly includes `src/worker-preload.mjs`
- `apps/webapp/package.json:33-42`: **8** operational CLI scripts (`time:close-open-periods`, `time:repair-work-records-anomalies`, `work-records:attach-missing`, `billing:reconcile-kiosk-seats`, `personnel-files:minimise-purged-audits`, `employees:backfill-deactivations`, `employees:backfill-joining`, `surcharges:repair-inbox-decisions`).

### 2.4 Recommended Replacements

| Approach | Applicability | How it works | Key Primary-Source Caveat |
|---|---|---|---|
| **Option A (Recommended for interpreted Bun): `Bun.plugin` via `bun --preload` (or `bunfig.toml` `preload`)** | `bun --preload ./src/worker-preload.mjs src/worker.ts` and all 8 CLI scripts | `Bun.plugin()` runs before the entry file's static import graph is parsed and intercepts both ESM `import` and CJS `require()` ([Bun Runtime Plugins](https://bun.com/docs/runtime/plugins), [Bunfig Preload](https://bun.com/docs/runtime/bunfig)). Can be written dual-runtime (`if (typeof Bun !== "undefined") { ... } else { const { registerHooks } = await import("node:module"); ... }`) during a Node→Bun transition. | Bun's runtime `onResolve` has documented filter/bare-specifier quirks (historically favoring specifiers with `.` or `:` in some runtime paths; [Bun Plugins Docs](https://bun.com/docs/runtime/plugins)). **Verify two variants in `#2308`:** (1) `build.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "z8-server-only" }))` + `onLoad` returning `{ contents: "", loader: "js" }`; (2) fallback `build.onLoad({ filter: /[/\\]node_modules[/\\]server-only[/\\]index\.js$/ }, () => ({ contents: "", loader: "js" }))` which hooks the resolved file path directly. |
| **Option B (Required if bundling / `bun compile`): Build-time `Bun.build` plugin** | Bundled or AOT-compiled worker artifacts | Pass the `server-only` `onResolve` plugin to `Bun.build({ plugins: [...] })` (rewriting `server-only` to `server-only/empty` or empty virtual module). | Runtime `Bun.plugin` preloads block `bun compile --trim` ([Bun Executables Docs](https://bun.com/docs/bundler/executables)); build-time plugins avoid runtime plugin overhead and keep `--trim` eligible. |
| **Option C (Not recommended): `--conditions=react-server`** | None (breaks React Email) | Global export condition flag. | Fails `worker-preload.test.ts` (`React.useState` removed). |

---

## 3. Container Base Image: `oven/bun:1.5.0-alpine` vs `oven/bun:1.5.0-slim`

### 3.1 Primary-Source Inspection of Official `oven/bun` Dockerfiles

From the official `oven-sh/bun` repository (`dockerhub/alpine/Dockerfile`, `dockerhub/debian-slim/Dockerfile`, `dockerhub/distroless/Dockerfile`; [oven-sh/bun Dockerhub](https://github.com/oven-sh/bun/tree/main/dockerhub)):

| Property | `oven/bun:1.5.0-alpine` | `oven/bun:1.5.0-slim` | Current Z8 (`node:26-alpine`) |
|---|---|---|---|
| **Base OS & libc** | Alpine Linux (**musl**) | Debian slim (**glibc**, bookworm/trixie-slim) | Alpine Linux (**musl**) |
| **Bun binary arch builds** | Native musl: `x64-musl-baseline`, `aarch64-musl` (native musl since Bun 1.1.35+) | Native glibc: `x64` (modern SIMD/AVX2), `aarch64` | N/A (Node 26 musl) |
| **Pre-installed packages** | `ca-certificates`, `curl`, `libgcc`, `libstdc++` (unzip/gpg in build) | `ca-certificates` (minimal Debian userland; no `curl` in runtime stage unless added) | `ca-certificates`, `curl`, `libc6-compat`, `libstdc++`, `tini` (installed by Z8) |
| **`tini` pre-installed?** | **No** (install via `apk add --no-cache tini` → `/sbin/tini`) | **No** (install via `apt-get install -y --no-install-recommends tini` → `/usr/bin/tini`) | Installed by Z8 (`/sbin/tini`) |
| **`node` binary present?** | **No** | **No** | Yes |
| **Default user / UID** | `bun` (**UID 1000**, GID 1000) | `bun` (**UID 1000**, GID 1000) | Z8 creates `app` (**UID 1001**, GID 1001) |
| **Default `ENTRYPOINT`** | `/usr/local/bin/docker-entrypoint.sh` (execs command directly; no PID 1 reaper) | `/usr/local/bin/docker-entrypoint.sh` | Z8 overrides with `ENTRYPOINT ["/sbin/tini", "--"]` |
| **Compressed base size** | ~40–45 MB (official Alpine tag range) | Larger (~90–120 MB typical Debian slim + Bun; measure exact `1.5.0` tags in `#2308`) | ~55–65 MB + pnpm |

### 3.2 Z8-Specific Compatibility Comparison

1. **Bun 1.5 runtime (musl vs glibc):**
   - `oven/bun:1.5.0-alpine` runs a native musl binary (`x64-musl-baseline` on amd64, `aarch64-musl` on arm64 — [`dockerhub/alpine/Dockerfile`](https://github.com/oven-sh/bun/blob/main/dockerhub/alpine/Dockerfile)).
   - **Performance nuance:** On amd64, Alpine uses the `-baseline` build (no AVX2 / x86-64-v3 instructions), whereas Debian `slim` ships the standard glibc `x64` build. In addition, musl has a smaller default pthread stack size (128 KB vs glibc's 8 MB) and well-known Kubernetes `ndots:5` DNS resolver latency differences compared to glibc.
2. **`@swc/core` and `@next/swc`:**
   - Next.js 16.4 publishes both `-gnu` and `-musl` native SWC packages (`@next/swc-linux-x64-musl`, `@next/swc-linux-arm64-musl`, `@next/swc-linux-x64-gnu`, `@next/swc-linux-arm64-gnu`; visible in `pnpm-workspace.yaml:42-45`).
   - On Alpine, Rust/C++ N-API addons still frequently require `libc6-compat` and `libstdc++`, and `bun install` **must** execute natively inside Alpine so Bun resolves the `-musl` optional dependencies rather than copying a glibc `node_modules`. On `slim` (glibc), native SWC bindings load out of the box with zero musl compatibility shims.
3. **`sharp` (retained per `docs/refs/bun-adoption.md:107-122`):**
   - Sharp ships separate glibc (`@img/sharp-linux-x64`, `@img/sharp-linux-arm64`) and musl (`@img/sharp-linuxmusl-x64`, `@img/sharp-linuxmusl-arm64`, plus `@img/sharp-libvips-linuxmusl-*`) optional packages ([Sharp Installation Docs](https://sharp.pixelplumbing.com/install)).
   - **Repo finding:** `apps/webapp/next.config.ts:122-128` lists `@img/sharp-linux-x64` and `@img/sharp-linux-arm64` in `serverExternalPackages`, but **omits** `@img/sharp-linuxmusl-*` and `@img/sharp-libvips-linuxmusl-*`. On Alpine with Bun, `bun install` must run natively inside Alpine (Bun 1.1.35+ detects musl natively, fixing historical `detect-libc` glibc-hardcoding bugs) AND `serverExternalPackages` + `verify-standalone.mjs --native` must confirm the musl binaries are traced and load cleanly. On `slim` (glibc), `@img/sharp-linux-x64` / `@img/sharp-linux-arm64` align directly with `next.config.ts`.
4. **`pino` (`thread-stream` / `sonic-boom`):**
   - Pure JS + Node core (`node:worker_threads`, `node:fs`); no native binary dependency. Works on both musl and glibc (subject to musl stack-size verification under load).
5. **TLS / CA certificates:**
   - Both `alpine` and `slim` include `ca-certificates`. Bun bundles Mozilla root CAs and honors `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` (default `/etc/ssl/cert.pem`), `SSL_CERT_DIR` (default `/etc/ssl/certs`), and `NODE_USE_SYSTEM_CA=1` / `--use-system-ca` ([Bun Environment Variables Docs](https://bun.com/docs/runtime/env-vars)).
   - Z8 also injects custom CA PEMs via `REDIS_CA_CERT` (`deploy/k8s/webapp.yaml:98-102`, `worker.yaml:97-101`) and `POSTGRES_SSL_CA_CERT` / `POSTGRES_SSL_ROOT_CERT_PATH` (`apps/webapp/scripts/migrate-with-lock.js:35-52`), which pass directly to `ioredis` / `pg` `node:tls` options on either libc.
6. **`tini` and PID 1 signal handling:**
   - Both `apps/webapp/src/instrumentation.node.ts:233` (`sdk.shutdown()`) and `apps/webapp/src/worker.ts:563-564` (`worker.close()`, `queue.close()`) depend on clean `SIGTERM`/`SIGINT` delivery. Neither `oven/bun` image includes `tini`. Install `tini` explicitly in runtime stages — noting the binary path differs: `/sbin/tini` on Alpine vs `/usr/bin/tini` on Debian slim!
7. **UID 1001 & Healthcheck / Probe Breaking Changes (both images):**
   - All four Kubernetes manifests (`deploy/k8s/webapp.yaml:28-30`, `worker.yaml:28-30`, `migration.yaml:27-29`, `db-seed.yaml:26-28`) set `runAsUser: 1001`, `fsGroup: 1001`. Because `oven/bun` uses UID `1000` (`bun`), Z8 Dockerfiles should explicitly create UID/GID `1001` (`app`) or coordinate a manifest update.
   - `docker/Dockerfile.worker:55` and `deploy/k8s/worker.yaml:227-244` invoke `node -e "const Redis = require('ioredis')..."` for health/liveness checks, and `deploy/k8s/migration.yaml:36-38` invokes `command: ["node", "./scripts/migrate-with-lock.js"]`. Because `oven/bun` images contain **no `node` binary**, those commands and probes will immediately fail unless migrated to `bun` (and note `Dockerfile.worker:55` currently reads `VALKEY_HOST` while `k8s/worker.yaml` reads `REDIS_HOST`).
   - `docker/Dockerfile.webapp:118`, `Dockerfile.docs:95`, and `Dockerfile.marketing:99` use `curl` in Docker `HEALTHCHECK` — on `oven/bun:1.5.0-slim`, either install `curl` or switch the healthcheck to `bun -e "fetch(...)"` (removing `curl` from the runtime attack surface).

### 3.3 Base Image Recommendation

- **Default recommendation for `webapp` and `worker`:** **`oven/bun:1.5.0-slim` (glibc)** — eliminates musl/glibc binary mismatches for `sharp` and `@next/swc`, avoids `x64-musl-baseline` (non-AVX2) CPU penalties, and avoids musl stack/DNS edge cases for a modest (~50–75 MB) base-image increase that is small relative to the full webapp/worker payload.
- **When `oven/bun:1.5.0-alpine` (musl) makes sense:** If minimal compressed image size / minimal OS package CVE surface is a hard requirement, Alpine is supported natively by Bun 1.5.0 provided all installs run inside Alpine, `tini` + `libc6-compat` + `libstdc++` are installed, `@img/sharp-linuxmusl-*` is verified with `verify-standalone.mjs --native`, and amd64 `-baseline` CPU overhead is benchmarked acceptable in `#2308`.
- **For AOT-compiled `db-seed` / `migration` images (if adopted):** Ship the compiled binary in a minimal runtime base (`alpine` + `ca-certificates libgcc libstdc++ tini` for musl binaries, or `debian:*-slim` / `oven/bun:distroless` for glibc binaries) without the Bun CLI toolchain.

---

## 4. `bun compile` (AOT) Binaries for `worker`, `migration`, and `db-seed`

### 4.1 How Bun 1.5.0 `bun compile` Works & General Constraints

- `bun compile <entry>` (shorthand for `bun build --compile --aot`) parses, type-checks, and compiles JS/TS and npm dependencies directly to native machine code at build time ([Bun 1.5 Blog Post](https://bun.com/blog/bun-1-5), [Bun Executables Docs](https://bun.com/docs/bundler/executables)).
- `--trim` (`compile: { trim: true }`) removes unused Bun/Node built-in APIs (down to ~20 MB for minimal tools). Inspect blockers with `bun check --aot --explain=trim <entry>` ([Bun Executables Docs](https://bun.com/docs/bundler/executables)).
- **Hard `--trim` / static-analysis blockers:** `eval`, `new Function`, `node:vm`, `Bun.plugin`, `bun:ffi`, native `.node` addons, computed-path `import(expr)`, and computed-path `new Worker(expr)`.
- **Virtual filesystem (`/$bunfs/`):** Compiled modules live inside `/$bunfs/`, not on disk. Files read via `node:fs` / `Bun.file()` relative to `import.meta.url` or `__dirname` are **not** auto-embedded unless explicitly passed via `--asset` or kept at an explicit external path on disk.
- **Untyped npm JS performance caveat:** Bun's docs note that untyped JS can run *slower* under AOT than JIT because AOT cannot dynamically speculate on hidden object shapes ([Bun Executables Docs](https://bun.com/docs/bundler/executables)).
- **Alpine/musl targets:** Supported via `--target=bun-linux-x64-musl` and `--target=bun-linux-arm64-musl`. Even musl-compiled Bun binaries dynamically require `libgcc` and `libstdc++` (plus `ca-certificates` for TLS) at runtime — they are **not** pure `FROM scratch` static binaries. Native `.node` addons cannot be cross-compiled via `--target`.

### 4.2 Library & Workload Compatibility Breakdown

| Concern | Actual Z8 Presence | AOT (`bun compile`) Behavior | Details & Primary Sources |
|---|---|---|---|
| **Dynamic `import()` in `worker.ts` & `cron/registry.ts`** | **72** `import(...)` calls across `apps/webapp/src/worker.ts` (16 one-off job branches) and `apps/webapp/src/lib/cron/registry.ts` | **Works** (bundled eagerly) | Every one of the 72 calls uses a static string literal (`await import("@/lib/...")`), which Bun's static analyzer resolves and packs into the binary ([Bun Executables Docs](https://bun.com/docs/bundler/executables)). Trade-off: increases binary size and pulls every transitive dependency of all 72 handlers into the AOT compilation unit. |
| **`pino` worker threads (`thread-stream`, `pino-opentelemetry-transport`)** | `apps/webapp/src/lib/logger.ts:18-23` (imported by `worker` and `db-seed`; `pino-opentelemetry-transport` is only in `webapp`, NOT in `docker/targets/worker/package.json` or `db-seed/package.json`) | **Breaks when transport is active** | `thread-stream` dynamically spawns `thread-stream/lib/worker.js` and resolves transport package names from `node_modules` at runtime — fails with `ModuleNotFound` inside `/$bunfs/` and blocks `--trim` unless worker entrypoints are explicitly bundled with `globalThis.__bundlerPathsOverrides` / `bun-plugin-pino` ([Bun Worker Compilation Docs](https://bun.com/docs/bundler/executables)). Note: if `OTEL_EXPORTER_OTLP_ENDPOINT` is unset in worker/db-seed, `logger.ts` uses synchronous stdout JSON with no worker thread. |
| **`bullmq` Lua scripts (`bullmq@^6.7.8`)** | `docker/targets/worker/package.json:25` (`apps/webapp/src/lib/queue.ts`, `worker.ts`) | **High risk / historically broken** | BullMQ dynamically discovers and loads internal `.lua` Redis scripts via `module.paths` / filesystem traversal (`module_script_loader`), which breaks inside `/$bunfs/` ([`oven-sh/bun#8086`](https://github.com/oven-sh/bun/issues/8086), [`taskforcesh/bullmq#2177`](https://github.com/taskforcesh/bullmq/issues/2177)). Must be empirically tested against Z8's `bullmq@6.7.8` in `#2308`. |
| **`sharp` (`sharp@^0.35.5`)** | `docker/targets/worker/package.json:49` | **Breaks single-binary self-containment & blocks `--trim`** | Loads platform `.node` N-API binary + `libvips-cpp.so` dynamically. Requires `--external sharp` (shipping `node_modules/@img` alongside the binary) or fragile asset extraction to writable `/tmp`, defeating single-binary packaging. |
| **`server-only` + `react-email`** | `docker/targets/worker/package.json:44,45,48` | **Needs build-time plugin** | Runtime `Bun.plugin` blocks `--trim`; must resolve `server-only` to empty via a `Bun.build` plugin while leaving `react` on its client build. |
| **Worker operational scripts & healthcheck** | `docker/targets/worker/include.txt:3-7` (5 maintenance scripts) + `deploy/k8s/worker.yaml:227-244` (`node -e` Redis ping) | **Architectural mismatch** | Replacing `Dockerfile.worker` with a single compiled `worker` binary removes the runtime needed for ad-hoc `kubectl exec` maintenance scripts and the `ioredis` liveness probe unless folded into CLI subcommands (e.g., `z8-worker healthcheck`, `z8-worker cli <cmd>`). |
| **`drizzle-kit` CLI & migrations** | `docker/targets/migration/package.json` + `apps/webapp/scripts/migrate-with-lock.js` + `boundary-migration-engine.js` + `drizzle-migrate-command.js` | **Default path works with path fix; `drizzle-kit` CLI path breaks** | **Repo finding:** By default, `migrate-with-lock.js:116-127` does **not** run `drizzle-kit` — it runs `runBoundaryAwareMigrations()` using `drizzle-orm/migrator`'s `readMigrationFiles({ migrationsFolder })` against `apps/webapp/drizzle/`. However: (1) `migrate-with-lock.js:88-90` resolves `../drizzle` via `fileURLToPath(import.meta.url)` — inside `/$bunfs/`, this will fail with `ENOENT` unless `DRIZZLE_MIGRATIONS_FOLDER=/app/drizzle` is set (or `drizzle/` is `--asset` embedded); (2) the `drizzle-migrate-command.js` fallback resolves `drizzle-kit` `package.json` from disk and spawns `process.execPath` on `bin.cjs --config ./drizzle.config.ts`, which **fundamentally breaks** in an AOT binary (where `process.execPath` is the compiled migration binary itself and `drizzle-kit` dynamically loads TS schema files). |
| **`@react-pdf/renderer` & `exceljs`** | **Not currently in `worker`, `migration`, or `db-seed` targets!** Imported only in `webapp` (`apps/webapp/src/lib/avv/`, `reports/exporters/`, `payroll-workspace/`, `pdf/pdf-fonts.ts`) | **Fragile / high risk if ever compiled** | `@react-pdf/renderer` loads TTF fonts from `${process.cwd()}/public/fonts/avv/*.ttf` (`apps/webapp/src/lib/pdf/pdf-fonts.ts:34-36`), relies on Yoga WASM and `fontkit`/`pako` (`pnpm-workspace.yaml:102` overrides `pako: 1.0.11` for internal `lib/zlib` paths), risking `/$bunfs/` `ENOENT` errors. `exceljs` uses heavy Node `stream`/`zlib`/`fs`/`unzipper` dynamic requires (and `uuid: 14.0.3` override) and untyped loops vulnerable to AOT slowdowns. Both stay inside Next.js standalone (`serverExternalPackages`) rather than `bun compile`. |

### 4.3 Per-Target Verdict for `bun compile`

1. **`db-seed` (`apps/webapp/src/db/seed/do-seed.ts`) — Strongest AOT Candidate:**
   - Only 10 dependencies (`docker/targets/db-seed/package.json`), zero dynamic `import()`s, zero `sharp`, zero `server-only`, zero `drizzle-kit`, and `do-seed.ts:1` already uses `#!/usr/bin/env bun`.
   - Verify in `#2308`: `next` transitive import tree-shaking (pulled via `@t3-oss/env-nextjs`/`@/db`), `pino` stdout-only logging when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset, `dotenv/config` vs `--compile-autoload-dotenv`, and `--trim` savings via `bun check --aot --explain=trim`.
2. **`migration` (`apps/webapp/scripts/migrate-with-lock.js`) — Good AOT Candidate (with minor refactor):**
   - Only 5 dependencies (`drizzle-kit`, `drizzle-orm`, `luxon`, `pg`, `temporal-polyfill`) — and `drizzle-kit` is not used by the default `runBoundaryAwareMigrations` path!
   - To AOT-compile cleanly: drop `drizzle-kit` from the compiled migration entry (keep `DRIZZLE_MIGRATE_COMMAND` as an optional shell escape hatch if ever needed), ship `/app/drizzle` alongside the binary with `DRIZZLE_MIGRATIONS_FOLDER=/app/drizzle` (or embed via `--asset`), and update `deploy/k8s/migration.yaml:36-38` (`command`) to invoke the compiled binary.
3. **`worker` (`apps/webapp/src/worker.ts`) — Do NOT AOT-compile in initial rollout; run interpreted on `oven/bun:1.5.0-slim` (or `alpine`):**
   - Blocked/degraded by `sharp` native `.node` + `libvips`, `bullmq` Lua script loading risk (`oven-sh/bun#8086`), `pino` worker transport incompatibility, `server-only` + `react-email` dual-condition handling, 5 ad-hoc operational scripts, and K8s `ioredis` liveness probe.
   - Running `bun --preload ./src/worker-preload.mjs src/worker.ts` inside `oven/bun:1.5.0-slim` already eliminates `tsx` (4.23.15), eliminates `node` + `pnpm` from the runtime stage, starts rapidly, and keeps `kubectl exec` scripts and `bun -e` liveness probes working cleanly. Revisit `bun compile` for `worker` only after verifying `bullmq@6.7.8` and deciding on `sharp` in worker.

---

## 5. Empirical Verification Checklist for Prototype Ticket `#2308`

Every item below cannot be settled from docs/source reading alone and **must be executed empirically in `#2308`** on Bun `1.5.0`:

| # | Area | Exact Probe / Command to Run in `#2308` | Pass Criterion |
|---|---|---|---|
| **V1** | **`cacheComponents` + `partialPrefetching` (`oven-sh/bun#39847`)** | Boot Z8 standalone `bun server.js` (with `process.on("unhandledRejection", ...)` logging/counting) and drive real requests + `pnpm --filter webapp run test:navigation` (`@next/playwright` instant nav tests). | Zero `NEXT_PRERENDER_INTERRUPTED` `unhandledRejection` leaks across hard load, soft nav, and partial-prefetched shells; instant-nav tests pass. |
| **V2** | **`next build` with `experimental.workerThreads: true` (`oven-sh/bun#28274`)** | Run `CI=true bun --bun next build` in `apps/webapp` (both `oven/bun:1.5.0-slim` and `1.5.0-alpine`) across all 3,000+ localized routes. | Clean build completion with zero N-API/SWC segfaults, memory within container limits, and reproducible `BUILD_ID`. |
| **V3** | **`patches/next@16.4.6.patch` + `ServerResponse` abort** | Migrate `patchedDependencies` to root `package.json`, run `bun install`, verify patch applied, and run `bun scripts/performance/next-stream-completion.test.mjs` (or equivalent harness under Bun 1.5.0). | All 6 `(CJS/ESM) × (complete / active-stream-abort / close-wait-abort)` cases settle with `serverStarted === 1`, `serverEnded === 1`, `serverBalance === 0`. |
| **V4** | **Standalone tracing & Sharp native check** | Adapt `docker/scripts/standalone-runtime-files.mjs` for Bun's `node_modules` linker, assemble `Dockerfile.webapp` on `oven/bun:1.5.0-slim` (and optionally `alpine`), run `bun /tmp/verify-standalone.mjs /app --native`. | All 10 `runtimePackages` + `@opentelemetry/sdk-logs` resolve within `/app`, Sharp encodes PNG natively, and container runs cleanly with K8s `readOnlyRootFilesystem: true` + UID `1001`. |
| **V5** | **OTel SDK + Pino OTLP transport + `SIGTERM`** | Run `bun server.js` with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing to a local OTLP collector; trigger HTTP + Postgres queries + errors, then send `SIGTERM`. | HTTP SERVER spans, `pg` query spans, Pino OTLP log records with populated `trace_id`/`span_id`, and `SetupPrivacySpanProcessor` redaction all arrive; clean exit `0` within grace period. |
| **V6** | **`fumadocs-mdx` `postinstall` in Node-less `oven/bun`** | Build `Dockerfile.docs` on `oven/bun:1.5.0-slim` (no `node` binary in image) and verify `.source/` generation + `bun --bun next build` + `bun --bun next start -p 3001`. | `fumadocs-mdx` runs without `node: not found`, docs build and serve `200 OK` on port `3001`. |
| **V7** | **Worker preload (`Bun.plugin`) parity** | Implement Bun preload (`onResolve` vs `onLoad` fallback) and run all 3 cases from `apps/webapp/src/worker-preload.test.ts` under `bun --preload`, plus start `src/worker.ts` and render a real `react-email` template. | Without preload: throws; with preload: static ESM `import`, dynamic `import()`, and CJS `createRequire()("server-only")` all pass; `React.useState` is a function; email renders cleanly. |
| **V8** | **ICU 79.1 & Timezone/Temporal parity** | Run `bun scripts/test-temporal-timezone-smoke.mjs` and Z8's date/time + i18n unit suites under Bun 1.5.0 with `TZ=UTC`. | Zero formatting or timezone-boundary regressions from Bun 1.5.0's ICU 79.1 upgrade. |
| **V9** | **Base image size & amd64 benchmark (`alpine` vs `slim`)** | Build and `docker image inspect` final `webapp` and `worker` images on `oven/bun:1.5.0-alpine` vs `oven/bun:1.5.0-slim`; benchmark startup + p95 SSR latency (checking `x64-musl-baseline` impact) and test custom `REDIS_CA_CERT` / `POSTGRES_SSL_CA_CERT`. | Concrete MB delta, p95 latency comparison, and verified TLS handshake with custom CA certs. |
| **V10** | **`bun compile` AOT probes (`db-seed`, `migration`, `worker`)** | Run `bun check --aot --explain=trim` and `bun compile --trim` (both glibc and `--target=bun-linux-x64-musl`) for `do-seed.ts`, `migrate-with-lock.js` (with `DRIZZLE_MIGRATIONS_FOLDER`), and `worker.ts` (specifically testing `bullmq@6.7.8` Lua script loading and `sharp`). | Measure binary size, trim report, startup time, and confirm `db-seed` + `migration` execute end-to-end against Postgres; confirm whether `bullmq@6.7.8` breaks or succeeds in `/$bunfs/`. |

---

## Primary Sources Cited

- **Bun 1.5.0 & Runtime Docs**
  - Bun 1.5 release announcement: https://bun.com/blog/bun-1-5
  - Bun `v1.5.0` GitHub release notes (Node 26.12.1 target, ICU 79.1, POSIX paths): https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0
  - Bun Single-File Executables & `bun compile` / `--trim` / `--aot` docs: https://bun.com/docs/bundler/executables
  - Bun Runtime Plugins (`Bun.plugin`, `--preload`, `onResolve`/`onLoad`): https://bun.com/docs/runtime/plugins
  - Bun `bunfig.toml` configuration (`preload`): https://bun.com/docs/runtime/bunfig
  - Bun Node.js compatibility reference: https://bun.com/docs/runtime/nodejs-compat
  - Bun Lifecycle scripts & `trustedDependencies`: https://bun.com/docs/pm/lifecycle
  - Bun `bun patch` & root `patchedDependencies`: https://bun.com/docs/pm/cli/patch
  - Bun Environment variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `NODE_USE_SYSTEM_CA`): https://bun.com/docs/runtime/env-vars
  - Bun Next.js ecosystem guide (`bun --bun`): https://bun.com/guides/ecosystem/nextjs
  - Official `oven/bun` Dockerfiles (`alpine`, `debian-slim`, `distroless`): https://github.com/oven-sh/bun/tree/main/dockerhub (specifically `dockerhub/alpine/Dockerfile` and `dockerhub/debian-slim/Dockerfile`)
- **Upstream GitHub Issues (Primary Bug Trackers)**
  - `oven-sh/bun#26508` — Bun does not correctly support Next.js 16 Cache Components: https://github.com/oven-sh/bun/issues/26508
  - `oven-sh/bun#36859` — Timers: reschedule timer when `_idleStart` is written (resolved): https://github.com/oven-sh/bun/issues/36859
  - `oven-sh/bun#39847` — Next.js 16 `cacheComponents` + `partialPrefetching` `unhandledRejection` (`NEXT_PRERENDER_INTERRUPTED`) leak under `bun server.js`: https://github.com/oven-sh/bun/issues/39847
  - `oven-sh/bun#28274` — Next.js 16 build crash (`napi_release_threadsafe_function` / worker thread teardown): https://github.com/oven-sh/bun/issues/28274
  - `oven-sh/bun#15964` — `node:worker_threads` compatibility umbrella: https://github.com/oven-sh/bun/issues/15964
  - `oven-sh/bun#27369` — Bun does not support `module.registerHooks`: https://github.com/oven-sh/bun/issues/27369
  - `oven-sh/bun#41168` — `node:module.register` / ESM loader hooks not implemented: https://github.com/oven-sh/bun/issues/41168
  - `oven-sh/bun#28976`, `#28636`, `#25632` — `node:http` `ServerResponse` `close`/abort/`ReadableStream.cancel`/`writableFinished` edge cases: https://github.com/oven-sh/bun/issues/28976, https://github.com/oven-sh/bun/issues/28636, https://github.com/oven-sh/bun/issues/25632
  - `oven-sh/bun#8086` & `taskforcesh/bullmq#2177` — BullMQ Lua script loading under `bun build --compile` / `$bunfs`: https://github.com/oven-sh/bun/issues/8086, https://github.com/taskforcesh/bullmq/issues/2177
- **Ecosystem Primary Docs**
  - Sharp Linux glibc vs musl installation docs: https://sharp.pixelplumbing.com/install
  - Fumadocs MDX docs (`postinstall` & v16 Macro API / Bun preload): https://fumadocs.dev
- **Z8 Repository Files Inspected**
  - `docs/refs/bun-adoption.md`
  - `apps/webapp/src/worker-preload.mjs` & `apps/webapp/src/worker-preload.test.ts`
  - `apps/webapp/src/worker.ts` & `apps/webapp/src/lib/cron/registry.ts`
  - `apps/webapp/next.config.ts` & `patches/next@16.4.6.patch`
  - `apps/webapp/src/lib/logger.ts`, `apps/webapp/src/instrumentation.ts`, `apps/webapp/src/instrumentation.node.ts`
  - `apps/webapp/scripts/migrate-with-lock.js`, `apps/webapp/scripts/boundary-migration-engine.js`, `apps/webapp/scripts/drizzle-migrate-command.js`, `apps/webapp/drizzle.config.ts`
  - `apps/webapp/src/db/seed/do-seed.ts` & `apps/webapp/src/db/seed/index.ts`
  - `apps/webapp/src/lib/pdf/pdf-fonts.ts`
  - `apps/docs/package.json` & `apps/docs/next.config.mjs`
  - `pnpm-workspace.yaml`, `package.json`, `apps/webapp/package.json`
  - `scripts/performance/next-stream-completion.test.mjs`
  - `docker/Dockerfile.{webapp,worker,migration,db-seed,docs,marketing}`
  - `docker/scripts/{standalone-runtime-files.mjs,verify-standalone.mjs,prepare-target-runtime.mjs}`
  - `docker/targets/{worker,migration,db-seed}/{package.json,include.txt}`
  - `deploy/k8s/{webapp.yaml,worker.yaml,migration.yaml,db-seed.yaml}`
