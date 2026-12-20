# Bun 1.5 Package Manager Parity Assessment (pnpm Workspace Policies & Turborepo Prune)

**Date:** 2026-12-20  
**Ticket:** [Umami-Creative-GmbH/z8#2301](https://github.com/Umami-Creative-GmbH/z8/issues/2301) (parent map [#2300](https://github.com/Umami-Creative-GmbH/z8/issues/2300), blocks [#2307](https://github.com/Umami-Creative-GmbH/z8/issues/2307))  
**Compared versions:** Z8 current `pnpm@12.21.0` + `turbo@2.11.12`/`2.11.13` vs. `bun@1.5.0` + `turbo@2.11.x`  
**Prior baseline:** [docs/refs/bun-adoption.md](../refs/bun-adoption.md) (assessed 2026-11-16 on Bun `1.4.4`, `turbo@2.11.11`, before `next@16.4.6` patch and oxlint/oxfmt cutover)

## Executive summary

Bun `1.5.0` achieves near-full policy parity with Z8's `pnpm@12.21.0` workspace setup (`minimumReleaseAge` + versioned exclusions, explicit lifecycle-script allowlisting via `trustedDependencies`, single-level `parent>child` nested `overrides`, `patchedDependencies`, and `isolated` linker + `publicHoistPattern`), **with two concrete blockers/risks that require explicit mitigation or empirical verification before cutover**:

1. **`lockfileVersion: 3` vs. Turborepo `2.11.x` (`turbo prune --docker`)**: Bun `1.4+` emits `bun.lock` with `"lockfileVersion": 3` whenever nested or version-scoped `overrides` are configured ([Bun Overrides docs](https://bun.com/docs/pm/overrides)). Turborepo added Bun `lockfileVersion: 2` support in [vercel/turborepo#13119](https://github.com/vercel/turborepo/pull/13119), leaving `lockfileVersion: 3` unconfirmed in `turbo@2.11.12`/`2.11.13`, alongside open `turbo prune --docker` Bun lockfile serialization bugs ([vercel/turborepo#13152](https://github.com/vercel/turborepo/issues/13152), [#11266](https://github.com/vercel/turborepo/issues/11266), [#12156](https://github.com/vercel/turborepo/issues/12156)).
2. **pnpm 12 `skills` + `permissions` have no Bun equivalent**: Linking agent skills from `@tanstack/react-hotkeys` and `@tanstack/react-table` must move outside the package manager (either into Z8's existing `skills-lock.json` via `vercel-labs/skills`, or via TanStack's `@tanstack/intent` CLI).

Additionally, **`bun --filter` cannot replace Turborepo**: Bun provides topological script execution, but lacks artifact caching, `env`/`passThroughEnv` cache-key hashing, `persistent` task handling, `--force` cache bypass, and Docker workspace pruning. Retain Turborepo for orchestration and Docker pruning (once `bun.lock` compatibility is verified), and use `bun --filter` only to replace `pnpm --filter`.

### Parity matrix

| Z8 capability / policy | Current pnpm 12 mechanism | Bun 1.5 equivalent | Parity status | Key gap / action required |
|---|---|---|---|---|
| Release age cooldown | pnpm 12 implicit default `1440` min (1d, non-strict) | `bunfig.toml` `[install] minimumReleaseAge = 86400` (or `"1d"`) | **Partial** | Bun defaults to disabled (`0`), uses **seconds** (or duration strings), and **fails closed** (strict). |
| Release age exclusions (68 entries) | `pnpm-workspace.yaml` `minimumReleaseAgeExclude` | `bunfig.toml` `[install] minimumReleaseAgeExcludes` | **Full (syntax)** | Supports `pkg@version` since Bun `1.4.4`; not auto-migrated by `bun pm migrate`; stale entries can be pruned. |
| Lifecycle allowlist (8 pkgs + `core-js: false`) | `pnpm-workspace.yaml` `allowBuilds` | Root `package.json` `trustedDependencies` | **Partial** | Explicit `trustedDependencies` **replaces** Bun's default list (excludes `core-js`), but `bun pm migrate` omits it and Bun has no explicit deny-list (`untrustedDependencies`) to silence blocked-script notices. |
| Root `overrides` (5 flat + 2 `parent>child`) | `pnpm-workspace.yaml` `overrides` | Root `package.json` `overrides` | **Full (with lockfile caveat)** | Single-level `parent>child` + version scope supported since Bun `1.4.0`; matches declared range; **bumps `bun.lock` to `lockfileVersion: 3`**. |
| Dependency patches (`drizzle-kit`, `next`) | `pnpm-workspace.yaml` `patchedDependencies` | Root `package.json` `patchedDependencies` | **Full** | Standard unified diff compatible; `bun pm migrate` migrates entries. Dockerfiles must explicitly copy `patches/` after `turbo prune`. |
| Linker & public hoisting (`.npmrc`) | pnpm isolated store + `.npmrc` `public-hoist-pattern[]` | `bunfig.toml` `linker = "isolated"` + `publicHoistPattern` (also reads `.npmrc`) | **Full** | Must set `linker = "isolated"` explicitly to preserve `apps/webapp/node_modules/<pkg>` layout expected by `standalone-runtime-files.mjs`. |
| Agent skills (`@tanstack/*`) | `pnpm-workspace.yaml` `permissions` + `skills.dirs` | None | **No parity** | Move to `skills-lock.json` (`vercel-labs/skills`) or `@tanstack/intent`. |
| Non-web Docker targets (`worker`, `migration`, `db-seed`) | `prepare-target-runtime.mjs` + `pnpm --dir ... install --lockfile-only` | `prepare-target-runtime.mjs` + `bun install --lockfile-only --cwd ...` | **Partial (verify)** | Must emit per-target `bunfig.toml` + `package.json`; verify `--cwd` inside repo does not trigger parent workspace traversal, and verify `--frozen-lockfile --lockfile-only` exit codes. |
| Docker pruning (`webapp`, `docs`, `marketing`) | `turbo prune <app> --docker` | `turbo prune <app> --docker` with `bun.lock` | **Unverified / High risk** | Verify `turbo@2.11.13` against Bun `1.5.0` `lockfileVersion: 3` (nested overrides) and `bunfig.toml`/`patches/` copying. |
| Monorepo task runner | `turbo.json` (`dev`, `build`, `test`, `lint`, `check-types`) | Keep `turbo`; use `bun --filter` only for `pnpm --filter` | **No parity (`bun --filter`)** | Bun lacks task caching, `outputs`, `env`/`passThroughEnv` hashing, `--force`, `persistent`, and `prune`. |

---

## 1. Mapping `pnpm-workspace.yaml` policies to `bunfig.toml` + root `package.json`

Z8 centralizes workspace policies in [pnpm-workspace.yaml](../../pnpm-workspace.yaml) (enforced by [docker/scripts/prepare-target-runtime.test.mjs](../../docker/scripts/prepare-target-runtime.test.mjs#L23-L32)). Root [package.json](../../package.json#L4-L7) already declares `"workspaces": ["apps/*", "packages/*"]` (five apps under `apps/`; `packages/` currently contains only `.gitkeep`).

### 1.1 `minimumReleaseAge` & `minimumReleaseAgeExcludes`

- **Current pnpm 12 behavior**: [pnpm-workspace.yaml](../../pnpm-workspace.yaml#L16-L85) defines **68** exact-version exclusions under `minimumReleaseAgeExclude` without setting `minimumReleaseAge`. In pnpm 12 (carrying over pnpm 11's security default), `minimumReleaseAge` defaults to **`1440` minutes (1 day / 86,400 seconds)** with `minimumReleaseAgeStrict: false` (meaning pnpm falls back to a newer release if no older version satisfies the range; explicitly setting `minimumReleaseAge` flips strictness to `true`) ([pnpm `minimumReleaseAge` docs](https://pnpm.io/settings#minimumreleaseage)).
- **Bun 1.5 equivalent**: Bun's `[install]` section in `bunfig.toml` supports `minimumReleaseAge` (in **seconds**, or human-readable duration strings such as `"1d"` / `"3d"` added in Bun `1.4.4`) and `minimumReleaseAgeExcludes` (plural) ([Bun `bunfig.toml` / install docs](https://bun.com/docs/pm/cli/install), [Bun 1.4.4 release notes](https://bun.com/blog)). Bun `1.4.4+` accepts both unscoped/scoped package names (`"@types/node"`) and exact version/range specifiers (`"name@version"`, `"name@1.0.0 || 1.0.1"`), matching Z8's `pkg@version` format 1:1.
- **Parity gaps and caveats**:
  1. **Disabled by default in Bun**: Unlike pnpm 12, Bun enforces no cooldown unless `minimumReleaseAge` is explicitly set in `bunfig.toml` (e.g., `minimumReleaseAge = 86400` or `"1d"`).
  2. **Strict / fail-closed semantics**: Bun's `minimumReleaseAge` **fails closed** during resolution if no eligible version meets the cooldown or if registry publish timestamps are missing ([Bun install docs](https://bun.com/docs/pm/cli/install)). Existing pinned versions in `bun.lock` are unaffected during frozen installs, but fresh resolutions (`bun add` / `bun update`) will fail rather than silently falling back like pnpm 12's default non-strict mode.
  3. **Not migrated by `bun pm migrate`**: `minimumReleaseAgeExclude` must be transferred manually to `bunfig.toml`. Note that most of Z8's current 68 entries are historical (e.g., `turbo@2.9.15`, `better-auth@1.7.2`, `next@16.4.0` while [pnpm-lock.yaml](../../pnpm-lock.yaml) now pins `turbo@2.11.13`, `better-auth@1.7.27`, `next@16.4.6`) and can be pruned rather than carried over blindly.
  4. **Subdirectory `bunfig.toml` lookup**: Bun reads `bunfig.toml` from the current working directory (and `$HOME/.bunfig.toml`), and historically does not walk up to a monorepo root `bunfig.toml` when invoked from inside a workspace package directory ([oven-sh/bun#4112](https://github.com/oven-sh/bun/issues/4112), [#29308](https://github.com/oven-sh/bun/issues/29308)). Document running `bun install`/`bun add` from the repository root (using `--filter` rather than `cd apps/webapp`).

### 1.2 `allowBuilds` (8 packages + `core-js: false`) vs. `trustedDependencies`

- **Current pnpm 12 behavior**: [pnpm-workspace.yaml](../../pnpm-workspace.yaml#L5-L14) explicitly permits 8 packages (`@parcel/watcher`, `@posthog/cli`, `@swc/core`, `esbuild`, `msgpackr-extract`, `msw`, `protobufjs`, `sharp`) and explicitly denies `core-js: false`.
- **Bun 1.5 behavior**:
  - Bun blocks dependency lifecycle scripts by default *except* for packages on its built-in npm-registry allowlist ([src/install/default-trusted-dependencies.txt](https://github.com/oven-sh/bun/blob/main/src/install/default-trusted-dependencies.txt)) ([Bun lifecycle docs](https://bun.com/docs/pm/lifecycle)).
  - Crucially, **defining `"trustedDependencies"` in root `package.json` replaces Bun's built-in default allowlist entirely rather than extending it** ([Bun lifecycle docs](https://bun.com/docs/pm/lifecycle)). Setting:
    ```json
    "trustedDependencies": [
      "@parcel/watcher",
      "@posthog/cli",
      "@swc/core",
      "esbuild",
      "msgpackr-extract",
      "msw",
      "protobufjs",
      "sharp"
    ]
    ```
    in root `package.json` therefore enforces the exact 8-package allowlist and **automatically blocks `core-js`** (even if `core-js` appears in Bun's default list).
  - Workspace packages' *own* lifecycle scripts — specifically [apps/docs/package.json](../../apps/docs/package.json#L9) `"postinstall": "fumadocs-mdx"` — execute automatically as local workspace scripts regardless of `trustedDependencies` ([Bun lifecycle docs](https://bun.com/docs/pm/lifecycle), confirmed on Z8 in [docs/refs/bun-adoption.md](../refs/bun-adoption.md#L33)).
- **Parity gaps and caveats**:
  1. **`bun pm migrate` ignores `allowBuilds`**: As recorded in [docs/refs/bun-adoption.md](../refs/bun-adoption.md#L40-L43), `bun pm migrate` does not populate `trustedDependencies` from pnpm's `allowBuilds`. Leaving `trustedDependencies` unset silently falls back to Bun's default ~500-package allowlist.
  2. **No explicit deny-list (`core-js: false`)**: Bun does not yet implement `untrustedDependencies` / `blockedDependencies` ([oven-sh/bun#12855](https://github.com/oven-sh/bun/issues/12855)). While `core-js`'s `postinstall` will not run, Bun prints `Blocked N postinstalls. Run bun pm untrusted for details.` during installs without distinguishing intentionally denied packages from newly introduced ones.
  3. **Audit against Bun's replaced default list**: Because explicit `trustedDependencies` disables Bun's default list, run `bun pm untrusted` and `bun pm ls --trusted` on the migrated graph to verify no transitive dependency requires a lifecycle script beyond the 8 allowed packages.

### 1.3 Root `overrides` including `parent>child` selectors

- **Current pnpm 12 behavior**: [pnpm-workspace.yaml](../../pnpm-workspace.yaml#L87-L102) specifies 7 overrides:
  - Five flat overrides: `@types/react: 19.3.0`, `@types/react-dom: 19.3.0`, `esbuild: 0.25.12`, `pako: 1.0.11`, `uuid: 14.0.3`.
  - Two version-scoped parent>child overrides: `"gcp-metadata@8.1.4>gaxios": "7.3.1"` and `"@ts-morph/common@0.27.0>minimatch": "11.0.9"`.
  - **Repo hygiene finding**: [apps/webapp/package.json](../../apps/webapp/package.json#L209-L214) and [apps/marketing/package.json](../../apps/marketing/package.json#L31-L36) contain stale `"pnpm": { "overrides": { "@types/react": "19.2.18", "@types/react-dom": "19.2.7" } }` blocks. Both pnpm (in workspace subpackages) and Bun ignore non-root `overrides`; these dead blocks should be removed during migration.
- **Bun 1.5 behavior**:
  - Starting in **Bun `1.4.0`**, root `package.json` `overrides` (and `resolutions`, with `overrides` taking precedence if both exist) supports **nested** and **version-scoped** selectors in pnpm syntax (`"parent > child"` / `"parent@ver>child"`), Yarn syntax (`"parent/child"`), and npm nested-object syntax, with specificity `parent-with-version > parent > top-level` ([Bun Overrides docs](https://bun.com/docs/pm/overrides)).
  - Bun supports **only one parent level** (`parent > child`); multi-level chains (`a > b > c`) are ignored with a warning. Both of Z8's selectors are single-level.
- **Parity gaps and critical interactions**:
  1. **Range matching vs. resolved-version matching**: Bun matches version-scoped override selectors against the **version range declared by the dependent package**, not the resolved version ([Bun Overrides docs](https://bun.com/docs/pm/overrides)). Verify during spike that `"gcp-metadata@8.1.4>gaxios"` and `"@ts-morph/common@0.27.0>minimatch"` match against `@opentelemetry/resource-detector-gcp@0.60.0` and `@ts-morph/common`'s callers — or drop the `@8.1.4` / `@0.27.0` pin to parent-only (`"gcp-metadata > gaxios"`, `"@ts-morph/common > minimatch"`) if range matching misses `^` ranges.
  2. **Can either override be flattened to avoid nested overrides?** Inspecting [pnpm-lock.yaml](../../pnpm-lock.yaml):
     - `gcp-metadata@8.1.4` (under `@opentelemetry/resource-detector-gcp@0.60.0`, [pnpm-lock.yaml](../../pnpm-lock.yaml#L12904-L12907)) is the **only** package in the entire lockfile depending on `gaxios` ([pnpm-lock.yaml](../../pnpm-lock.yaml#L17335-L17337)). Flattening `"gaxios": "7.3.1"` is safe today.
     - `minimatch` resolves to **three incompatible majors simultaneously**: `3.1.5` (under `glob@7.2.3`, [pnpm-lock.yaml](../../pnpm-lock.yaml#L17406-L17411)), `5.1.9` (under `readdir-glob@1.1.3`, [pnpm-lock.yaml](../../pnpm-lock.yaml#L19827-L19829)), and `11.0.9` (under `@ts-morph/common@0.27.0`, `glob@14.0.6`, `@eslint/*`, [pnpm-lock.yaml](../../pnpm-lock.yaml#L15008-L15010)). Flattening `"minimatch": "11.0.9"` globally risks breaking `glob@7.2.3` / `readdir-glob@1.1.3`; it must remain scoped unless those legacy consumers are eliminated.
  3. **Lockfile version bump (`lockfileVersion: 3`)**: Using nested or version-scoped overrides causes Bun to write `bun.lock` as **`"lockfileVersion": 3`** ([Bun Overrides docs](https://bun.com/docs/pm/overrides)), which directly impacts Turborepo `2.11.x` compatibility (see [Section 5.1](#51-turbo-prune-app---docker-with-bunlock)).

### 1.4 `patchedDependencies` (`drizzle-kit@0.31.11`, `next@16.4.6`)

- **Current pnpm 12 behavior**: [pnpm-workspace.yaml](../../pnpm-workspace.yaml#L104-L106) patches:
  - `drizzle-kit@0.31.11` via [patches/drizzle-kit@0.31.11.patch](../../patches/drizzle-kit@0.31.11.patch) (280 lines, patches `api.js`, `api.mjs`, `bin.cjs` for PostgreSQL index/FK ordering & constraint introspection).
  - `next@16.4.6` via [patches/next@16.4.6.patch](../../patches/next@16.4.6.patch) (42 lines, patches `dist/esm/server/pipe-readable.js` and `dist/server/pipe-readable.js` for stream completion on closed/destroyed responses; added after the 2026-11-16 `bun-adoption.md` probe).
- **Bun 1.5 behavior**: Bun reads `"patchedDependencies"` from root `package.json` using the exact same `"name@version": "patches/..."` map and standard unified `git diff` format ([Bun `patch` docs](https://bun.com/docs/pm/cli/patch)). `bun pm migrate` migrates `patchedDependencies` automatically.
- **Caveats**:
  - Verify `next@16.4.6` patch application physically in `node_modules/.bun/next@16.4.6...` (the earlier `bun-adoption.md` assessment only verified `drizzle-kit@0.31.11`).
  - **Pre-existing non-web Docker target gap**: [docker/scripts/prepare-target-runtime.mjs](../../docker/scripts/prepare-target-runtime.mjs#L27-L68) does **not** copy `patchedDependencies` to `docker/targets/{worker,migration,db-seed}` — [docker/targets/migration/pnpm-lock.yaml](../../docker/targets/migration/pnpm-lock.yaml#L373) currently installs unpatched `drizzle-kit@0.31.11`, and `worker`/`db-seed` install unpatched `next@16.4.6`. That behavior is unchanged under Bun unless intentionally extended to copy `patches/` + `patchedDependencies` into target runtimes.

---

## 2. `.npmrc` `public-hoist-pattern[]` vs. Bun linkers & hoisting patterns

- **Current Z8 config**: [.npmrc](../../.npmrc) contains three pnpm public-hoist rules:
  ```ini
  public-hoist-pattern[]=*pako*
  public-hoist-pattern[]=*@react-pdf*
  public-hoist-pattern[]=@types/react
  ```
  (Note: setting `public-hoist-pattern[]` in pnpm replaces pnpm's default `['*eslint*', '*prettier*']`.)
- **Bun 1.5 linker modes & hoisting config**:
  - Bun supports `linker = "isolated"` (pnpm-style virtual store under `node_modules/.bun`, default for workspaces with `configVersion = 1`) and `linker = "hoisted"` (flat npm-style `node_modules`) ([Bun workspaces / linker docs](https://bun.com/docs/pm/workspaces), [Bun install docs](https://bun.com/docs/pm/cli/install)).
  - Since **Bun `1.3.1`** (resolving [oven-sh/bun#6160](https://github.com/oven-sh/bun/issues/6160)), Bun supports selective hoisting with `linker = "isolated"` via **both** `.npmrc` (`public-hoist-pattern[]`, `hoist-pattern[]`) and `bunfig.toml` (`publicHoistPattern`, default `[]`; `hoistPattern`, default `["*"]` into `node_modules/.bun/node_modules`) ([Bun `.npmrc` docs](https://bun.com/docs/pm/npmrc)).
- **Why Z8 MUST stay on `linker = "isolated"` (and not switch to `hoisted`)**:
  1. **Preserves strict dependency boundaries**: Prevents phantom dependencies across the five apps in `apps/*`.
  2. **Required by Z8's Next.js standalone Docker pipeline**: [docker/scripts/standalone-runtime-files.mjs](../../docker/scripts/standalone-runtime-files.mjs#L17-L20) explicitly adds `path.join("apps/webapp", "node_modules", name)` for all 10 `runtimePackages` (`next`, `react`, `pg`, `sharp`, `pino`, `pino-opentelemetry-transport`, `@opentelemetry/sdk-node`, `@tus/server`, `exceljs`, `@react-pdf/renderer`), and [docker/Dockerfile.webapp](../../docker/Dockerfile.webapp#L81-L82) tars those paths into `apps/webapp/.next/standalone` before [docker/scripts/verify-standalone.mjs](../../docker/scripts/verify-standalone.mjs) validates that every `realpath()` stays inside `/app`. Under `linker = "hoisted"`, dependencies hoisted to root `/app/node_modules` do not exist at `apps/webapp/node_modules/<name>`, breaking the `tar` step. Under `linker = "isolated"`, `apps/webapp/node_modules/<name>` symlinks into `../../node_modules/.bun/...`, matching pnpm's layout (though `nodeFileTrace` + `tar` + `verify-standalone.mjs` must still be tested end-to-end against `node_modules/.bun/` relative symlinks).
- **Recommended target `bunfig.toml` (root)**:
  ```toml
  [install]
  linker = "isolated"
  publicHoistPattern = ["*pako*", "*@react-pdf*", "@types/react"]
  minimumReleaseAge = 86400
  minimumReleaseAgeExcludes = [
    # Pruned list of genuinely recent pkg@version exceptions only
  ]
  ```
  Consolidating `.npmrc`'s three patterns into `bunfig.toml` avoids split configuration and allows removing `.npmrc` once pnpm is retired.

---

## 3. Replacing pnpm 12's `skills` + `permissions` outside the package manager

- **Current pnpm 12 behavior**: [pnpm-workspace.yaml](../../pnpm-workspace.yaml#L108-L123) uses pnpm `12.11.0+`'s built-in agent-skills feature ([pnpm permissions docs](https://pnpm.io/settings#permissions)) to link `node_modules/<pkg>/skills/*/SKILL.md` for:
  - `@tanstack/react-hotkeys`: `skills: true` (all bundled skills)
  - `@tanstack/react-table`: `skills: [getting-started, migrate-v8-to-v9, table-state]`
  into six directories (`.agent/skills`, `.agents/skills`, `.claude/skills`, `.cursor/skills`, `.gemini/skills`, `.github/skills`) during `pnpm install`. Because these links are materialized from `node_modules`, they are absent in clean checkouts/worktrees until `pnpm install` runs.
- **Bun 1.5 parity**: **None.** Bun `1.5.0` has no package-manager `skills` or `permissions` linking mechanism.
- **Replacement options**:

| Option | Mechanism | Pros | Cons |
|---|---|---|---|
| **A. `skills` CLI + `skills-lock.json` (Recommended)** | `bunx skills add TanStack/hotkeys` & `TanStack/table` (from `vercel-labs/skills`, [skills.sh](https://skills.sh)) | Matches Z8's existing [skills-lock.json](../../skills-lock.json) (`version: 2`, 57 skills already pinned by SHA-256 `computedHash` and committed under `.agents/skills`); works in clean worktrees without `node_modules`; single skill workflow. | Pulls from GitHub (`sourceType: "github"`) rather than installed `node_modules` version — requires manual `skills update` when bumping `@tanstack/react-table` or `@tanstack/react-hotkeys`. Verify exact upstream skill paths in `TanStack/table` and `TanStack/hotkeys` before switching. |
| **B. TanStack Intent CLI** | `bunx @tanstack/intent@latest install` ([TanStack Table](https://www.npmjs.com/package/@tanstack/react-table), [TanStack Hotkeys](https://github.com/TanStack/hotkeys)) | Official TanStack tool for npm/yarn/pnpm/bun; reads `node_modules/@tanstack/*/skills/*/SKILL.md` so skills stay version-locked to `package.json`. | Introduces a second skill manager alongside `skills-lock.json`; requires running an explicit command or `postinstall` hook; absent before `bun install`. |
| **C. Local sync script** | Small Node/Bun script symlinking/copying `apps/webapp/node_modules/@tanstack/{react-hotkeys,react-table}/skills/*` into the 6 agent dirs | Zero external CLI; keeps exact skill subset (`getting-started`, `migrate-v8-to-v9`, `table-state`). | Custom maintenance burden; still requires `node_modules` to be installed first. |

**Recommendation:** Adopt **Option A** (`skills-lock.json`) to unify all agent skills under one checked-in, hash-verified mechanism, or pair **Option B** (`@tanstack/intent`) as an explicit root script (`skills:sync:tanstack`) if strict npm-version lockstep is prioritized over zero-install availability.

---

## 4. Per-target lockfiles for `docker/targets/{worker,migration,db-seed}`

### Current Z8 architecture
1. [docker/scripts/prepare-target-runtime.mjs](../../docker/scripts/prepare-target-runtime.mjs) traces static imports from `docker/targets/<target>/include.txt`, writes `docker/targets/<target>/package.json` (`packageManager` + traced `dependencies`), and writes `docker/targets/<target>/pnpm-workspace.yaml` (inheriting `allowBuilds`, `minimumReleaseAgeExclude`, and `overrides` minus `@types/react`/`@types/react-dom`).
2. Root [package.json](../../package.json#L54) `"docker:sync:non-web-targets"` runs `prepare-target-runtime.mjs manifest <target>` followed by `pnpm --dir docker/targets/<target> install --lockfile-only` for all three targets.
3. [.github/workflows/check-package-lock-sync.yml](../../.github/workflows/check-package-lock-sync.yml#L51-L78) runs `pnpm install --frozen-lockfile --lockfile-only`, regenerates the three targets, and asserts `git diff --exit-code` across root + all three target manifests/configs/lockfiles.
4. [docker/Dockerfile.worker](../../docker/Dockerfile.worker), [docker/Dockerfile.migration](../../docker/Dockerfile.migration), and [docker/Dockerfile.db-seed](../../docker/Dockerfile.db-seed) copy `/runtime/{package.json,pnpm-lock.yaml,pnpm-workspace.yaml}` and run `pnpm install --prod --frozen-lockfile`. (`worker` and `db-seed` also install `tsx@4.23.15` globally.)
5. [docker/scripts/prepare-target-runtime.test.mjs](../../docker/scripts/prepare-target-runtime.test.mjs) asserts pnpm-specific filenames (`pnpm-workspace.yaml`, `pnpm-lock.yaml`), `ARG PNPM_VERSION`, and `pnpm install --prod --frozen-lockfile`.

### Bun 1.5 parity and exact migration design
1. **Generated per-target files**:
   - `docker/targets/<target>/package.json`: include `"packageManager": "bun@1.5.0"`, `"dependencies"`, `"trustedDependencies"` (from root `package.json`), and `"overrides"` (from root `package.json`, still filtering out `@types/react` and `@types/react-dom`).
   - `docker/targets/<target>/bunfig.toml`: emit `[install]` with `linker = "isolated"`, `minimumReleaseAge`, and `minimumReleaseAgeExcludes` (copied from root `bunfig.toml`).
   - `docker/targets/<target>/bun.lock`: text-based JSONC lockfile (diff-friendly for `git diff --exit-code`).
2. **Lockfile-only generation (`docker:sync:non-web-targets`)**:
   - Bun supports `bun install --lockfile-only --cwd docker/targets/<target>` ([Bun install docs](https://bun.com/docs/pm/cli/install)), which writes `bun.lock` without creating `node_modules`.
   - **Critical caveat — parent workspace traversal**: `docker/targets/<target>` resides *inside* the Z8 repo whose root `package.json` declares `"workspaces": ["apps/*", "packages/*"]`. Bun has documented issues where running `bun install` inside a non-workspace subdirectory under a parent `package.json` with `workspaces` can traverse upward or mis-resolve against the parent workspace ([oven-sh/bun` workspace resolution issues](https://github.com/oven-sh/bun/issues)). **Verify empirically** on `bun@1.5.0` that `bun install --lockfile-only --cwd docker/targets/worker` writes an isolated `docker/targets/worker/bun.lock` without mutating root `bun.lock`. If parent traversal interferes, generate the lockfile in a temporary staging directory outside the workspace root (e.g., `os.tmpdir()`) and copy `bun.lock` back into `docker/targets/<target>/bun.lock`.
   - **Determinism check**: Verify two consecutive runs of `docker:sync:non-web-targets` produce byte-identical `bun.lock` files so `git diff --exit-code` in `check-package-lock-sync.yml` is deterministic.
3. **Root lockfile verification in `check-package-lock-sync.yml`**:
   - Bun accepts `bun install --frozen-lockfile --lockfile-only` ([Bun install docs](https://bun.com/docs/pm/cli/install)). **Verify empirically** on `bun@1.5.0` that this combination actually exits non-zero when root `package.json` drifts from `bun.lock` (rather than silently skipping validation).
   - Update the workflow's `paths:` trigger and `git diff --exit-code` list from `pnpm-lock.yaml` / `pnpm-workspace.yaml` to `bun.lock` / `bunfig.toml`, and replace `pnpm/action-setup` with `oven-sh/setup-bun` pinned to `1.5.0`.
4. **Dockerfiles (`Dockerfile.worker`, `Dockerfile.migration`, `Dockerfile.db-seed`)**:
   - Copy `/runtime/package.json`, `/runtime/bun.lock`, and `/runtime/bunfig.toml` before running `bun install --production --frozen-lockfile` (note `--production` implies `--frozen-lockfile` in Bun, though keeping both flags explicit is clearer) ([Bun install docs](https://bun.com/docs/pm/cli/install)).
   - Replace BuildKit cache mount `/root/.local/share/pnpm/store` with Bun's cache dir (`/root/.bun/install/cache` or explicit `BUN_INSTALL_CACHE_DIR`).
   - Replace `pnpm add -g tsx@4.23.15` in `Dockerfile.worker` and `Dockerfile.db-seed` with `bun add -g tsx@4.23.15` (with `BUN_INSTALL` / `bin` on `PATH`), while retaining Node `26` + `tsx` as the runtime during package-manager-only adoption.
   - Update assertions in [docker/scripts/prepare-target-runtime.test.mjs](../../docker/scripts/prepare-target-runtime.test.mjs) (and `docker/scripts/cache-mounts.test.mjs`).

---

## 5. `turbo prune` compatibility with `bun.lock` & `bun --filter` vs. Turborepo `2.11.x`

### 5.1 `turbo prune <app> --docker` with `bun.lock`

Z8 uses `turbo prune <app> --docker` in three Dockerfiles — [docker/Dockerfile.webapp](../../docker/Dockerfile.webapp#L44-L51), [docker/Dockerfile.docs](../../docker/Dockerfile.docs#L38-L48), and [docker/Dockerfile.marketing](../../docker/Dockerfile.marketing#L39-L48) — pinning `"turbo": "^2.11.13"` in root [package.json](../../package.json#L71) and `ARG TURBO_VERSION=2.11.12` in those Dockerfiles.

While Turborepo has supported `bun.lock` since v2.6 ([Turborepo prune docs](https://turborepo.com/docs/reference/prune)) and [docs/refs/bun-adoption.md](../refs/bun-adoption.md#L34) saw `turbo@2.11.11 prune webapp --docker` succeed on a Bun `1.4.4` scratch copy, primary upstream sources identify **four concrete risks** for Bun `1.5.0` + Turborepo `2.11.x`:

1. **`lockfileVersion: 3` parser gap (HIGHEST RISK)**:
   - Bun `1.4+` bumps `bun.lock` to **`"lockfileVersion": 3`** when nested or version-scoped `overrides` are present ([Bun Overrides docs](https://bun.com/docs/pm/overrides)).
   - Turborepo fixed `Unsupported bun lockfile version: 2` in [vercel/turborepo#13119](https://github.com/vercel/turborepo/pull/13119) (for [#13117](https://github.com/vercel/turborepo/issues/13117) / [#13126](https://github.com/vercel/turborepo/issues/13126)), but no upstream confirmation was found for **`lockfileVersion: 3`** in `turbo@2.11.12`/`2.11.13`. If Bun `1.5.0` emits `lockfileVersion: 3` for Z8's `gcp-metadata@8.1.4>gaxios` and `@ts-morph/common@0.27.0>minimatch` overrides, Turborepo's lockfile parser (`crates/turborepo-lockfiles/src/bun/`) will reject `bun.lock` and fail `turbo prune` (and workspace-graph lockfile hashing).
   - **Contingency**: Test `bun@1.5.0` + `turbo@2.11.13` directly in a scratch spike first. If `lockfileVersion: 3` fails, either upgrade Turborepo once v3 support lands, or check whether eliminating the two nested overrides (flattening `gaxios` + resolving `minimatch` legacy consumers) keeps `bun.lock` at `lockfileVersion: 1`/`2`.
2. **Pruned `bun.lock` frozen-install & deep-nesting bugs**:
   - Turborepo `2.8–2.11.x` has tracked `turbo prune --docker` bugs with `bun.lock` that cause `bun install --frozen-lockfile` failures or dropped transitive dependencies, including 3-level nested Bun dependency dropping in `subgraph.rs` ([vercel/turborepo#13152](https://github.com/vercel/turborepo/issues/13152)) and lockfile serialization mismatches ([vercel/turborepo#11074](https://github.com/vercel/turborepo/issues/11074), [#11171](https://github.com/vercel/turborepo/issues/11171), [#11266](https://github.com/vercel/turborepo/issues/11266), [#12156](https://github.com/vercel/turborepo/issues/12156)).
   - Note that Z8's current pnpm Dockerfiles already run `pnpm install --lockfile-only && pnpm install --frozen-lockfile` after `turbo prune` ([Dockerfile.webapp:50-51](../../docker/Dockerfile.webapp#L50-L51)), masking pruned-lockfile drift at the cost of re-resolving lockfile metadata during image builds. For Bun, test whether `bun install --frozen-lockfile` passes *directly* on `turbo prune` output for **all three** apps (`webapp`, `docs`, `marketing`) and for both full and `--production` stages (`docs-runtime-deps`, `marketing-runtime-deps`).
3. **`bunfig.toml` and `patches/` omitted from `out/json/`**:
   - `turbo prune --docker` does not reliably include `bunfig.toml` or `patches/` in `out/json/` (long-standing patch-pruning limitations tracked in [vercel/turborepo#2788](https://github.com/vercel/turborepo/issues/2788), [#4133](https://github.com/vercel/turborepo/issues/4133)).
   - Dockerfiles must explicitly copy `bunfig.toml` and `patches/` into `deps` and `*-runtime-deps` stages alongside `out/json/` and `out/bun.lock` before running `bun install --frozen-lockfile`.
4. **Version pin alignment**:
   - Root [package.json](../../package.json#L71) pins `turbo: ^2.11.13`, whereas `Dockerfile.webapp`, `Dockerfile.docs`, and `Dockerfile.marketing` pin `ARG TURBO_VERSION=2.11.12`. Align them and ensure `packageManager` is set to `"bun@1.5.0"` so Turborepo detects Bun without ambiguity.

### 5.2 `bun --filter` vs. Turborepo `2.11.x` for Z8's `turbo.json`

Comparing [turbo.json](../../turbo.json), root [package.json](../../package.json), and [scripts/build.mjs](../../scripts/build.mjs) against [Bun `--filter` docs](https://bun.com/docs/pm/filter):

| Feature used in Z8 | Turborepo `2.11.x` (`turbo.json`) | Bun `1.5.0` (`bun --filter`) | Gap |
|---|---|---|---|
| Workspace selection (`webapp`, `desktop`, `docs`, `marketing`) | `turbo <task> --filter=<app>` | `bun --filter <app> <script>` (supports name, path, glob, `pkg...`/`...pkg`) | **Parity** |
| Topological task order (`^build`, `^lint`, `^check-types`) | `dependsOn: ["^build"]` etc. | Automatic workspace dependency ordering, including with `--parallel` ([Bun filter docs](https://bun.com/docs/pm/filter)). (Note: `packages/` has 0 packages today.) | **Parity** |
| Local & remote task artifact caching + `outputs` | Caches `build` (`.next/**`, `!.next/cache/**`, `.next-instant-nav/**`, `dist/**`), `lint`, `check-types` | **Not supported** — Bun has no task-level output/input cache; every run executes from scratch. | **Hard gap** |
| Strict `env` hashing & `passThroughEnv` | Hashes 11 `build` env vars (`NEXT_DEPLOYMENT_ID`, `BUILD_HASH`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, etc.) + 3 `test` auth secrets; `passThroughEnv: ["POSTHOG_API_KEY"]` on `build` and `["*"]` on `dev` | **Not supported** — inherits full process environment with no cache-key hashing or strict env filtering. | **Hard gap** |
| Side-effect cache bypass (`--force`) | [scripts/build.mjs](../../scripts/build.mjs#L14) adds `--force` when PostHog sourcemap upload env vars are set | Not applicable (no cache to bypass). | **N/A (no cache)** |
| Long-running `persistent: true` tasks | `dev` and `test:watch` marked `persistent: true`, `cache: false` | No `persistent` graph guard; runs scripts directly. | **Minor gap** |
| Streaming / full logs | `turbo test --output-logs=full --log-order=stream` | `bun --filter` streams prefixed output (`--elide-lines`). | **Parity** |
| Docker monorepo pruning | `turbo prune <app> --docker` (`out/json`, `out/full`, pruned lockfile) | **Not supported** — no built-in Docker pruning command. | **Hard gap** |

*(Repo note: `turbo.json` defines a `check-types` task, whereas [apps/webapp/package.json](../../apps/webapp/package.json#L20) and [apps/mobile/package.json](../../apps/mobile/package.json#L20) define `typecheck` and the other three apps define neither. Meanwhile `dev`, `build` via `scripts/build.mjs`, `test`, `test:watch`, and `turbo prune` are all actively used.)*

**Conclusion:** **Do not replace Turborepo with `bun --filter`.** Keep Turborepo for `turbo.json` task caching, env-var hashing, persistent dev orchestration, and `turbo prune --docker`. Replace only `pnpm --filter <app>` commands (e.g., root `approvals:*` scripts, Dockerfile `pnpm --filter <app> run/exec`, and [scripts/build.mjs](../../scripts/build.mjs)'s `pnpm exec turbo build` → `bunx turbo build` / `bun run` wrapper) with `bun --filter` / `bunx`.

---

## 6. Newly surfaced fog & pre-cutover verification gates (for #2307)

Before executing a package-manager cutover in [#2307](https://github.com/Umami-Creative-GmbH/z8/issues/2307), run a small throwaway spike on actual `bun@1.5.0` + `turbo@2.11.13` to resolve these four unverified points:

1. **`lockfileVersion: 3` + `turbo prune --docker` gate**: Confirm what `lockfileVersion` Bun `1.5.0` writes for Z8's exact root `overrides` (`gcp-metadata@8.1.4>gaxios`, `@ts-morph/common@0.27.0>minimatch`), confirm that `override` range matching actually resolves `gaxios@7.3.1` and `@ts-morph/common`'s `minimatch@11.0.9` without breaking `glob@7.2.3`/`readdir-glob@1.1.3`, and verify `turbo@2.11.13 prune {webapp,docs,marketing} --docker` + `bun install --frozen-lockfile` (and `--production`) succeeds with `bunfig.toml` and `patches/` copied in.
2. **Subdirectory isolation & lockfile check gate**: Confirm `bun install --lockfile-only --cwd docker/targets/{worker,migration,db-seed}` does not traverse up to root `package.json`'s `workspaces`, produces byte-identical `bun.lock` across repeated runs, and that `bun install --frozen-lockfile --lockfile-only` exits non-zero when root `package.json` drifts from `bun.lock`.
3. **Standalone Next.js tracing under `linker = "isolated"`**: Confirm `docker/scripts/standalone-runtime-files.mjs` (`@vercel/nft` + `tar`) and `docker/scripts/verify-standalone.mjs --native` pass on a real `Dockerfile.webapp` build using Bun's `node_modules/.bun/` relative symlink layout, and confirm `patches/next@16.4.6.patch` is physically applied inside the traced Next.js package.
4. **Build-script & tooling audit**: Run `bun pm untrusted` after setting the explicit 8-package `trustedDependencies` list to verify no required transitive build script is blocked, check `pnpm dlx` call sites ([apps/webapp/package.json](../../apps/webapp/package.json#L18-L21) `auth:generate` and `generate-licenses`) under `bunx`, and remove stale sub-package `"pnpm": { "overrides": ... }` blocks in `apps/webapp/package.json` and `apps/marketing/package.json`.

---

## Primary sources

### Upstream documentation & source code
- Bun 1.5 release blog: https://bun.com/blog/bun-1.5
- Bun `bun install` CLI reference (`--frozen-lockfile`, `--lockfile-only`, `--production`, `--cwd`, `minimumReleaseAge`, `minimumReleaseAgeExcludes`): https://bun.com/docs/pm/cli/install
- Bun lifecycle scripts & `trustedDependencies`: https://bun.com/docs/pm/lifecycle
- Bun default trusted allowlist source: https://github.com/oven-sh/bun/blob/main/src/install/default-trusted-dependencies.txt
- Bun explicit untrust tracking issue: https://github.com/oven-sh/bun/issues/12855
- Bun `overrides` & `resolutions` (nested, version-scoped, `lockfileVersion: 3`): https://bun.com/docs/pm/overrides
- Bun `bun patch` & `patchedDependencies`: https://bun.com/docs/pm/cli/patch
- Bun `.npmrc` & `publicHoistPattern` / `hoistPattern`: https://bun.com/docs/pm/npmrc (and https://github.com/oven-sh/bun/issues/6160)
- Bun workspaces & isolated linker: https://bun.com/docs/pm/workspaces
- Bun `--filter` workspace runner: https://bun.com/docs/pm/filter
- Bun `bunfig.toml` subdirectory lookup issues: https://github.com/oven-sh/bun/issues/4112, https://github.com/oven-sh/bun/issues/29308
- Turborepo `prune` reference: https://turborepo.com/docs/reference/prune
- Turborepo Bun lockfile version 2 issues & PR: https://github.com/vercel/turborepo/issues/13117, https://github.com/vercel/turborepo/issues/13126, https://github.com/vercel/turborepo/pull/13119
- Turborepo `turbo prune --docker` Bun lockfile & patch issues: https://github.com/vercel/turborepo/issues/13152, https://github.com/vercel/turborepo/issues/11074, https://github.com/vercel/turborepo/issues/11171, https://github.com/vercel/turborepo/issues/11266, https://github.com/vercel/turborepo/issues/12156, https://github.com/vercel/turborepo/issues/2788, https://github.com/vercel/turborepo/issues/4133
- pnpm 12 settings (`minimumReleaseAge`, `permissions`, `skills`): https://pnpm.io/settings#minimumreleaseage, https://pnpm.io/settings#permissions
- Vercel Labs `skills` CLI (`skills-lock.json`): https://skills.sh / https://github.com/vercel-labs/skills
- TanStack Agent Skills & Intent CLI: https://github.com/TanStack/table, https://github.com/TanStack/hotkeys

### Z8 repository files inspected
- [pnpm-workspace.yaml](../../pnpm-workspace.yaml)
- [.npmrc](../../.npmrc)
- [package.json](../../package.json)
- [turbo.json](../../turbo.json)
- [pnpm-lock.yaml](../../pnpm-lock.yaml)
- [skills-lock.json](../../skills-lock.json)
- [patches/drizzle-kit@0.31.11.patch](../../patches/drizzle-kit@0.31.11.patch)
- [patches/next@16.4.6.patch](../../patches/next@16.4.6.patch)
- [scripts/build.mjs](../../scripts/build.mjs)
- [docker/scripts/prepare-target-runtime.mjs](../../docker/scripts/prepare-target-runtime.mjs)
- [docker/scripts/prepare-target-runtime.test.mjs](../../docker/scripts/prepare-target-runtime.test.mjs)
- [docker/scripts/standalone-runtime-files.mjs](../../docker/scripts/standalone-runtime-files.mjs)
- [docker/scripts/verify-standalone.mjs](../../docker/scripts/verify-standalone.mjs)
- [docker/Dockerfile.webapp](../../docker/Dockerfile.webapp), [docker/Dockerfile.docs](../../docker/Dockerfile.docs), [docker/Dockerfile.marketing](../../docker/Dockerfile.marketing), [docker/Dockerfile.worker](../../docker/Dockerfile.worker), [docker/Dockerfile.migration](../../docker/Dockerfile.migration), [docker/Dockerfile.db-seed](../../docker/Dockerfile.db-seed)
- [docker/targets/worker/package.json](../../docker/targets/worker/package.json), [docker/targets/migration/package.json](../../docker/targets/migration/package.json), [docker/targets/migration/pnpm-workspace.yaml](../../docker/targets/migration/pnpm-workspace.yaml), [docker/targets/migration/pnpm-lock.yaml](../../docker/targets/migration/pnpm-lock.yaml), [docker/targets/db-seed/package.json](../../docker/targets/db-seed/package.json)
- [.github/workflows/check-package-lock-sync.yml](../../.github/workflows/check-package-lock-sync.yml)
- [apps/webapp/package.json](../../apps/webapp/package.json), [apps/docs/package.json](../../apps/docs/package.json), [apps/marketing/package.json](../../apps/marketing/package.json), [apps/desktop/package.json](../../apps/desktop/package.json), [apps/mobile/package.json](../../apps/mobile/package.json)
- [apps/webapp/next.config.ts](../../apps/webapp/next.config.ts)
- [docs/refs/bun-adoption.md](../refs/bun-adoption.md)
