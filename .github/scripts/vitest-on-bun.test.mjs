// Contract for #2323: Vitest runs on Bun 1.5.0 with the threads pool, and
// preload-free TypeScript scripts run on Bun instead of tsx/node.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const scripts = path => JSON.parse(read(path)).scripts;
const webapp = scripts("apps/webapp/package.json");
const desktop = scripts("apps/desktop/package.json");
const mobile = scripts("apps/mobile/package.json");

test("every Vitest config runs its suites on the threads pool", () => {
  for (const config of ["apps/webapp/vitest.config.ts", "apps/desktop/vitest.config.ts", "scripts/performance/vitest.clock-mounted-query.config.ts"]) {
    assert.match(read(config), /pool:\s*"threads"/, config);
  }
});

test("web-app and desktop Vitest scripts execute Vitest on the Bun runtime", () => {
  for (const name of ["test", "test:watch", "test:coverage", "public-api:openapi"]) {
    assert.match(webapp[name], /(?:^|&& )BUN_JSC_useConcurrentJIT=false bun --bun vitest\b/, name);
  }
  assert.match(webapp["test:coverage"], /--coverage/);
  assert.match(desktop.test, /&& BUN_JSC_useConcurrentJIT=false bun --bun vitest run &&/);
  assert.match(desktop.test, /^bun run test:clock && /, "desktop keeps cargo test");
  for (const [name, command] of Object.entries({ ...webapp, ...desktop })) {
    assert.doesNotMatch(command, /(?:^|&& )vitest\b/, `${name} must not start Vitest on Node`);
  }
});

// Bun's Worker.terminate() waits on JavaScriptCore's process-wide concurrent JIT
// worklist; with many busy Vitest threads it takes seconds per file, so every
// Vitest-on-Bun entry point compiles on each worker's own thread instead.
const bunVitest = /\bBUN_JSC_useConcurrentJIT=false bun --bun vitest\b/;

test("every Vitest-on-Bun entry point disables JSC's concurrent JIT", () => {
  for (const name of ["test", "test:watch", "test:coverage", "public-api:openapi"]) {
    assert.match(webapp[name], bunVitest, name);
  }
  assert.match(desktop.test, bunVitest);
  assert.match(read("apps/webapp/scripts/run-postgres-integration-suites.sh"), new RegExp(`^${bunVitest.source} run --project integration`, "m"));
  for (const [name, command] of Object.entries({ ...webapp, ...desktop })) {
    if (/bun --bun vitest/.test(command)) assert.match(command, bunVitest, name);
  }
});

test("the web app declares the root tools its own scripts and tests load, for --filter webapp installs", () => {
  // Test shards 2-4 run `bun install --filter webapp`, which skips root devDependencies.
  const root = JSON.parse(read("package.json")).devDependencies;
  const webappDependencies = JSON.parse(read("apps/webapp/package.json")).devDependencies;
  // generate-catalog-metadata.ts (i18n:metadata, before every test run) and the *.browser tests.
  for (const name of ["oxfmt", "puppeteer-core"]) {
    assert.equal(webappDependencies[name], root[name], name);
  }
  assert.match(read("apps/webapp/scripts/generate-catalog-metadata.ts"), /resolve\("oxfmt\/package\.json"\)/);
});

