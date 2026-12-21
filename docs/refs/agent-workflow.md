# Agent Workflow Reference

## Concurrent Agent Work

Many agents may be running in parallel in this repository. If files have changed and this agent session did not make those changes, treat them as user or peer-agent work.

Never revert, overwrite, discard, or clean up changes you did not make unless the user explicitly asks you to do so.

## Package Manager

Use **Bun** (`bun@1.5.0`, pinned in the root `packageManager`). Do not use npm,
pnpm, or yarn; `bun.lock` is the only lockfile.

- Install and add dependencies from the repository root only:
  `bun install --frozen-lockfile`, `bun add <pkg> --filter <workspace>`. Bun reads
  `bunfig.toml` from the working directory and does not walk upward, so running
  it inside `apps/*` would skip the isolated linker and the 24-hour
  `minimumReleaseAge` policy.
- Run workspace scripts with `bun run <script>` or
  `bun run --filter <workspace> <script>`. `bun test` is Bun's own test runner, not
  the `test` script.
- Use `bunx <bin>` where pnpm used `exec` or `dlx`. Plain `bun run` and `bunx`
  honor Node shebangs, so those tools still run on Node 26. `--bun` runs a tool
  on Bun despite its shebang. Keep it where the repo already uses it:
  - everything inside the Dockerfiles (`next build`, `next start` and package
    scripts such as `generate-licenses` and `i18n:metadata`), because the images
    have no Node. `docker/scripts/prepare-target-runtime.test.mjs` enforces it;
  - Vitest (`BUN_JSC_useConcurrentJIT=false bun --bun vitest`);
  - `next typegen` in the webapp `typecheck` script;
  - the Bun-only CI lint job;
  - the performance System Under Test.

  Add it elsewhere only after testing that tool on Bun.
- These scripts call `node` directly and still need Node 26 locally: the root
  `build` and `build:webapp` (`scripts/build.mjs`), `test:temporal-timezone-smoke`
  and the `node --test` suites, the docs `generate:api-reference`, and the
  webapp `dev:direct` and `dev:webpack` dev servers.
- Lifecycle scripts run only for the packages in the root `trustedDependencies`.
  Audit new build scripts with `bun pm untrusted` before trusting them.

## Commands

```bash
bun run dev              # Start dev server
CI=true bun run build    # Production build (CI=true is required to pass)
bun run test             # Unit tests (vitest `unit` project, no database)
bun run test:integration # PostgreSQL suites in a disposable Docker database (run from apps/webapp)
bunx drizzle-kit push    # Push schema to database (run from apps/webapp)
```

## Linting and Formatting

Use oxlint and oxfmt with the root `.oxlintrc.json` and `.oxfmtrc.json`. The root
`lint`, `lint:fix`, `format`, and `format:check` scripts cover webapp and marketing
source. For focused checks, run `bunx oxlint <files>` and
`bunx oxfmt --check <files>` from the root. Existing source has lint and
formatting debt; report it separately from findings in changed code.

The general code-quality workflow remains manual-only, matching its prior
trigger. Oxlint rule coverage is not identical to Biome: React compiler factory
checks and CSS linting have no direct replacement in this configuration. Oxfmt
does not sort imports. Preserve meaningful suppression explanations when a rule
has no equivalent.

Bun is the package manager, the typechecker (`bun check`), the Vitest runtime
and, since Phase 2 of spec #2320, the container runtime. All six images run on
`oven/bun:1.5.0-slim` with no Node.js, `tsx` or `curl`. The worker and the
operational scripts that need the `server-only` preload run as
`bun --preload ./src/worker-preload.mjs <script>`. `tsx` is no longer a direct
dependency; it is in `bun.lock` only through `drizzle-kit`, and no production
image contains it. The scripts above, the CI and desktop release `.mjs` scripts
and the performance observation tools stay on Node 26. [Bun adoption](bun-adoption.md)
tracks the current state and the phase plan.

## Opening Files and URLs in WSL

In WSL sessions, use `wslview "<path-or-url>"` first to open reports, files, and URLs in Windows.
For local files, fall back to `explorer.exe "$(wslpath -w /absolute/path/to/file)"` if needed.

`wslview` has successfully opened a report here despite a missing WindowsApps path warning. That warning alone does not establish failure; confirm before launching a second copy.

## Environment Variables

This is a multi-tenant SaaS application. Configuration follows these rules:

- System-level settings such as database URLs, Redis, and external service credentials use environment variables via Phase CLI.
- Organization/user-specific settings such as API keys, integrations, and preferences must use in-app settings panels stored in the database. Never use env vars for tenant-specific config.

Important for agents: If a task requires environment variables such as database URLs or system secrets, skip that task and add a notice at the end of your response listing which tasks were skipped and why. Phase CLI variables are not available to agents.

## Quality Checks

Agents must validate their work against these skills before completing tasks:

- `/vercel-react-best-practices` - React/Next.js performance patterns.
- `/web-design-guidelines` - UI accessibility and design compliance.
- `/vercel-composition-patterns` - Component architecture and composition.
