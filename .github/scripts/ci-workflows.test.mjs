import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isMaintenanceProducer } from "./ci-maintenance.mjs";
const workflow = name => readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const tests = workflow("tests");
const desktop = workflow("desktop-windows");
const maintenance = workflow("ci-maintenance");
const warm = workflow("ci-cache-warm");

test("actual PostgreSQL condition requires successful combined shards except explicit manual diagnosis", () => {
  const block = tests.split("  integration-tests:\n")[1].split("    runs-on:")[0];
  assert.match(block, /needs: \[changes, unit-tests\]/);
  const expression = block.split("    if: >-\n")[1].trim().replace(/needs\.unit-tests/g, 'needs["unit-tests"]');
  // Evaluate the trusted workflow expression itself so its behavior, not a duplicate
  // policy function, is exercised across failure/selection/override combinations.
  const evaluate = new Function("needs", "github", "inputs", "cancelled", "vars", `return (${expression})`);
  for (const enabled of [undefined, "", "false", "true"]) for (const webapp of ["true", "false"]) for (const unit of ["success", "failure", "cancelled", "skipped", undefined]) for (const changes of ["success", "failure"]) for (const event of ["pull_request", "workflow_dispatch"]) for (const override of [false, true]) for (const cancelled of [false, true]) for (const draft of [false, true]) {
    const needs = { changes: { result: changes, outputs: { webapp } }, "unit-tests": { result: unit } };
    const expected = enabled === "true" && (event !== "pull_request" || !draft) && !cancelled && changes === "success" && webapp === "true" && (unit === "success" || (event === "workflow_dispatch" && override));
    assert.equal(Boolean(evaluate(needs, { event_name: event, event: { pull_request: { draft } } }, { diagnose_integration: override }, () => cancelled, { POSTGRES_INTEGRATION_TESTS_ENABLED: enabled })), expected, JSON.stringify({ enabled, webapp, unit, changes, event, override, cancelled, draft }));
  }
});
test("the required summary receives scope selection and both test results", () => {
  const summary = tests.split("  tests:\n")[1].split("    runs-on:")[0];
  assert.match(summary, /needs: \[changes, unit-tests, integration-tests\]/);
});
test("privileged cleanup executes trusted default-branch code with no producer checkout", () => {
  // GitHub blocks this event in public repositories (#2390); the other sweeps cover closed PRs.
  assert.doesNotMatch(maintenance, /pull_request_target/);
  assert.match(maintenance, /schedule:/);
  assert.match(maintenance, /permissions: \{\}/);
  assert.match(maintenance, /ref: \$\{\{ github.event.repository.default_branch \}\}/);
  assert.match(maintenance, /persist-credentials: false/);
  assert.match(maintenance, /actions: write/);
  assert.match(maintenance, /cancel-in-progress: false/);
  assert.doesNotMatch(maintenance, /download-artifact|workflow_run\.head_(?:sha|branch)|pull_request\.head|secrets: inherit|pnpm install|bun install/);
});
test("successful core publishes and desktop completions select apply; only a manual preview selects dry-run", async () => {
  const publisherPath = ".github/workflows/publish-images.yml";
  const desktopPath = ".github/workflows/desktop-windows.yml";
  const publisherName = workflow("publish-images").split("\n")[0].slice("name: ".length);
  const desktopName = desktop.split("\n")[0].slice("name: ".length);
  assert.ok(maintenance.includes("workflows: [" + desktopName + ", " + publisherName + "]\n    types: [completed]"));
  const applyIf = maintenance.match(/  apply:\n    if: >-\n([\s\S]*?)\n    runs-on:/)[1];
  const dryIf = maintenance.match(/  dry-run:\n    if: (.+)/)[1];
  const apply = new Function("github", "inputs", "return (" + applyIf + ")");
  const dryRun = new Function("github", "inputs", "return (" + dryIf + ")");
  const repo = { id: 42 };
  const run = { id: 5, name: publisherName, path: publisherPath, workflow_id: 7,
    event: "push", conclusion: "success", repository: repo, head_repository: repo };
  const api = { workflow: async file => {
    assert.equal(file, "publish-images.yml");
    return { id: 7, path: publisherPath };
  } };
  // The Actions prefilter ignores case and loosely compares IDs. The script reads the original JSON.
  for (const [overrides, queued, verified] of [
    [{ head_branch: "main" }, true, true],
    [{ head_branch: "v1.0.0" }, true, true],
    [{ event: "workflow_dispatch", head_branch: "feature" }, true, true],
    ...["failure", "cancelled", "skipped", "timed_out", "neutral"].map(conclusion => [{ conclusion }, false, false]),
    [{ event: "pull_request" }, false, false],
    [{ head_repository: null }, false, false],
    [{ head_repository: { id: 99 } }, false, false],
    [{ path: ".github/workflows/publish-docs-image.yml" }, false, false],
    [{ path: publisherPath.toUpperCase() }, true, false],
    [{ head_repository: { id: "42" } }, true, false],
    [{ workflow_id: 8 }, true, false],
    [{ id: 0 }, true, false],
    [{ name: desktopName, path: desktopPath, head_repository: null, conclusion: "failure", event: "pull_request" }, true, true],
  ]) {
    const event = { action: "completed", repository: repo, workflow_run: { ...run, ...overrides } };
    const github = { event_name: "workflow_run", event: { ...event,
      workflow_run: { ...event.workflow_run, path: event.workflow_run.path.toLowerCase() } } };
    assert.equal(Boolean(apply(github, {})), queued, JSON.stringify(overrides));
    assert.equal(Boolean(dryRun(github, {})), false);
    assert.equal(await isMaintenanceProducer(event, api), verified, JSON.stringify(overrides));
  }
  await assert.rejects(isMaintenanceProducer({ action: "completed", repository: repo, workflow_run: run }, {
    workflow: async () => { throw new Error("workflow lookup failed"); },
  }), /workflow lookup failed/);
  for (const [event_name, input, expectedApply] of [
    ["schedule", false, true],
    ["workflow_dispatch", false, false], ["workflow_dispatch", true, true],
  ]) {
    const github = { event_name, event: {} };
    assert.equal(Boolean(apply(github, { apply: input })), expectedApply);
    assert.equal(Boolean(dryRun(github, { apply: input })), !expectedApply);
  }
});
test("Windows installers build only when desktop changes reach main, or manually", () => {
  const triggers = desktop.split("\non:\n")[1].split("\npermissions:\n")[0].replace(/^\s*#.*\n/gm, "");
  assert.equal(triggers, `  push:
    branches: [main]
    paths:
      - 'apps/desktop/**'
  workflow_dispatch:`);
});
test("installer uploads carry identity and 14-day expiry; signed release remains separate", () => {
  assert.match(desktop, /name: desktop-windows-unsigned-review-only\s+retention-days: 14/);
  assert.match(desktop, /review-build.json/);
  assert.match(desktop, /\$buildCommit = git rev-parse HEAD/);
  assert.doesNotMatch(workflow("desktop-release"), /desktop-windows-unsigned-review-only|ci-maintenance/);
});
// Phase 2 (#2326): these run only Bun, so they no longer install Node.
const BUN_ONLY_WORKFLOWS = ["check-package-lock-sync", "ci-cache-warm", "code-quality", "typecheck"];
test("base dependency warming cannot execute arbitrary PR refs or repeat an exact-hit install", () => {
  assert.match(warm, /branches: \[dev\]/);
  assert.match(warm, /if: github.ref == 'refs\/heads\/dev'/);
  assert.match(warm, /if: steps.bun-cache.outputs.cache-hit != 'true'/);
  assert.match(warm, /bun install --filter desktop --frozen-lockfile/);
  assert.doesNotMatch(warm, /schedule:|tauri build|cargo build|actions: write/);
});
test("Bun workflows pin Bun 1.5.0, keep Node 26 only where Node runs, and cache the Bun install cache by lockfile", () => {
  const release = workflow("desktop-release");
  for (const [name, source] of Object.entries({ tests, desktop, "ci-cache-warm": warm, release, typecheck: workflow("typecheck"), "next-runtime": workflow("next-runtime"), "code-quality": workflow("code-quality"), "work-records-integration": workflow("work-records-integration"), "check-package-lock-sync": workflow("check-package-lock-sync") })) {
    assert.doesNotMatch(source, /\bpnpm\b|cache: pnpm/, name);
    assert.match(source, /uses: oven-sh\/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2\.2\.0\n\s+with:\n\s+bun-version: 1\.5\.0\n/, name);
    if (BUN_ONLY_WORKFLOWS.includes(name)) assert.doesNotMatch(source, /setup-node|node-version/, `${name} runs on Bun alone`);
    else assert.match(source, /setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e(?: # v6\.4\.0)?\n\s+with:\n\s+node-version: 26\n/, name);
    // The signing runner keeps an explicit per-run install cache and never restores shared caches.
    if (source === release) {
      // The runner context is unavailable in job-level env, so the path is set from a step.
      assert.doesNotMatch(source, /\$\{\{\s*runner\./);
      assert.match(
        source,
        /steps:\n(?:\s+#.*\n)*\s+- name: Isolate Bun install cache\n\s+shell: pwsh\n\s+run: Add-Content -LiteralPath \$env:GITHUB_ENV -Value "BUN_INSTALL_CACHE_DIR=\$env:RUNNER_TEMP\\bun-install-cache"\n/,
      );
      assert.doesNotMatch(source, /actions\/cache/);
      continue;
    }
    assert.match(source, /uses: actions\/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6\.1\.0\n\s+with:\n\s+path: ~\/\.bun\/install\/cache\n\s+key: bun-install-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('bun\.lock'\) \}\}\n/, name);
  }
  assert.match(desktop, /run: bun install --filter desktop --frozen-lockfile/);
  assert.match(release, /run: bun install --filter desktop --frozen-lockfile/);
  assert.match(release, /working-directory: apps\/desktop\n\s+run: node scripts\/prepare-release\.mjs/);
  assert.match(release, /working-directory: apps\/desktop\n\s+run: node scripts\/release-manifest\.mjs/);
  assert.match(tests, /run: bun --filter '!webapp' --filter '!z8' --if-present test/);
  assert.match(tests, /- "apps\/mobile\/\*\*"/);
});
test("draft PRs skip every validation job, including setup and summary", () => {
  const guardJobs = ["ci-workflow-contracts", "tests", "check-package-lock-sync", "react-doctor", "work-records-integration", "next-runtime", "typecheck"];
  for (const name of guardJobs) {
    const source = workflow(name);
    assert.match(source, /types: \[opened, synchronize, reopened, ready_for_review, converted_to_draft\]/);
    assert.match(source, /group: .*github.event.pull_request.number/);
    assert.match(source, /cancel-in-progress: true/);
    const blocks = source.split("\njobs:\n")[1].split(/(?=^  [\w-]+:\s*$)/m).filter(block => /^  [\w-]+:/.test(block));
    assert.ok(blocks.length > 0, name);
    for (const block of blocks) {
      const id = block.split("\n")[0].trim();
      const line = block.match(/^    if: (.+)$/m)?.[1];
      assert.ok(line, name + "/" + id + " must guard draft PRs");
      const condition = line === ">-" ? block.match(/^    if: >-\n((?:      .+\n)+)/m)[1].trim() : line;
      const expression = condition.replace(/^\$\{\{\s*|\s*\}\}$/g, "").replace(/needs\.unit-tests/g, 'needs["unit-tests"]');
      const evaluate = new Function("needs", "github", "inputs", "always", "cancelled", "vars", "return (" + expression + ")");
      const needs = {changes:{result:"success",outputs:{webapp:"true",workspace:"true",docker:"true"}},"unit-tests":{result:"success"}};
      assert.equal(Boolean(evaluate(needs, {event_name:"pull_request",event:{pull_request:{draft:true}}}, {}, ()=>true, ()=>false, {POSTGRES_INTEGRATION_TESTS_ENABLED:"true"})), false, name + "/" + id + " draft");
      assert.equal(Boolean(evaluate(needs, {event_name:"pull_request",event:{pull_request:{draft:false}}}, {}, ()=>true, ()=>false, {POSTGRES_INTEGRATION_TESTS_ENABLED:"true"})), true, name + "/" + id + " ready");
      assert.equal(Boolean(evaluate(needs, {event_name:"workflow_dispatch",event:{}}, {}, ()=>true, ()=>false, {POSTGRES_INTEGRATION_TESTS_ENABLED:"true"})), true, name + "/" + id + " manual");
    }
  }
});

test("web-app typecheck runs on PRs into dev and main, independent of the main-only Tests workflow", () => {
  const source = workflow("typecheck");
  assert.match(source, /pull_request:\s+types: \[opened, synchronize, reopened, ready_for_review, converted_to_draft\]\s+branches: \[dev, main\]\n/);
  assert.match(source, /- "apps\/webapp\/\*\*"/);
  assert.match(source, /run: bun run --filter webapp typecheck/);
  assert.doesNotMatch(source, /continue-on-error|\|\| true/);
});

test("CLI and CI typechecks run on bun check while typescript stays installed for the editor", () => {
  const manifest = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
  const webapp = manifest("apps/webapp/package.json");
  const desktop = manifest("apps/desktop/package.json");
  const mobile = manifest("apps/mobile/package.json");
  // next typegen must still produce the route types before the checker reads .next/types.
  assert.equal(webapp.scripts.typecheck, "bun --bun next typegen && bun check -p tsconfig.typecheck.json && bun check -p tsconfig.workflow-contracts.json && bun check -p tsconfig.smoke.json");
  assert.equal(webapp.scripts["typecheck:navigation"], "bun check -p tsconfig.instant-navigation.json");
  assert.equal(desktop.scripts.build, "bun check && vite build");
  assert.equal(mobile.scripts.typecheck, "bun check");
  for (const [name, pkg] of Object.entries({ webapp, desktop, mobile })) {
    // `bun check` runs a package's own `check` script instead of the type checker.
    assert.equal(pkg.scripts.check, undefined, `${name} must not define a check script`);
    assert.doesNotMatch(Object.values(pkg.scripts).join("\n"), /(^|[\s&;])tsc(\s|$)/m, `${name} scripts must not call tsc`);
    // VS Code's typescript.tsdk and @capacitor/cli's TS config loading still need it.
    assert.ok(pkg.devDependencies.typescript, `${name} keeps typescript in devDependencies`);
  }
  // next typegen runs on Bun, so the typecheck job installs no Node.
  assert.doesNotMatch(workflow("typecheck"), /setup-node/);
  const turbo = manifest("turbo.json");
  assert.deepEqual(turbo.tasks.typecheck, { dependsOn: ["^typecheck"] });
  assert.equal(turbo.tasks["check-types"], undefined);
});

test("work records PostgreSQL suites run on every ready PR into dev, regardless of the global PostgreSQL switch", () => {
  const source = workflow("work-records-integration");
  assert.match(source, /pull_request:\s+types: \[opened, synchronize, reopened, ready_for_review, converted_to_draft\]\s+branches:\s+- dev\n/);
  assert.match(source, /group: .*github.event.pull_request.number/);
  assert.match(source, /cancel-in-progress: true/);
  assert.doesNotMatch(source, /continue-on-error|\|\| true/);
  const block = source.split("\njobs:\n")[1];
  const condition = block.match(/^    if: (.+)$/m)[1].replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  const evaluate = new Function("github", "vars", `return (${condition})`);
  for (const enabled of [undefined, "", "false", "true"]) {
    const vars = { POSTGRES_INTEGRATION_TESTS_ENABLED: enabled };
    assert.equal(Boolean(evaluate({ event_name: "pull_request", event: { pull_request: { draft: false } } }, vars)), true, `ready ${enabled}`);
    assert.equal(Boolean(evaluate({ event_name: "pull_request", event: { pull_request: { draft: true } } }, vars)), false, `draft ${enabled}`);
    assert.equal(Boolean(evaluate({ event_name: "workflow_dispatch", event: {} }, vars)), true, `manual ${enabled}`);
  }
});
test("the work records job hands the selected suites to the shared runner on a disposable database", () => {
  const source = workflow("work-records-integration");
  assert.match(source, /^        image: postgres:16$/m);
  assert.match(source, /--tmpfs \/var\/lib\/postgresql\/data/);
  assert.match(source, /set -euo pipefail/);
  assert.match(source, /suites="\$\(node \.github\/scripts\/work-records-suites\.mjs\)"/);
  assert.match(source, /create database \\"\$\{database_name\}\\"/);
  assert.match(source, /database_name="approval_workflow_repository_test_/);
  assert.match(source, /bash apps\/webapp\/scripts\/run-postgres-integration-suites\.sh\s+\\\s+"postgresql:\/\/postgres:postgres@127\.0\.0\.1:5432\/\$\{database_name\}" "\$\{suite_paths\[@\]\}"/);
  assert.match(source, /--fsModuleCache --fsModuleCachePath="\$RUNNER_TEMP\/webapp-vitest-cache"/);
});

test("PostgreSQL enablement is shared by runner scheduling and the required summary", () => {
  assert.match(tests, /POSTGRES_INTEGRATION_TESTS_ENABLED: \$\{\{ vars\.POSTGRES_INTEGRATION_TESTS_ENABLED == 'true' \}\}/);
  assert.match(tests, /integrationEnabled: process\.env\.POSTGRES_INTEGRATION_TESTS_ENABLED === 'true'/);
});
