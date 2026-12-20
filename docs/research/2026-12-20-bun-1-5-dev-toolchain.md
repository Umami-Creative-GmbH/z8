# Bun 1.5 Dev Toolchain Parity with Z8

**Date:** 2026-12-20  
**Issue:** [Umami-Creative-GmbH/z8#2305](https://github.com/Umami-Creative-GmbH/z8/issues/2305)  
**Scope:** Primary-source parity and migration-effort assessment of Bun `1.5.0`'s built-in developer toolchain (`bun test`, `bun lint`, `bun fmt`, `bun check`) against Z8's current tooling (`vitest@5.1.1`, `node:test`, `oxlint@1.94.0`, `oxfmt@0.79.0`, `react-doctor@0.9.23`, `typescript@7.0.2`).  
**Baseline reference:** `docs/refs/bun-adoption.md` (prior assessment on Bun `1.4.4`, Node `26.13.0`, pnpm `12.21.0`).  
**Verification boundary:** Primary-source documentation and static codebase audit only (local workstation binary is Bun `1.4.5`; no live Bun `1.5.0` execution benchmark was run).

---

## Executive Summary

| Z8 Current Tool | Bun 1.5.0 Built-in | Parity Verdict | Can Uninstall Current Tool? | Migration Effort | Recommended Posture |
| --- | --- | --- | --- | --- | --- |
| `vitest@5.1.1` (3,205 active files) | `bun test` | **Partial (high friction)** | **No** (without config + preload + alias rewrite and V8 coverage drop) | **High** | **Defer** until Bun runtime adoption matures; pilot unit subset only after Bun 1.5 upgrade |
| `node:test` (60 files) | `bun test` (`node:test` compat) | **Partial (hard V8 blockers)** | **No** (4 V8/zlib perf suites + 24 `process.execPath` suites) | **Medium–High** | **Keep `node --test`** for performance/V8 evidence; non-V8 suites are portable if desired |
| `oxlint@1.94.0` + `react-doctor@0.9.23` | `bun lint` | **High for CLI; no LSP; no `react-doctor`** | **No** (`oxc.oxc-vscode` needs `--lsp`; `react-doctor` bundles own `oxlint@1.81.0`) | **Low (CLI only)** | **Optional CI swap only**; retain `oxlint` for VS Code LSP and retain `react-doctor` |
| `oxfmt@0.79.0` | `bun fmt` | **High schema; version drift (`0.72` vs `0.79`); no LSP** | **No** (VS Code LSP + `generate-catalog-metadata.ts` direct binary call) | **Low–Medium** | **Keep `oxfmt@0.79.0`** until `bun fmt` catches up to `>=0.79` or editor LSP story closes |
| `typescript@7.0.2` (`tsc`) | `bun check` | **Very high (TS 7.1 `tsgo` port; no LSP/emit)** | **No** (`.vscode/settings.json` `typescript.tsdk` + Next.js IDE plugin) | **Very Low** | **Best early candidate** — pilot side-by-side in CI/local scripts against all 4 `tsconfig.*.json` files |

---

## Live Z8 Inventory vs. Issue Prompt Baseline

Auditing the live workspace (`2026-12-20`) shows significant test-suite growth compared to the earlier figures cited in #2305:

| Metric | Cited in #2305 | Live Repo Count | Source in Repo |
| --- | --- | --- | --- |
| Webapp Vitest files (total) | 2,689 | **3,191** (2,427 unit + 764 `*.integration.test.ts`) | `apps/webapp/src/**/*.test.{ts,tsx}` |
| Desktop Vitest files | — | **14** (`environment: "jsdom"`) | `apps/desktop/tests/**/*.test.{ts,tsx}`, `apps/desktop/vitest.config.ts` |
| Total active Vitest files | — | **3,205** (2,666 explicit `"vitest"` imports; **539 globals-only**) | `apps/webapp/src`, `apps/desktop/tests` |
| Per-file `@vitest-environment jsdom` | 46 | **653** (**651** unit + **2** integration) | `apps/webapp/src/**/*.test.{ts,tsx}` |
| Files importing `node:test` | 55 | **60** (`.github/scripts`: 5, `docker/scripts`: 3, `scripts/`: 50 `.mjs`, `apps/desktop/scripts`: 1, `apps/mobile/shell-config.test.ts`: 1) | Root `package.json`, `apps/mobile/package.json`, `apps/desktop/package.json` |
| Archived/design test files (excluded by Vitest) | — | **102** (under `docs/design/rollout-1692/`) | `docs/design/rollout-1692/**` |
| `vi.mock(` usage | — | **1,367 files** (6,573 calls) | `apps/webapp/src`, `apps/desktop/tests` |
| `vi.hoisted(` usage | — | **981 files** (1,179 calls) | `apps/webapp/src`, `apps/desktop/tests` |
| `importOriginal` / `vi.importActual` | — | **302 files** (`vi.importActual`: 26 calls) | `apps/webapp/src`, `apps/desktop/tests` |
| Fake timers (`useFakeTimers` / `setSystemTime`) | — | **107 files** (161 / 136 calls; `advanceTimersByTimeAsync`: 94; `runAllTimersAsync`: 36; `getTimerCount`: 10; `isFakeTimers`: 2) | `apps/webapp/src`, `apps/desktop/tests` |
| `vi.setConfig` usage | — | **329 calls** (including `testTimeout` and `hookTimeout`) | `apps/webapp/src`, `apps/desktop/tests` |
| `vi.stubGlobal` / `vi.stubEnv` / `vi.resetModules` / `vi.doMock` / `vi.doUnmock` | — | **161 files** (`stubGlobal`: 329, `stubEnv`: 81, `doMock`: 73, `resetModules`: 43, `doUnmock`: 34, `waitFor`: 85) | `apps/webapp/src`, `apps/desktop/tests` |
| File snapshots (`toMatchFileSnapshot`) | — | **2 files** (`rules.test.ts`, `openapi.test.ts`) | `apps/webapp/package.json` (`public-api:openapi`) |
| `next-intl` importing files | — | **153 files** | `apps/webapp/src/**/*.ts(x)` |
| Inline lint / format suppressions | — | **90** `oxlint-disable`/`eslint-disable` lines; **3** `oxfmt-ignore` lines | `apps/webapp/src`, `apps/marketing/src` |

---

## 1. `bun test` vs. `vitest@5.1.1` & `node:test`

### 1.1 Vitest Compatibility Matrix (Bun 1.5.0)

Bun `1.5.0` (released 2026-12-18; [Bun v1.5 blog](https://bun.com/blog/bun-v1.5)) expands `bun test` so imports from `"vitest"` resolve natively to Bun's built-in test runner ([Bun Test docs](https://bun.com/docs/test), [Mocks](https://bun.com/docs/test/mocks), [DOM testing](https://bun.com/docs/test/dom), [Configuration](https://bun.com/docs/test/configuration)). However, `bun test` is **not** a Vite/Vitest config runner.

| Z8 Requirement (Repo Evidence) | Bun 1.5.0 Support | Parity & Migration Details |
| --- | --- | --- |
| **Vitest `projects` (`unit` vs `integration`)** (`apps/webapp/vitest.config.ts:24-58`) | **Not supported** | `bun test` **ignores `vitest.config.ts` and `vite.config.ts`**; `vitest/config` and `vitest/node` are unsupported ([Bun Test Configuration](https://bun.com/docs/test/configuration)). Must split into separate `bunfig.toml` files (or CLI flags): unit uses `pathIgnorePatterns = ["**/*.integration.test.ts"]`, `--preload ./src/test/unit-setup.ts`, `--timeout 20000`, `--parallel`, and env `Z8_TEST_PROJECT=unit`; integration uses explicit glob/filter, `--preload ./src/test/integration-setup.ts`, env `Z8_TEST_PROJECT=integration`, `TZ=UTC`, `PGOPTIONS="-c statement_timeout=15000 -c timezone=UTC"`. |
| **`fileParallelism: false` for PostgreSQL integration** (`apps/webapp/vitest.config.ts:47`) | **Supported via default mode** | Without `--parallel`, `bun test` executes test files sequentially in one process ([Bun Test Configuration](https://bun.com/docs/test/configuration)). **Caveat:** Sequential mode defaults to a shared global object/module registry unless `--isolate` is explicitly passed. |
| **`globals: true` (539 globals-only test files)** (`apps/webapp/vitest.config.ts:9`) | **Supported** | Set `globals = "vitest"` in `[test]` of `bunfig.toml` ([Bun Test Configuration](https://bun.com/docs/test/configuration)). **Caveat:** Auxiliary Vitest globals `assert` and `chai` are not injected automatically into `globalThis`. |
| **Per-file `@vitest-environment jsdom` (653 files: 651 unit + 2 integration)** + desktop `environment: "jsdom"` (`apps/desktop/vitest.config.ts:3`) | **Supported with caveat** | Bun 1.5 honors `// @vitest-environment jsdom` (and `/* @vitest-environment jsdom */` and `@vitest-environment-options`) with `jsdom` installed, and `environment = "jsdom"` in `bunfig.toml` ([Bun DOM Testing](https://bun.com/docs/test/dom)). **Caveat:** Two integration suites (`apps/webapp/src/components/settings/work-policy/work-policy-dialog-rename.integration.test.ts` and `apps/webapp/src/lib/auth/organization-joining.integration.test.ts`) use `/* @vitest-environment jsdom */` inside the sequential `integration` suite alongside 762 Node integration files; per-file DOM isolation without `--parallel` requires verifying `--isolate` interaction with `integration-setup.ts`. |
| **`vi.hoisted` (981 files, 1,179 calls)** (`apps/webapp/src/test/unit-setup.ts:5`) | **Supported** | Top-level `vi.hoisted()`, `vi.mock()`, and `vi.unmock()` are automatically hoisted above imports ([Bun Mocks](https://bun.com/docs/test/mocks)). |
| **`vi.mock("temporal-polyfill", async (importOriginal) => ...)` + fake timers** (`apps/webapp/src/test/unit-setup.ts:5-29`, `src/test/temporal-test-clock.ts`) | **Documented, high-risk to verify** | Bun 1.5 supports `vi.mock(specifier, async (importOriginal) => ...)` (evaluating the original module first), `vi.useFakeTimers()`, `vi.useRealTimers()`, `vi.setSystemTime()`, `vi.isFakeTimers()`, `vi.advanceTimersByTimeAsync()` (94 calls), `vi.runAllTimersAsync()` (36 calls), and `vi.getTimerCount()` (10 calls) ([Bun Mocks](https://bun.com/docs/test/mocks)). **Caveat:** `unit-setup.ts` combines `vi.hoisted(() => Date)`, `vi.mock("temporal-polyfill", async (importOriginal) => ...)`, top-level `await import("temporal-polyfill")`, and `Date !== realDate` detection inside a preload file; this exact preload + isolation + fake-Date interaction must be empirically verified on Bun 1.5. |
| **`vi.mock("@/db", ...)` in `integration-setup.ts`** (`apps/webapp/src/test/integration-setup.ts:9`) & 1,367 `vi.mock` files | **Supported with preload nuance** | Preload mocks apply across all files; per-file `vi.mock()` is scoped to that file's imports and cleaned up at file end ([Bun Mocks](https://bun.com/docs/test/mocks)). `vi.doMock`, `vi.doUnmock`, `vi.resetModules`, `vi.importActual`, `vi.stubEnv`, `vi.stubGlobal`, `vi.waitFor`, and `vi.setConfig` are all documented in Bun 1.5. **Caveat:** Verify `vi.setConfig({ hookTimeout: 60_000 })` (used in `personal-details-deciders.integration.test.ts:77`) and `integration-database.ts` pool cleanup under `--isolate`. |
| **Path aliases (`@/data/licenses.json` -> `./src/test/licenses.ts`, `server-only` -> `./src/test/server-only.ts`, `@`, `@/db`, `@/lib`)** (`apps/webapp/vitest.config.ts:16-22`) | **Partial — requires `Bun.plugin`** | Bun resolves `tsconfig.json` `paths` (`@/*` -> `./src/*`) natively, covering `@`, `@/db`, and `@/lib` ([Bun Test Configuration](https://bun.com/docs/test/configuration)). It **does not** read `vitest.config.ts` `alias`. Both `server-only` (a bare package that throws outside RSC) and `@/data/licenses.json` (gitignored, absent in clean checkouts) **will break** unless intercepted by a `Bun.plugin` registered in `--preload`. |
| **`server.deps.inline: ["next-intl"]`** (`apps/webapp/vitest.config.ts:34`; 153 importing files) | **No equivalent flag (likely unneeded, verify on Windows)** | This is a Vite/Vitest workaround so Vite resolves `next-intl`'s extensionless `next/navigation` imports on Windows. Bun's native module resolver handles extensionless subpath resolution directly, but `next-intl@4.15.3` + `next@16.4.6` must be smoke-tested on Windows under Bun 1.5. |
| **`toMatchFileSnapshot`** (`rules.test.ts:10`, `openapi.test.ts:20`, `apps/webapp/package.json:13`) | **Supported** | Bun 1.5 natively implements `toMatchFileSnapshot(filepath)` and `--update-snapshots` (strings compared as-is; non-strings formatted with Vitest `pretty-format`) ([Bun Test docs](https://bun.com/docs/test)). |
| **V8 coverage (`@vitest/coverage-v8`)** (`apps/webapp/package.json:19`) | **Not V8 (JSC replacement)** | Bun runs JavaScriptCore (JSC), not V8; `node:v8` `takeCoverage`/`stopCoverage` are absent ([Bun Node.js Compat](https://bun.com/docs/runtime/nodejs-compat)). `bun test --coverage` emits JSC bytecode coverage with `text` and `lcov` reporters (`coverageReporter = ["text", "lcov"]`, `coveragePathIgnorePatterns`) ([Bun Coverage](https://bun.com/docs/test/coverage)). Not currently gated in CI (`tests.yml` does not run `--coverage`), so impact is limited to local `pnpm --filter webapp test:coverage`. |
| **4-shard CI execution & transform cache** (`.github/workflows/tests.yml:133-155`) | **Supported (simplifies CI)** | `bun test --shard=${{ matrix.shard }}/4 --parallel` (plus optional `--timings` duration balancing) matches 4-shard CI execution ([Bun Test Configuration](https://bun.com/docs/test/configuration)). Vitest's `--fsModuleCache` and GitHub Actions cache restore/save steps in `tests.yml` and `work-records-integration.yml` are unnecessary under Bun. |
| **Bun 1.5 async assertion breaking change** | **Migration risk** | Bun 1.5 requires explicit `await` on async assertions (`.resolves`, `.rejects`, async `toThrow()`); in Vitest-compat mode matchers return promises ([Bun v1.5 blog](https://bun.com/blog/bun-v1.5)). All 3,205 files must be audited/run to catch unawaited assertions. |
| **`vitest` `inject()` / `provide()`** | **Unsupported** | `inject()` always returns `undefined` in Bun. (Not currently used in Z8's `vitest.config.ts`.) |

### 1.2 `node:test` Compatibility (60 Files)

According to [Bun's Node.js compatibility documentation](https://bun.com/docs/runtime/nodejs-compat), `node:test` is **partially implemented**:

- **Supported under `bun test`:** `test()`, `describe()`, subtests (`t.test()` — used in `ingress-browser.test.mjs` and `multi-instance-observation.test.mjs`), lifecycle hooks (`before`, `after`, `beforeEach`, `afterEach`, `t.after()` — used in `cache-mounts.test.mjs`, `verify-standalone.test.mjs`, `verify-maintenance-workflows.test.mjs`), `t.assert`, `t.plan`, `t.waitFor`, and `t.mock` (function/method/getter/setter/property mocks and `t.mock.timers` — used in `run-baseline.test.mjs` and `primary-context-cleanup.test.mjs`).
- **Unsupported in Bun:**
  - `bun --test` CLI mode (must invoke `bun test <files>`, not `node --test`; already noted in `docs/refs/bun-adoption.md:72-76`).
  - `node:test/reporters`, `mock.module()`, `t.runOnly()`, test-level signal aborts, `test.only()` filtering, parallel subtests (`concurrency` runs serially), and most `node:test` `run()` options (`ERR_NOT_IMPLEMENTED`).
- **Hard Z8 Runtime Blockers (unrelated to `node:test` API):**
  1. **V8 / Node zlib performance evidence (4 files):** `scripts/performance/browser-control-collector.test.mjs`, `scripts/performance/control-cancellation-evidence.test.mjs`, `scripts/performance/mixed-load-probe.test.mjs`, and `scripts/performance/native-known-extra-control.test.mjs` import `scripts/performance/mixed-technical-gzip.mjs`, which enforces specific Node/zlib versions and V8 GC flags (`v8.setFlagsFromString("--expose_gc")`) and intentionally rejects Bun (`docs/refs/bun-adoption.md:67-70`).
  2. **`process.execPath` child-process assumptions (24 files):** 24 of the 60 `node:test` suites (including `docker/scripts/prepare-target-runtime.test.mjs`, `scripts/performance/collector*.test.mjs`, `scripts/performance/absence-indexes.test.mjs`) spawn child processes using `process.execPath`. Running them under `bun test` silently switches child execution from Node to Bun, which requires certifying every spawned script on Bun (including any preload/V8 assumptions).
- **Portable subset:** Non-V8 suites (`.github/scripts/*.test.mjs`, `docker/scripts/cache-mounts.test.mjs`, `docker/scripts/verify-standalone.test.mjs`, `apps/desktop/scripts/backdrop-accessibility.test.mjs`, `apps/mobile/shell-config.test.ts`) use standard `node:test` + `node:assert/strict` and are low-friction to run under `bun test` if desired, but keeping `node --test` preserves parity with the performance suite until Node is retired.

---

## 2. `bun lint` & `bun fmt` vs. `oxlint@1.94.0`, `oxfmt@0.79.0` & `react-doctor`

### 2.1 `bun lint` vs. `oxlint@1.94.0`

`bun lint` is Oxc-powered and ships 1,000+ built-in native rules ([Bun Lint docs](https://bun.com/docs/lint), [Bun v1.5 blog](https://bun.com/blog/bun-v1.5)).

- **Rule & Config Parity with `.oxlintrc.json`:**
  - **Plugins:** Z8 enables `"plugins": ["eslint", "typescript", "unicorn", "oxc", "react", "jsx-a11y", "nextjs"]` (`.oxlintrc.json:3`). Bun's built-in rule set covers all seven ecosystems (ESLint ~218, TypeScript ~137, Unicorn ~138, React ~135, jsx-a11y ~36, Next.js ~21, plus Oxc core rules) and natively reads `.oxlintrc.json` ([Bun Lint docs](https://bun.com/docs/lint)).
  - **Categories & Rules:** Supports `"categories": { "correctness": "error" }`, per-rule severity overrides and option tuples (e.g., `eslint/no-unused-vars: ["warn", { "args": "all", "argsIgnorePattern": "^_" }]`), `ignorePatterns`, and `--fix`.
  - **Inline Suppressions:** Honors both `// oxlint-disable-next-line` and `// eslint-disable-next-line` (90 occurrences across `apps/webapp/src` and `apps/marketing/src`).
  - **Diagnostics:** `bun lint --doctor` audits how Bun interprets `.oxlintrc.json` without modifying files.
- **Documented Gaps & Z8 Caveats:**
  1. **No `--lsp` (Language Server):** Bun's official Oxlint migration guide explicitly documents that `--lsp` is **not supported** — projects using the OXC VS Code extension must keep `oxlint` installed ([Bun Lint docs](https://bun.com/docs/lint)). Z8's `.vscode/settings.json:29-31` sets `"editor.codeActionsOnSave": { "source.fixAll.oxc": "explicit" }`.
  2. **Script-name collision:** Bun's docs warn that running `bun lint` delegates to a `package.json` script named `"lint"` if present. Z8 defines `"lint"` in root `package.json:63`, `apps/webapp/package.json:44`, and `apps/marketing/package.json:10` — calling `bun lint` inside `"lint": "bun lint ..."` requires care (or explicit invocation/renaming) to avoid recursion.
  3. **Sub-package config path (`-c ../../.oxlintrc.json`):** `apps/webapp/package.json:44` and `apps/marketing/package.json:10` pass `-c ../../.oxlintrc.json`; verify whether `bun lint -c` accepts JSON config paths or relies on ancestor `.oxlintrc.json` auto-discovery.
  4. **Minor intentional differences vs. `oxlint`:** No built-in `jsdoc/*` or `vue/*` rules (not enabled in Z8); rule option regexes use JavaScript regex instead of Rust's `regex` crate; unknown rules exit with code `2` after running valid rules unless `--allow-unsupported` is passed.
  5. **Baseline delta check required:** Z8 currently carries migration lint debt (`docs/refs/bun-adoption.md:20-23`: 90 lint errors, 229 warnings at Oxlint `1.94.0` adoption, and `.github/workflows/code-quality.yml` is `workflow_dispatch`-only). Run `bun lint --doctor` and compare diagnostic counts against `oxlint@1.94.0` before swapping CI.

### 2.2 `bun fmt` vs. `oxfmt@0.79.0`

`bun fmt` natively reads `.oxfmtrc.json`, `.oxfmtrc.jsonc`, and `oxfmt.config.ts` ([Bun Fmt docs](https://bun.com/docs/fmt)).

- **Config & Option Parity with `.oxfmtrc.json`:**
  - Every option in Z8's `.oxfmtrc.json` (`useTabs: true`, `printWidth: 100`, `semi: true`, `singleQuote: false`, `sortPackageJson: false`, `ignorePatterns`) is supported natively, along with `// oxfmt-ignore` (3 occurrences in `apps/webapp/src`), `bun fmt --check`, `bun fmt --stdin-filepath`, and `bun fmt --doctor`.
- **Three Concrete Blockers Against Removing `oxfmt@0.79.0` Today:**
  1. **Formatter Version Pin Drift (`oxfmt 0.72` vs. Z8's `oxfmt@0.79.0`):** Bun 1.5's official Oxfmt migration documentation explicitly states that `bun fmt` matches **`oxfmt 0.72`** output regardless of which `oxfmt` version is installed ([Bun Fmt docs](https://bun.com/docs/fmt)). Z8 already runs **`oxfmt@0.79.0`** (7 minor versions ahead). Mixing `oxc.oxc-vscode` (0.79.0) in the editor with `bun fmt --check` (0.72) in CI risks formatting drift.
  2. **No `--lsp` (Language Server):** `bun fmt` has **no language server** (`--lsp` and `--migrate` are unsupported) ([Bun Fmt docs](https://bun.com/docs/fmt)). Z8's `.vscode/settings.json:2-24` sets `"editor.defaultFormatter": "oxc.oxc-vscode"` with `"editor.formatOnSave": true` across JS/TS/JSX/TSX/JSON/JSONC/CSS/GraphQL. Removing `oxfmt` breaks VS Code format-on-save.
  3. **Direct Binary Coupling in i18n Codegen (`apps/webapp/scripts/generate-catalog-metadata.ts:81-91`):** Z8's `i18n:metadata` script (which runs before `dev`, `build`, `test`, `test:watch`, and `test:coverage`) explicitly resolves `oxfmt/package.json` via Node `createRequire` and executes `../bin/oxfmt --config ../../.oxfmtrc.json --stdin-filepath ...`. Uninstalling `oxfmt` breaks all five commands unless `generate-catalog-metadata.ts` is rewritten to invoke `bun fmt --stdin-filepath` and verified for byte-identical catalog hashes.

### 2.3 Interaction with `react-doctor` (`doctor.config.ts`)

- **Orthogonal and Self-Contained:** Per `pnpm-lock.yaml:19699-19714`, `react-doctor@0.9.23` bundles its own private dependencies (`oxlint@1.81.0`, `oxlint-plugin-react-doctor@0.9.23`, `eslint-plugin-react-hooks@7.1.1`, `oxc-parser@0.148.0`, `oxc-resolver@11.24.2`). In CI, `.github/workflows/react-doctor.yml:42` runs `millionco/react-doctor@v2` as a blocking release gate on `apps/webapp` independently of Z8's `oxlint` CLI.
- **Cannot Be Replaced by `bun lint`:** Z8's 519-line `doctor.config.ts` curates overrides for `react-doctor/*` custom rules (`async-await-in-loop`, `server-sequential-independent-await`, `async-parallel`, `duplicate-jsx-subtree`, `query-mutation-missing-invalidation`, `prefer-dynamic-import`, `no-prevent-default`, `no-derived-useState`, `no-json-parse-stringify-clone`, `supabase-rls-policy-risk`), `supplyChain.minScore: 0.46`, and `serverAuthFunctionNames`. None of these rules ship in `bun lint`.
- **Conclusion:** Adopting or deferring `bun lint` has **zero impact** on `react-doctor`, and `react-doctor` remains mandatory regardless.

---

## 3. `bun check` vs. `typescript@7.0.2` (`tsc`)

### 3.1 Architecture & Speed vs. TS 7 Native Compiler

- **Under the Hood:** `bun check` is a built-in, multi-core Rust port of `typescript-go` (`tsgo`) targeting TypeScript 7.1 semantics and passing 100% of TypeScript's conformance test suite ([Bun Check docs](https://bun.com/docs/runtime/check), [Bun v1.5 blog](https://bun.com/blog/bun-v1.5)).
- **Speed Expectation on Z8:** Bun benchmarks `bun check` at up to **3.5×–3.7× faster than `tsc 7.1`** (and up to 15× faster on project-reference builds via `bun check -b`) ([Bun v1.5 blog](https://bun.com/blog/bun-v1.5)). Because Z8 is **already on `typescript@7.0.2`** (TS 7 native Go compiler, not legacy JS `tsc 5.x`), real-world gains on `.github/workflows/typecheck.yml` will be meaningful but bounded by:
  1. `next typegen` still runs first as a Node/Next step (`apps/webapp/package.json:22`).
  2. Cold-start vs. multi-core checking speed on `tsconfig.typecheck.json` (~thousands of TS/TSX files + Effect/Drizzle/Zod v4 types) must be benchmarked directly on Z8 rather than extrapolated from synthetic benchmarks.

### 3.2 Parity Across Z8's Typecheck Configurations

| Config File | Current Command | `bun check` Equivalent | Specific Parity Notes |
| --- | --- | --- | --- |
| `apps/webapp/tsconfig.typecheck.json` | `next typegen && tsc --project tsconfig.typecheck.json --noEmit --incremental false` | `next typegen && bun check -p tsconfig.typecheck.json` | Supports `-p`, `extends`, multi-entry fallback `paths` (`["./src/data/licenses.json", "./src/test/licenses-fallback.json"]`), and `.next/types/**/*.ts`. `bun check` never emits and performs full non-incremental checks by default unless `--incremental` / `-i` is passed ([Bun Check docs](https://bun.com/docs/runtime/check)). **Watch out for TS 7.1 `types` default:** base `apps/webapp/tsconfig.json` omits `"types"`, whereas TS 7 defaults `"types"` to `[]` unless explicitly set — verify global ambient types (`node`, etc.) don't produce new errors. |
| `apps/webapp/tsconfig.workflow-contracts.json` | `tsc --project tsconfig.workflow-contracts.json --noEmit --incremental false` | `bun check -p tsconfig.workflow-contracts.json` | Explicit `"types": ["node"]`; checks 5 files including `src/lib/approvals/workflow/contracts.typecheck.ts` with `Equal<L, R>` conditional-type assertions and 9 `@ts-expect-error` directives. Smoke-test to confirm all 9 `@ts-expect-error` assertions trigger identically. |
| `apps/webapp/tsconfig.smoke.json` | `tsc --project tsconfig.smoke.json --noEmit --incremental false` | `bun check -p tsconfig.smoke.json` | Explicit `allowJs: false`, `types: ["node"]`, 1 file (`scripts/smoke-bullmq-v6.ts`). Trivial parity. |
| `apps/webapp/tsconfig.instant-navigation.json` | `tsc --project tsconfig.instant-navigation.json --noEmit` | `bun check -p tsconfig.instant-navigation.json` | Explicit `types: ["node"]`, checks `playwright.instant.config.ts` and `e2e/instant-navigation/**/*.ts`. Trivial parity. |
| `apps/desktop` & `apps/mobile` | `tsc && vite build` / `tsc --noEmit` | `bun check` (no-emit typecheck) | `apps/desktop/package.json:7` runs `tsc && vite build` (also `noEmit` via tsconfig); `apps/mobile/package.json:19` runs `tsc --noEmit`. |

### 3.3 Why `typescript` Still Cannot Be Uninstalled

1. **No Language Server (LSP):** `bun check` does not provide an IDE language server ([Bun Check docs](https://bun.com/docs/runtime/check)). `.vscode/settings.json:25` pins `"typescript.tsdk": "node_modules/typescript/lib"`, and `apps/webapp/tsconfig.json:15-19` relies on the Next.js TypeScript IDE plugin (`"plugins": [{ "name": "next" }]`).
2. **Version Alignment Risk (TS 7.1 vs. `typescript@7.0.2`):** Bun's docs explicitly recommend keeping the installed `typescript` package aligned with Bun's target TypeScript version so CI (`bun check`) and VS Code (`typescript.tsdk`) do not disagree on diagnostics ([Bun Check docs](https://bun.com/docs/runtime/check)).
3. **No Declaration/JS Emit:** `bun check` never writes `.js` or `.d.ts` files (`bun build --dts` is separate) and does not replace `next typegen`.

---

## 4. Open Fog & Verification Required Before Decision Tickets

Before committing to any toolchain migration in downstream tickets, run four cheap empirical spikes once Bun `1.5.0` is installed in a dev/CI sandbox:

1. **`bun check` parity & timing spike (lowest risk, fastest signal):** Run `next typegen` then `bun check -p` on all 4 `apps/webapp/tsconfig.*.json` configs and diff exit codes, diagnostics, and wall-clock time against `typescript@7.0.2` (specifically checking the omitted `"types"` field in `tsconfig.typecheck.json`, fallback `paths` for absent `src/data/licenses.json`, and all 9 `@ts-expect-error` assertions in `contracts.typecheck.ts`).
2. **`bun lint --doctor` & `bun fmt --doctor` diff spike:** Run both against `apps/webapp/src` and `apps/marketing/src` to quantify any diagnostic delta vs. `oxlint@1.94.0` and any formatting drift caused by `bun fmt`'s `oxfmt 0.72` pin vs. Z8's `oxfmt@0.79.0`.
3. **`bun test` Vitest pilot spike:** Test a representative slice of `apps/webapp/src` (including a `Bun.plugin` preload stub for `server-only` and `@/data/licenses.json`, `unit-setup.ts` with `temporal-polyfill` + fake timers, a `next-intl` test on Windows, a `@vitest-environment jsdom` test, a `toMatchFileSnapshot` test, and `vi.setConfig({ hookTimeout })`) to uncover unawaited async assertions (Bun 1.5 breaking change) and preload/isolation edge cases.
4. **Editor LSP decision:** Decide whether Z8 is willing to keep `oxlint`, `oxfmt`, and `typescript` in `devDependencies` strictly for VS Code LSP while switching CI/CLI to Bun, or whether dual-tool version drift (`oxfmt 0.72` vs `0.79`, TS `7.1` vs `7.0.2`) makes keeping `oxlint`/`oxfmt` on CLI cleaner until LSP/version parity lands.

---

## Primary Sources

- Bun v1.5 release blog: <https://bun.com/blog/bun-v1.5>
- Bun Test Runner docs: <https://bun.com/docs/test>
- Bun Test Configuration (`bunfig.toml`, `globals`, `preload`, `pathIgnorePatterns`, `--shard`, `--parallel`, `--isolate`): <https://bun.com/docs/test/configuration>
- Bun Test Mocks (`vi.mock`, `vi.hoisted`, `importOriginal`, `vi.stubEnv`, `vi.stubGlobal`, fake timers): <https://bun.com/docs/test/mocks>
- Bun Test DOM (`@vitest-environment jsdom` / `happy-dom`): <https://bun.com/docs/test/dom>
- Bun Test Coverage (`--coverage`, `lcov`, `coveragePathIgnorePatterns`): <https://bun.com/docs/test/coverage>
- Bun Node.js Compatibility (`node:test`, `node:v8`): <https://bun.com/docs/runtime/nodejs-compat>
- Bun Linter docs & Oxlint migration guide: <https://bun.com/docs/lint>
- Bun Formatter docs & Oxfmt migration guide: <https://bun.com/docs/fmt>
- Bun Type Checker docs (`bun check`): <https://bun.com/docs/runtime/check> and <https://bun.com/docs/check>
- Z8 Repository files audited:
  - `docs/refs/bun-adoption.md`
  - `apps/webapp/vitest.config.ts`, `apps/webapp/src/test/unit-setup.ts`, `apps/webapp/src/test/integration-setup.ts`, `apps/webapp/src/test/integration-database.ts`, `apps/webapp/src/test/temporal-test-clock.ts`, `apps/webapp/src/test/licenses.ts`, `apps/webapp/src/test/server-only.ts`, `apps/webapp/src/db/unit-project-guard.ts`
  - `apps/desktop/vitest.config.ts`, `apps/desktop/package.json`, `apps/mobile/package.json`, `apps/marketing/package.json`, `apps/docs/package.json`, `apps/webapp/package.json`, `package.json`, `pnpm-lock.yaml`
  - `.oxlintrc.json`, `.oxfmtrc.json`, `doctor.config.ts`, `.vscode/settings.json`
  - `apps/webapp/scripts/generate-catalog-metadata.ts`, `apps/webapp/scripts/run-postgres-integration-suites.sh`
  - `apps/webapp/tsconfig.json`, `apps/webapp/tsconfig.typecheck.json`, `apps/webapp/tsconfig.workflow-contracts.json`, `apps/webapp/tsconfig.smoke.json`, `apps/webapp/tsconfig.instant-navigation.json`, `apps/webapp/src/lib/approvals/workflow/contracts.typecheck.ts`, `apps/webapp/scripts/smoke-bullmq-v6.ts`
  - `.github/workflows/tests.yml`, `.github/workflows/typecheck.yml`, `.github/workflows/code-quality.yml`, `.github/workflows/react-doctor.yml`