test("the Temporal timezone smoke runs Vitest on Bun with concurrent JIT off", () => {
  const smoke = read("scripts/test-temporal-timezone-smoke.mjs");
  assert.match(smoke, /\["--bun", "vitest", "run", \.\.\.testFiles\]/);
  assert.match(smoke, /BUN_JSC_useConcurrentJIT: "false"/);
  assert.doesNotMatch(smoke, /\["x", "vitest"/);
});

test("the PostgreSQL suite runner verifies migrations and runs the integration project on Bun", () => {
  const runner = read("apps/webapp/scripts/run-postgres-integration-suites.sh");
  assert.match(runner, /^SKIP_ENV_VALIDATION=1 bun \.\/scripts\/verify-approval-migration-recovery\.ts$/m);
  assert.match(runner, /^BUN_JSC_useConcurrentJIT=false bun --bun vitest run --project integration "\$@"$/m);
  assert.doesNotMatch(runner, /\btsx\b|bunx vitest/);
});

test("CI Vitest transform caches are keyed to Bun 1.5.0 and keep the module cache and four shards", () => {
  const tests = read(".github/workflows/tests.yml");
  const workRecords = read(".github/workflows/work-records-integration.yml");
  for (const [name, source, scopes] of [["tests", tests, ["unit-${{ matrix.shard }}", "integration"]], ["work-records-integration", workRecords, ["work-records"]]]) {
    assert.doesNotMatch(source, /node26/, name);
    for (const scope of scopes) {
      const prefix = `webapp-vitest-\${{ runner.os }}-bun1.5.0-\${{ hashFiles('bun.lock', 'bunfig.toml', 'apps/webapp/*config*') }}-${scope}-`;
      assert.ok(source.includes(`key: ${prefix}\${{ github.run_id }}-\${{ github.run_attempt }}\n`), `${name} ${scope} key`);
      assert.ok(source.includes(`restore-keys: |\n            ${prefix}\n`), `${name} ${scope} restore key`);
    }
    assert.match(source, /--fsModuleCache --fsModuleCachePath="\$RUNNER_TEMP\/webapp-vitest-cache"/, name);
  }
  assert.ok(tests.includes("'[1,2,3,4]'"));
  assert.match(tests, /run: bun run --filter webapp test --shard=\$\{\{ matrix\.shard \}\}\/4 --fsModuleCache/);
});

test("web-app scripts run on Bun; worker-preload scripts use bun --preload, and none use tsx", () => {
  const preloaded = Object.entries(webapp).filter(([, command]) => command.includes("./src/worker-preload.mjs"));
  assert.deepEqual(preloaded.map(([name]) => name).sort(), [
    "billing:reconcile-kiosk-seats",
    "employees:backfill-deactivations",
    "employees:backfill-joining",
    "personnel-files:minimise-purged-audits",
    "surcharges:repair-inbox-decisions",
    "time:close-open-periods",
    "time:repair-work-records-anomalies",
    "work-records:attach-missing",
  ]);
  for (const [name, command] of preloaded) {
    assert.match(command, /^bun --preload \.\/src\/worker-preload\.mjs scripts\/[\w-]+\.ts$/, name);
  }
  for (const [name, command] of Object.entries(webapp)) {
    assert.doesNotMatch(command, /\btsx\b/, name);
  }
  for (const name of ["i18n:metadata", "db:install-on-call-frame", "db:install-departure-access", "db:install-statutory-foundation", "db:install-vacation-leave-guards", "db:seed", "db:seed:statutory-verification", "approvals:list", "approvals:delete", "approvals:pilot-readiness", "time:pilot-readiness", "rollout:rollback-readiness", "queue:obliterate"]) {
    assert.match(webapp[name], /^bun (?:scripts|src)\/[\w/.-]+\.ts\b/, name);
  }
});

test("mobile TypeScript helpers run on Bun while Capacitor and shell-config tests stay on Node", () => {
  for (const name of ["sync", "sync:android", "sync:ios"]) {
    assert.match(mobile[name], /^bun scripts\/prepare-shell\.ts && cap sync\b/, name);
  }
  assert.match(mobile["build:android"], /&& bun scripts\/gradlew\.ts assembleDebug$/);
  assert.equal(mobile["generate-assets"], "bun scripts/generate-assets.ts");
  assert.equal(mobile.test, "node --test shell-config.test.ts");
  for (const [name, command] of Object.entries(mobile)) {
    assert.doesNotMatch(command, /\bnode scripts\/|\btsx\b|--bun/, name);
  }
});
