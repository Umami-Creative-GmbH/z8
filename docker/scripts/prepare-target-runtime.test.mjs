import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { checkTargetPackage, collectTarget } from "./prepare-target-runtime.mjs";
import { getMigrateCommand } from "../../apps/webapp/scripts/drizzle-migrate-command.js";

const execFileAsync = promisify(execFile);

test("root test script runs docker tracer tests", async () => {
  const packageJson = JSON.parse(
    await fs.readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );

  assert.match(packageJson.scripts.test, /docker\/scripts\/.+\.test\.mjs/);
});

const DOCKERFILES = [
	"Dockerfile.db-seed",
	"Dockerfile.docs",
	"Dockerfile.marketing",
	"Dockerfile.migration",
	"Dockerfile.webapp",
	"Dockerfile.worker",
];
const NON_WEB_TARGETS = ["worker", "migration", "db-seed"];
const readRepoFile = (relativePath) => fs.readFile(new URL(`../../${relativePath}`, import.meta.url), "utf8");
const readRootPackage = async () => JSON.parse(await readRepoFile("package.json"));

test("the workspace installs with the pinned Bun package manager only", async () => {
	const rootPackage = await readRootPackage();

	assert.equal(rootPackage.packageManager, "bun@1.5.0");
	for (const retired of ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "patches/next@16.4.3.patch"]) {
		assert.equal(existsSync(new URL(`../../${retired}`, import.meta.url)), false, `${retired} must be retired`);
	}
	assert.ok(existsSync(new URL("../../bun.lock", import.meta.url)), "bun.lock must be committed");
	for (const manifest of [rootPackage, ...(await Promise.all(
		["webapp", "docs", "marketing", "desktop", "mobile"].map(async (app) => JSON.parse(await readRepoFile(`apps/${app}/package.json`))),
	))]) {
		assert.equal(manifest.pnpm, undefined, `${manifest.name} must not carry a pnpm block`);
		for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
			assert.doesNotMatch(script, /\bpnpm\b|\bnpx\b|\bdlx\b/, `${manifest.name} script ${name} must use bun`);
		}
	}
});

test("root Bun install policy keeps the supply-chain guards", async () => {
	const [rootPackage, bunfig] = await Promise.all([readRootPackage(), readRepoFile("bunfig.toml")]);

	assert.equal(
		bunfig.replace(/\r\n/g, "\n"),
		[
			"[install]",
			'linker = "isolated"',
			'publicHoistPattern = ["*pako*", "*@react-pdf*", "@types/react"]',
			"minimumReleaseAge = 86400",
			"minimumReleaseAgeExcludes = []",
			"",
		].join("\n"),
	);
	// core-js stays blocked because the explicit list replaces Bun's default allowlist.
	assert.deepEqual(rootPackage.trustedDependencies, [
		"@parcel/watcher",
		"@posthog/cli",
		"@swc/core",
		"esbuild",
		"msgpackr-extract",
		"msw",
		"protobufjs",
		"sharp",
	]);
	assert.deepEqual(rootPackage.overrides, {
		"@types/react": "19.3.0",
		"@types/react-dom": "19.3.0",
		esbuild: "0.25.12",
		pako: "1.0.11",
		uuid: "14.0.3",
		"gcp-metadata@8.1.4>gaxios": "7.3.1",
		"@ts-morph/common@0.27.0>minimatch": "11.0.9",
	});
	assert.deepEqual(rootPackage.patchedDependencies, {
		"drizzle-kit@0.31.11": "patches/drizzle-kit@0.31.11.patch",
		"next@16.4.6": "patches/next@16.4.6.patch",
	});
	for (const patchPath of Object.values(rootPackage.patchedDependencies)) {
		assert.ok(existsSync(new URL(`../../${patchPath}`, import.meta.url)), `${patchPath} must exist`);
	}
	assert.deepEqual((await fs.readdir(new URL("../../patches/", import.meta.url))).sort(), [
		"drizzle-kit@0.31.11.patch",
		"next@16.4.6.patch",
	]);
});

test("image builds run package scripts on Bun without relying on a node shim", async () => {
	const webappDockerfile = await readDockerfile("Dockerfile.webapp");
	const scripts = [...webappDockerfile.matchAll(/\bbun --bun run --filter webapp ([\w:-]+)/g)].map((match) => match[1]);
	assert.deepEqual(scripts, ["generate-licenses", "i18n:metadata"]);
	assert.doesNotMatch(webappDockerfile, /(?:^|\s)bun run --filter/m, "package scripts run with --bun so node shebangs run on Bun");

	const manifests = Object.fromEntries(
		await Promise.all(["webapp", "marketing"].map(async (app) => [app, JSON.parse(await readRepoFile(`apps/${app}/package.json`))])),
	);
	for (const [app, name] of [["webapp", "generate-licenses"], ["webapp", "i18n:metadata"], ["marketing", "build"]]) {
		assert.doesNotMatch(manifests[app].scripts[name], /(?:^|[\s&;(])node\s/, `${app} ${name} must not call node`);
	}
});

test("webapp builds use pinned tools instead of ad hoc downloads", async () => {
	const webappPackage = JSON.parse(await readRepoFile("apps/webapp/package.json"));

	assert.equal(webappPackage.devDependencies["license-report"], "6.8.6");
	assert.match(webappPackage.scripts["generate-licenses"], /&& license-report --only=prod /);
	assert.match(webappPackage.scripts["auth:generate"], /^bunx auth@1\.7\.27 generate /);
});

test("tsx is retired: TypeScript scripts run on Bun", async () => {
	for (const manifestPath of ["package.json", "apps/webapp/package.json"]) {
		const manifest = JSON.parse(await readRepoFile(manifestPath));
		for (const field of ["dependencies", "devDependencies"]) {
			assert.equal(manifest[field]?.tsx, undefined, `${manifestPath} ${field} must not list tsx`);
		}
		for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
			assert.doesNotMatch(script, /\btsx\b/, `${manifestPath} script ${name} must not run tsx`);
		}
	}
});

test("SCIM uses the upstream Better Auth release without a local patch", async () => {
	const [rootPackage, webappPackageJsonText] = await Promise.all([
		readRootPackage(),
		fs.readFile(new URL("../../apps/webapp/package.json", import.meta.url), "utf8"),
	]);
	const webappPackageJson = JSON.parse(webappPackageJsonText);

	assert.doesNotMatch(JSON.stringify(rootPackage.patchedDependencies), /@better-auth\/scim@/);
	const betterAuthVersion = webappPackageJson.dependencies["better-auth"];
	assert.match(betterAuthVersion, /^\d+\.\d+\.\d+$/);
	for (const dependency of [
		"better-auth",
		"@better-auth/api-key",
		"@better-auth/drizzle-adapter",
		"@better-auth/passkey",
		"@better-auth/scim",
		"@better-auth/sso",
	]) {
		assert.equal(webappPackageJson.dependencies[dependency], betterAuthVersion);
	}
});

const readDockerfile = async (dockerfile) =>
	(await fs.readFile(new URL(`../${dockerfile}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
/** The stage that `docker build` without `--target` produces: everything after the last FROM. */
const finalStage = (contents) => contents.slice(contents.lastIndexOf("\nFROM "));
const HTTP_HEALTHCHECKS = {
	"Dockerfile.webapp": "http://127.0.0.1:3000/api/health",
	"Dockerfile.docs": "http://127.0.0.1:3001",
	"Dockerfile.marketing": "http://127.0.0.1:3000",
};

test("Dockerfiles run on the pinned Debian Bun slim image with no Node fallback", async () => {
	const rootPackage = await readRootPackage();
	const bunVersion = rootPackage.packageManager.slice("bun@".length);

	for (const dockerfile of DOCKERFILES) {
		const contents = await readDockerfile(dockerfile);

		assert.match(contents, new RegExp(`^ARG BUN_VERSION=${bunVersion.replaceAll(".", "\\.")}$`, "m"), `${dockerfile} must pin the workspace Bun version`);
		const bases = [...contents.matchAll(/^FROM (\S+)/gm)].map((match) => match[1]);
		assert.equal(bases.filter((image) => image.includes(":")).length, 1, `${dockerfile} must start from exactly one external image`);
		assert.ok(bases.includes("oven/bun:${BUN_VERSION}-slim"), `${dockerfile} must build on oven/bun slim`);
		assert.doesNotMatch(contents, /NODE_VERSION|FROM node:|-alpine\b|\bapk\b|libc6-compat/, `${dockerfile} must not keep a Node or Alpine runtime`);
		assert.match(contents, /apt-get install -y --no-install-recommends ca-certificates tini/, `${dockerfile} must install CA certificates and Debian tini`);
		assert.match(contents, /rm -rf [^\n]*\/usr\/local\/bun-node-fallback-bin/, `${dockerfile} must remove the node -> bun fallback`);
		assert.match(contents, /^ENV PATH=\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin /m, `${dockerfile} must drop the fallback directory from PATH`);
		assert.match(contents, /^\s+TZ=UTC \\$/m, `${dockerfile} must run in UTC`);
		assert.match(contents, /^\s+PGOPTIONS="-c timezone=UTC"$/m, `${dockerfile} must pin the PostgreSQL session zone`);
		assert.doesNotMatch(contents, /\bcurl\b|\btsx\b|TSX_VERSION/, `${dockerfile} must not carry curl or tsx`);
		assert.doesNotMatch(contents, /^(?:RUN|CMD|ENTRYPOINT|HEALTHCHECK)\b[^\n]*(?:\\\n[^\n]*)*["\s]node\b(?![_\-/.])/gm, `${dockerfile} must never run node`);
		assert.doesNotMatch(contents, /\bpnpm\b|PNPM_|\bcorepack\b|npm install --global/, `${dockerfile} must not install or invoke pnpm`);

		const runtime = finalStage(contents);
		assert.match(runtime, /^ENTRYPOINT \["\/usr\/bin\/tini", "--"\]$/m, `${dockerfile} must run tini as PID 1`);
		assert.match(runtime, /^USER 1000:1000$/m, `${dockerfile} must run as UID/GID 1000`);
		assert.match(runtime, /^\s*(?:ENV )?HOME=\/tmp\b/m, `${dockerfile} must point HOME at /tmp`);
		assert.match(runtime, /^\s*TMPDIR=\/tmp$/m, `${dockerfile} must point TMPDIR at /tmp`);
		assert.doesNotMatch(runtime, /--chown|\bchown\b|adduser|addgroup|useradd/, `${dockerfile} must keep application files root-owned and world-readable`);
		assert.match(runtime, /^CMD \["bun", /m, `${dockerfile} must start on Bun`);
		// The built image itself is checked: no node/tsx/curl on PATH, no tsx package installed transitively.
		assert.match(
			runtime,
			/^RUN --mount=type=bind,source=docker\/scripts\/verify-runtime-image\.mjs,target=\/tmp\/verify-runtime-image\.mjs \\\n\s+bun \/tmp\/verify-runtime-image\.mjs \/app$/m,
			`${dockerfile} must verify its built runtime`,
		);
		assert.ok(
			runtime.lastIndexOf("verify-runtime-image.mjs /app") > runtime.lastIndexOf("\nCOPY "),
			`${dockerfile} must verify after copying its runtime files`,
		);
		// As UID 1000, so the check also proves the runtime user can read the application tree.
		assert.ok(
			runtime.lastIndexOf("verify-runtime-image.mjs /app") > runtime.indexOf("\nUSER 1000:1000\n"),
			`${dockerfile} must verify as the runtime user`,
		);
		const healthcheck = runtime.match(/^HEALTHCHECK [^\n]*\\\n\s+CMD (\[.*\])$/m)?.[1];
		if (HTTP_HEALTHCHECKS[dockerfile]) {
			const command = JSON.parse(healthcheck ?? "null");
			assert.deepEqual(command?.slice(0, 3), ["bun", "--no-env-file", "-e"], `${dockerfile} must check health with Bun fetch`);
			assert.match(command[3], new RegExp(`^fetch\\('${HTTP_HEALTHCHECKS[dockerfile].replaceAll(".", "\\.")}', \\{ signal: AbortSignal\\.timeout\\(4000\\) \\}\\)`));
			assert.match(command[3], /process\.exit\(r\.ok \? 0 : 1\), \(\) => process\.exit\(1\)/);
		} else if (dockerfile !== "Dockerfile.worker") {
			assert.equal(healthcheck, undefined, `${dockerfile} is a one-shot job without a healthcheck`);
		}
		for (const install of contents.matchAll(/^RUN [^\n]*(?:\\\n[^\n]*)*\bbun install\b[^\n]*/gm)) {
			assert.match(install[0], /--mount=type=cache,id=bun-cache,target=\/root\/\.bun\/install\/cache/, `${dockerfile} Bun installs must use the bun-cache mount`);
			assert.match(install[0], /--frozen-lockfile/, `${dockerfile} Bun installs must be frozen`);
			assert.doesNotMatch(install[0], /--lockfile-only/, `${dockerfile} must not regenerate the lockfile before installing`);
		}
	}
});

test("web Dockerfiles prune with the pinned Turborepo version", async () => {
	const rootPackage = await readRootPackage();
	assert.equal(rootPackage.devDependencies.turbo, "2.11.13");

	for (const dockerfile of ["Dockerfile.docs", "Dockerfile.marketing", "Dockerfile.webapp"]) {
		const contents = await fs.readFile(new URL(`../${dockerfile}`, import.meta.url), "utf8");
		assert.match(contents, /^ARG TURBO_VERSION=2\.11\.13$/m, `${dockerfile} must pin Turborepo`);
		assert.match(contents, /bunx turbo@\$\{TURBO_VERSION\} prune \w+ --docker/, `${dockerfile} must prune with the pinned Turborepo`);
		assert.match(contents, /^COPY package\.json bun\.lock bunfig\.toml turbo\.json \.\/$/m, `${dockerfile} must prune from the Bun workspace`);
		assert.match(contents, /COPY --from=[\w-]+ \/app\/out\/bun\.lock \.\//, `${dockerfile} must install from the pruned Bun lockfile`);
	}
});

test("the docs production server never regenerates Fumadocs sources on its read-only root", async () => {
	const { default: nextConfig } = await import("../../apps/docs/next.config.mjs");
	delete process.env._FUMADOCS_MDX;

	const config = await nextConfig("phase-production-server");

	assert.deepEqual(config, { reactStrictMode: true });
	assert.equal(process.env._FUMADOCS_MDX, undefined, "next start must not start the .source generator");
});

test("docs runs from a clean runtime-base stage", async () => {
	const contents = await readDockerfile("Dockerfile.docs");

	assert.match(contents, /^FROM oven\/bun:\$\{BUN_VERSION\}-slim AS runtime-base$/m);
	assert.match(contents, /^FROM runtime-base AS docs$/m);
	assert.doesNotMatch(finalStage(contents), /--from=docs-pruner|out\/full/);
});

test("standalone webapp image contains only traced server dependencies plus explicit assets", async () => {
	const contents = await readDockerfile("Dockerfile.webapp");
	const runtime = contents.split(" AS webapp\n")[1];
	assert.ok(runtime, "webapp runtime stage exists");
	assert.match(runtime, /\.next\/standalone \.\//);
	assert.match(runtime, /\.next\/static \.\/apps\/webapp\/\.next\/static/);
	assert.match(runtime, /\/public \.\/apps\/webapp\/public/);
	// The standalone verifier resolves sharp, pg, and the Pino OTLP transport under Bun.
	assert.match(runtime, /^RUN bun \/tmp\/verify-standalone\.mjs \/app --native\b/m);
	assert.match(runtime, /CMD \["bun", "server.js"\]/);
	assert.match(contents, /\(cd apps\/webapp && bun --bun next build\)/, "webapp must build Next.js on Bun");
	assert.match(contents, /^\s+bun \/tmp\/docker-scripts\/standalone-runtime-files\.mjs > /m, "runtime file tracing must run on Bun");
	assert.doesNotMatch(runtime, /--from=prod-deps|apps\/webapp\/src|apps\/webapp\/drizzle|next\.config\.ts|bunfig\.toml|bun\.lock/);
	assert.doesNotMatch(contents, /FROM base AS prod-deps/);
	assert.match(contents, /id=bun-cache,target=\/root\/\.bun\/install\/cache/);
	assert.match(contents, /bun install --frozen-lockfile/);
	assert.match(contents, /bun run --filter webapp generate-licenses/);
});

test("marketing and docs start Next.js on Bun without package resolution at startup", async () => {
	for (const [dockerfile, port] of [["Dockerfile.marketing", "3000"], ["Dockerfile.docs", "3001"]]) {
		const contents = await readDockerfile(dockerfile);
		assert.match(contents, /cd apps\/\w+ && bun --bun next build/, `${dockerfile} must build Next.js on Bun`);
		assert.match(
			finalStage(contents),
			new RegExp(`^CMD \\["bun", "--bun", "node_modules/next/dist/bin/next", "start", "-p", "${port}"\\]$`, "m"),
		);
	}
});

test("Next.js runtime Dockerfiles start without package-manager dependency status checks", async () => {
	const dockerfiles = ["Dockerfile.docs", "Dockerfile.webapp"];

	for (const dockerfile of dockerfiles) {
		const contents = await fs.readFile(new URL(`../${dockerfile}`, import.meta.url), "utf8");

		assert.doesNotMatch(
			contents,
			/CMD \["(?:pnpm|bun)", "(?:run", ")?start"\]/,
			`${dockerfile} must not invoke a package manager at runtime`,
		);
	}
});

test("migration image applies migrations without invoking a package manager at runtime", async () => {
	const [dockerfile, runner] = await Promise.all([
		fs.readFile(new URL("../Dockerfile.migration", import.meta.url), "utf8"),
		fs.readFile(new URL("../../apps/webapp/scripts/migrate-with-lock.js", import.meta.url), "utf8"),
	]);
	const runtimeMessage =
		"the migration image must not invoke a package manager at runtime because it may try to repair node_modules without a TTY";

	const cmd = JSON.parse(dockerfile.match(/^CMD (\[.*\])\s*$/m)?.[1] ?? "null");
	assert.deepEqual(cmd, ["bun", "./scripts/migrate-with-lock.js"]);
	assert.doesNotMatch(runner, /\b(?:pnpm|bunx?)\b/, runtimeMessage);

	const migrate = getMigrateCommand({});
	assert.equal(migrate.command, process.execPath);
	assert.equal(migrate.shell, false);
	assert.ok(existsSync(migrate.args[0]), "the drizzle-kit CLI entry point must exist");
	assert.deepEqual(migrate.args.slice(1), ["migrate", "--config", "./drizzle.config.ts"]);
	// The resolved CLI path may sit in Bun's isolated `.bun` store, so compare executable and argument names.
	for (const token of [migrate.command, ...migrate.args]) {
		assert.doesNotMatch(path.basename(token), /^(?:pnpm|pnpx|bun|bunx)\b/, runtimeMessage);
	}
});

test("DRIZZLE_MIGRATE_COMMAND replaces the default migrate command", () => {
	assert.deepEqual(getMigrateCommand({ DRIZZLE_MIGRATE_COMMAND: "echo custom migrate" }), {
		command: "echo custom migrate",
		args: [],
		shell: true,
	});
});

test("font size preferences provide a static server snapshot", async () => {
  const contents = await fs.readFile(
    new URL("../../apps/webapp/src/components/font-size-preference.tsx", import.meta.url),
    "utf8",
  );

  assert.match(
    contents,
    /(?:function\s+getServerFontSizePreference\s*\([^)]*\)(?:\s*:\s*[^{}=]+)?|(?:const|let|var)\s+getServerFontSizePreference\s*=\s*\([^)]*\)(?:\s*:\s*[^{}=]+)?\s*=>)\s*\{\s*return "default";\s*\}/s,
  );
  assert.match(
    contents,
    /useSyncExternalStore\(\s*[^,]+\s*,\s*[^,]+\s*,\s*getServerFontSizePreference\s*,?\s*\)/s,
  );
});


test("docs uses TypeScript 7 supported by its Next.js build", async () => {
	const packageJson = JSON.parse(
		await fs.readFile(new URL("../../apps/docs/package.json", import.meta.url), "utf8"),
	);

	assert.ok(
		Number.parseInt(packageJson.devDependencies.typescript.replace(/^[~^]/, ""), 10) >= 7,
		"Next.js 16.3 supports TypeScript 7",
	);
});

test("marketing and webapp use TypeScript 7 supported by their Next.js builds", async () => {
	for (const app of ["marketing", "webapp"]) {
		const packageJson = JSON.parse(
			await fs.readFile(new URL(`../../apps/${app}/package.json`, import.meta.url), "utf8"),
		);
		const typescript = packageJson.dependencies.typescript ?? packageJson.devDependencies.typescript;

		assert.ok(
			Number.parseInt(typescript.replace(/^[~^]/, ""), 10) >= 7,
			`${app} must use TypeScript 7 with Next.js 16.3`,
		);
	}
});

test("webapp build includes the formatter configuration needed by catalog generation", async () => {
	const dockerfile = await fs.readFile(new URL("../Dockerfile.webapp", import.meta.url), "utf8");
	const workspace = dockerfile.split("FROM deps AS workspace")[1]?.split("FROM workspace AS webapp-builder")[0];
	assert.ok(workspace, "webapp build must inherit the workspace stage");
	assert.match(workspace, /^COPY \.oxfmtrc\.json \.\/$/m);
});

test("app lint and format commands use the shared repository configurations", async () => {
	for (const app of ["marketing", "webapp"]) {
		const manifest = JSON.parse(await fs.readFile(
			new URL(`../../apps/${app}/package.json`, import.meta.url), "utf8",
		));
		for (const [script, configName] of [["lint", ".oxlintrc.json"], ["format:check", ".oxfmtrc.json"]]) {
			const configArgument = manifest.scripts[script].match(/-c\s+(\S+)/)?.[1];
			assert.ok(configArgument, `${app} ${script} must select the shared configuration`);
			const configPath = new URL(`../../apps/${app}/${configArgument}`, import.meta.url);
			assert.equal(configPath.href, new URL(`../../${configName}`, import.meta.url).href);
			JSON.parse(await fs.readFile(configPath, "utf8"));
		}
	}
});

test("collectTarget lists traced worker runtime files and packages", async () => {
	const result = await collectTarget("worker");

  assert.ok(Array.isArray(result.files));
  assert.ok(Array.isArray(result.packages));
  assert.ok(result.files.includes("src/worker.ts"));
	assert.ok(result.files.includes("scripts/obliterate-job-queue.ts"));
	// The deploy backfill of migration 0234 runs from the worker image (#1212).
	assert.ok(result.files.includes("scripts/attach-missing-work-records.ts"));
	assert.ok(
		result.files
			.map((filePath) => filePath.replaceAll("\\", "/"))
			.includes("src/lib/time-record/migration/attach-missing-work-records.ts"),
	);
	// The one-time kiosk seat reconcile runs from the worker image (#1283).
	assert.ok(result.files.includes("scripts/reconcile-kiosk-seats.ts"));
	assert.ok(
		result.files
			.map((filePath) => filePath.replaceAll("\\", "/"))
			.includes("src/lib/billing/kiosk-seat-reconcile.ts"),
	);
	// Every operational script the deployment runbook runs from the worker image (#2326).
	for (const script of [
		"scripts/close-open-work-periods.ts",
		"scripts/repair-work-records-anomalies.ts",
		"scripts/minimise-purged-document-audits.ts",
		"scripts/backfill-former-employees.ts",
		"scripts/backfill-member-employees.ts",
		"scripts/repair-inbox-decision-surcharges.ts",
	]) {
		assert.ok(result.files.includes(script), `worker image must carry ${script}`);
	}
	assert.ok(result.files.includes("tsconfig.json"));
	assert.ok(result.packages.includes("bullmq"));
	assert.ok(result.packages.includes("dotenv"));
	assert.ok(result.files.some((filePath) => filePath.endsWith(".tsx")));
	assert.ok(result.packages.includes("react"));
});

test("the worker installs the Pino OTLP transport that its logger loads by name", async () => {
	const [result, workerPackage, webappPackage] = await Promise.all([
		collectTarget("worker"),
		readRepoFile("docker/targets/worker/package.json").then(JSON.parse),
		readRepoFile("apps/webapp/package.json").then(JSON.parse),
	]);

	assert.ok(result.packages.includes("pino-opentelemetry-transport"));
	assert.ok(!result.files.some((file) => file.startsWith("package:")), "package directives are not files");
	assert.equal(
		workerPackage.dependencies["pino-opentelemetry-transport"],
		webappPackage.dependencies["pino-opentelemetry-transport"],
	);
});

test("package directives are trimmed and must name a package", async (t) => {
	const target = `.tmp-package-directive-${process.pid}`;
	const targetUrl = new URL(`../targets/${target}/`, import.meta.url);
	t.after(() => fs.rm(targetUrl, { recursive: true, force: true }));
	await fs.mkdir(targetUrl, { recursive: true });

	await fs.writeFile(new URL("include.txt", targetUrl), "package:   pino-opentelemetry-transport  \n");
	assert.deepEqual((await collectTarget(target)).packages, ["pino-opentelemetry-transport"]);

	await fs.writeFile(new URL("include.txt", targetUrl), "package:   \n");
	await assert.rejects(collectTarget(target), /include\.txt: "package:" needs a package name/);
});

test("generated worker manifest includes React for TSX email templates", async () => {
	const packageJson = JSON.parse(
		await fs.readFile(new URL("../targets/worker/package.json", import.meta.url), "utf8"),
	);

	assert.ok(packageJson.dependencies.react);
});

test("generated worker manifest uses the webapp temporal-polyfill version", async () => {
	const [webappPackageJsonText, packageJsonText, lockfile] = await Promise.all([
		fs.readFile(new URL("../../apps/webapp/package.json", import.meta.url), "utf8"),
		fs.readFile(new URL("../targets/worker/package.json", import.meta.url), "utf8"),
		fs.readFile(new URL("../targets/worker/bun.lock", import.meta.url), "utf8"),
	]);
	const webappPackageJson = JSON.parse(webappPackageJsonText);
	const packageJson = JSON.parse(packageJsonText);
	const temporalPolyfillVersion = webappPackageJson.dependencies["temporal-polyfill"];

	assert.equal(packageJson.type, "module");
	assert.equal(packageJson.dependencies["temporal-polyfill"], temporalPolyfillVersion);
	assert.ok(lockfile.includes(`"temporal-polyfill": ["temporal-polyfill@${temporalPolyfillVersion}"`));
	assert.doesNotMatch(packageJsonText, /@js-temporal\/polyfill/);
	assert.doesNotMatch(lockfile, /@js-temporal\/polyfill/);
});

test("generated migrated runtime manifests exclude the champion polyfill", async () => {
	const targets = ["worker", "migration", "db-seed"];

	for (const target of targets) {
		const [packageJsonText, lockfile] = await Promise.all([
			fs.readFile(new URL(`../targets/${target}/package.json`, import.meta.url), "utf8"),
			fs.readFile(new URL(`../targets/${target}/bun.lock`, import.meta.url), "utf8"),
		]);

		assert.doesNotMatch(packageJsonText, /@js-temporal\/polyfill/);
		assert.doesNotMatch(lockfile, /@js-temporal\/polyfill/);
	}
});

test("generated schema runtimes include Temporal only when traced", async () => {
	const webappPackageJson = JSON.parse(
		await fs.readFile(new URL("../../apps/webapp/package.json", import.meta.url), "utf8"),
	);
	for (const target of ["migration", "db-seed"]) {
		const [packageJsonText, lockfile, trace] = await Promise.all([
			fs.readFile(new URL(`../targets/${target}/package.json`, import.meta.url), "utf8"),
			fs.readFile(new URL(`../targets/${target}/bun.lock`, import.meta.url), "utf8"),
			collectTarget(target),
		]);
		const packageJson = JSON.parse(packageJsonText);

		assert.equal(
			packageJson.type,
			"module",
			`${target} must execute traced TypeScript as ESM for import-only packages`,
		);
		// The conservative tracer also follows type-only schema imports.
		const tracesTemporal = trace.packages.includes("temporal-polyfill");
		assert.equal(
			packageJson.dependencies["temporal-polyfill"],
			tracesTemporal ? webappPackageJson.dependencies["temporal-polyfill"] : undefined,
		);
		assert.equal(/temporal-polyfill@/.test(lockfile), tracesTemporal);
		assert.doesNotMatch(packageJsonText, /@js-temporal\/polyfill/);
		assert.doesNotMatch(lockfile, /@js-temporal\/polyfill/);
	}
});

test("migration runner uses ESM syntax required by its runtime manifest", async () => {
	const runner = await fs.readFile(
		new URL("../../apps/webapp/scripts/migrate-with-lock.js", import.meta.url),
		"utf8",
	);

	assert.match(runner, /import \{ spawnSync \} from "node:child_process";/);
	assert.match(runner, /import \{ readFileSync \} from "node:fs";/);
	assert.match(runner, /import \{ Client \} from "pg";/);
	assert.doesNotMatch(runner, /\brequire\s*\(/);
});

test("collectTarget lists traced migration runtime files and packages", async () => {
  const result = await collectTarget("migration");
  const files = result.files.map((file) => file.replaceAll("\\", "/"));

  assert.ok(files.includes("scripts/migrate-with-lock.js"));
  // Traced (not listed) files use platform separators.
  assert.ok(files.includes("scripts/drizzle-migrate-command.js"));
  assert.ok(files.includes("scripts/boundary-migration-engine.js"));
  assert.ok(files.includes("scripts/migration-run-summary.js"));
  assert.ok(files.some((file) => file.startsWith("drizzle/") && file.endsWith(".sql")));
  // migrate-with-lock applies migrations with its own engine over drizzle-orm's migration
  // reader; drizzle-kit (which depends on tsx) is only a developer tool (#2326).
  assert.deepEqual(result.packages, ["drizzle-orm", "pg"]);
  assert.ok(!files.includes("drizzle.config.ts"));
});

test("no non-web target installs tsx, directly or transitively", async () => {
	for (const target of NON_WEB_TARGETS) {
		const lockfile = await readRepoFile(`docker/targets/${target}/bun.lock`);
		assert.doesNotMatch(lockfile, /"tsx": \["tsx@/, `docker/targets/${target}/bun.lock must not resolve tsx`);
	}
});

test("migration trace reaches no app runtime packages through schema type imports", async () => {
	const result = await collectTarget("migration");

	for (const packageName of ["next", "pino", "@opentelemetry/api", "country-flag-icons"]) {
		assert.ok(
			!result.packages.includes(packageName),
			`migration must not trace ${packageName}; move schema-referenced types into dependency-free modules`,
		);
	}
});

test("migration trace never loads the validated app env", async () => {
	const result = await collectTarget("migration");

	assert.ok(
		!result.files.some((file) => file.replace(/\\/g, "/") === "src/env.ts"),
		"migration must not trace src/env.ts; the image only receives POSTGRES_* variables",
	);
	assert.ok(!result.packages.includes("@t3-oss/env-nextjs"));
});

test("db-seed validates only the POSTGRES_* settings it uses, not the whole app env", async () => {
	const result = await collectTarget("db-seed");
	const files = result.files.map((file) => file.replaceAll("\\", "/"));

	// The Compose and Kubernetes seed jobs receive only database settings (#2326).
	assert.ok(!files.includes("src/env.ts"), "db-seed must not load the validated app env");
	assert.ok(!files.includes("src/db/index.ts"), "db-seed must not open the app's @/db pool");
	for (const packageName of ["@t3-oss/env-nextjs", "next"]) {
		assert.ok(!result.packages.includes(packageName), `db-seed must not trace ${packageName}`);
	}
	assert.ok(files.includes("src/db/seed/seed-database.ts"));
});

test("collectTarget lists traced db-seed runtime files and packages", async () => {
  const result = await collectTarget("db-seed");

  assert.ok(Array.isArray(result.files));
  assert.ok(Array.isArray(result.packages));
  assert.ok(result.files.includes("src/db/seed/do-seed.ts"));
  assert.ok(result.files.includes("tsconfig.json"));
  assert.ok(result.packages.includes("dotenv"));
  assert.ok(result.packages.includes("drizzle-orm"));
  assert.ok(result.packages.includes("pg"));
});

test("generated non-web manifests are self-contained Bun projects", async () => {
	const rootPackage = await readRootPackage();
	const rootBunfig = (await readRepoFile("bunfig.toml")).replace(/\r\n/g, "\n");

	for (const target of NON_WEB_TARGETS) {
		const [packageJson, bunfig, patches] = await Promise.all([
			readRepoFile(`docker/targets/${target}/package.json`).then(JSON.parse),
			readRepoFile(`docker/targets/${target}/bunfig.toml`),
			fs.readdir(new URL(`../targets/${target}/patches/`, import.meta.url)).catch(() => []),
		]);

		assert.equal(packageJson.packageManager, "bun@1.5.0", target);
		assert.equal(packageJson.pnpm, undefined, target);
		assert.deepEqual(packageJson.trustedDependencies, rootPackage.trustedDependencies, target);
		assert.equal(bunfig.replace(/\r\n/g, "\n"), rootBunfig, `${target} must copy the root Bun install policy`);
		assert.deepEqual(packageJson.overrides, {
			esbuild: "0.25.12",
			pako: "1.0.11",
			uuid: "14.0.3",
			"gcp-metadata@8.1.4>gaxios": "7.3.1",
			"@ts-morph/common@0.27.0>minimatch": "11.0.9",
		}, `${target} must drop web-only type overrides`);

		const applicable = Object.fromEntries(Object.entries(rootPackage.patchedDependencies).filter(
			([key]) => Object.hasOwn(packageJson.dependencies, key.slice(0, key.lastIndexOf("@"))),
		));
		assert.deepEqual(packageJson.patchedDependencies ?? {}, applicable, `${target} must patch exactly its direct patched dependencies`);
		assert.deepEqual(patches.sort(), Object.values(applicable).map((patchPath) => path.basename(patchPath)).sort(), target);
		for (const patchPath of Object.values(applicable)) {
			assert.equal(
				(await readRepoFile(`docker/targets/${target}/${patchPath}`)).replace(/\r\n/g, "\n"),
				(await readRepoFile(patchPath)).replace(/\r\n/g, "\n"),
				`${target} ${patchPath} must match the root patch`,
			);
		}
		for (const retired of ["pnpm-lock.yaml", "pnpm-workspace.yaml"]) {
			assert.equal(existsSync(new URL(`../targets/${target}/${retired}`, import.meta.url)), false, `${target} ${retired} must be retired`);
		}
	}
});

test("patched runtime dependencies reach the targets that install them", async () => {
	const [worker, dbSeed, migration] = await Promise.all(
		["worker", "db-seed", "migration"].map((target) => readRepoFile(`docker/targets/${target}/package.json`).then(JSON.parse)),
	);

	assert.equal(worker.patchedDependencies["next@16.4.6"], "patches/next@16.4.6.patch");
	// Neither installs a patched package any more: migration dropped drizzle-kit and
	// db-seed dropped next with the app env (#2326).
	assert.equal(migration.patchedDependencies, undefined);
	assert.equal(dbSeed.patchedDependencies, undefined);
});

for (const [label, relativePath, mutate] of [
	["dependencies", "package.json", (text) => {
		const stale = JSON.parse(text);
		delete stale.dependencies[Object.keys(stale.dependencies)[0]];
		return `${JSON.stringify(stale, null, 2)}\n`;
	}],
	["install policy", "bunfig.toml", (text) => text.replace("minimumReleaseAge = 86400", "minimumReleaseAge = 0")],
	["patches", "patches/next@16.4.6.patch", (text) => `${text}\n# drift\n`],
]) {
	test(`target manifest check fails when generated ${label} drift`, async () => {
		const fileUrl = new URL(`../targets/worker/${relativePath}`, import.meta.url);
		const original = await fs.readFile(fileUrl, "utf8");

		try {
			await fs.writeFile(fileUrl, mutate(original));
			await assert.rejects(
				checkTargetPackage("worker"),
				(error) => {
					assert.match(error.message, new RegExp(`docker[\\\\/]targets[\\\\/]worker[\\\\/]${relativePath.replace(/[./@]/g, "[\\\\/.@]")}`));
					assert.match(error.message, /bun run docker:sync:non-web-targets/);
					return true;
				},
			);
		} finally {
			await fs.writeFile(fileUrl, original);
		}
	});
}

test("target manifest check passes for committed generated manifests", async () => {
	await execFileAsync(
		process.execPath,
		["docker/scripts/prepare-target-runtime.mjs", "check", "worker", "migration", "db-seed"],
		{
			cwd: new URL("../../", import.meta.url),
		},
	);
});

test("copied worker runtime carries its Bun lockfile, policy, and patches for frozen installs", async () => {
	const outputUrl = new URL("../targets/.tmp-worker-runtime/", import.meta.url);

	try {
		await execFileAsync(process.execPath, [
			"docker/scripts/prepare-target-runtime.mjs",
			"copy",
			"worker",
			fileURLToPath(outputUrl),
		], {
			cwd: new URL("../../", import.meta.url),
		});

		for (const relativePath of ["package.json", "bun.lock", "bunfig.toml", "patches/next@16.4.6.patch"]) {
			assert.equal(
				await fs.readFile(new URL(relativePath, outputUrl), "utf8"),
				await readRepoFile(`docker/targets/worker/${relativePath}`),
				relativePath,
			);
		}
		const packageJson = JSON.parse(await fs.readFile(new URL("package.json", outputUrl), "utf8"));
		assert.equal(packageJson.overrides.esbuild, "0.25.12");
	} finally {
		await fs.rm(outputUrl, { recursive: true, force: true });
	}
});

test("trimmed runtime Dockerfiles copy the Bun project files before a frozen production install", async () => {
	for (const target of NON_WEB_TARGETS) {
		const dockerfile = `Dockerfile.${target}`;
		const contents = await fs.readFile(new URL(`../${dockerfile}`, import.meta.url), "utf8");
		const installIndex = contents.indexOf("bun install --production --frozen-lockfile");

		assert.notEqual(installIndex, -1, `${dockerfile} must run a frozen production install`);
		for (const file of ["package.json", "bun.lock", "bunfig.toml"]) {
			const copyIndex = contents.search(new RegExp(`COPY --from=assembler (?:--chown=\\S+ )?/runtime/${file.replace(".", "\\.")} \\./${file.replace(".", "\\.")}`));
			assert.notEqual(copyIndex, -1, `${dockerfile} must copy ${file}`);
			assert.ok(copyIndex < installIndex, `${dockerfile} must copy ${file} before install`);
		}
		const patchesCopy = contents.indexOf("/runtime/patches ./patches");
		assert.notEqual(patchesCopy, -1, `${dockerfile} must copy target patches`);
		assert.ok(patchesCopy < installIndex, `${dockerfile} must copy patches before install`);
	}
});

test("worker image and manifest start through the server-only preload", async () => {
	const [result, dockerfile, workerManifest] = await Promise.all([
		collectTarget("worker"),
		fs.readFile(new URL("../Dockerfile.worker", import.meta.url), "utf8"),
		fs.readFile(new URL("../../deploy/k8s/worker.yaml", import.meta.url), "utf8"),
	]);

	assert.ok(result.files.includes("src/worker-preload.mjs"));
	assert.match(
		dockerfile,
		/CMD \["bun", "--preload", "\.\/src\/worker-preload\.mjs", "src\/worker\.ts"\]/,
	);
	// The reference manifest inherits the image ENTRYPOINT and CMD.
	assert.doesNotMatch(workerManifest, /^ {10}(?:command|args):/m);
});

test("worker image checks its liveness with the checked-in Redis healthcheck script", async () => {
	const [result, dockerfile] = await Promise.all([
		collectTarget("worker"),
		fs.readFile(new URL("../Dockerfile.worker", import.meta.url), "utf8"),
	]);

	const files = result.files.map((file) => file.replaceAll("\\", "/"));
	assert.ok(files.includes("scripts/worker-healthcheck.ts"));
	assert.ok(files.includes("src/lib/worker-healthcheck.ts"));
	assert.ok(files.includes("src/lib/redis-config.ts"));
	assert.match(
		dockerfile,
		/HEALTHCHECK [^\n]*\\\r?\n\s+CMD \["bun", "--no-env-file", "scripts\/worker-healthcheck\.ts"\]/,
	);
	assert.doesNotMatch(dockerfile, /VALKEY_/);
	assert.doesNotMatch(dockerfile, /node -e/);
});

test("worker target and image carry no sharp or libvips", async () => {
	const [result, workerPackage, dockerfile] = await Promise.all([
		collectTarget("worker"),
		fs.readFile(new URL("../targets/worker/package.json", import.meta.url), "utf8").then(JSON.parse),
		fs.readFile(new URL("../Dockerfile.worker", import.meta.url), "utf8"),
	]);

	// The receipt cleanup job deletes receipt objects without loading the preview renderer.
	assert.ok(!result.packages.includes("sharp"), "no worker module imports sharp");
	assert.ok(
		!result.files.some((file) => file.replaceAll("\\", "/") === "src/lib/travel-expenses/receipt-preview.ts"),
		"the worker never loads the receipt preview renderer",
	);
	assert.equal(workerPackage.dependencies.sharp, undefined);
	// next still lists sharp as an optional dependency, so the image installs without optional packages.
	assert.match(dockerfile, /bun install --production --frozen-lockfile --omit=optional\b/);
});

test("production worker and migration manifests use the trimmed runtime layout", async () => {
  const [workerManifest, migrationManifest] = await Promise.all([
    fs.readFile(new URL("../../deploy/k8s/worker.yaml", import.meta.url), "utf8"),
    fs.readFile(new URL("../../deploy/k8s/migration.yaml", import.meta.url), "utf8"),
  ]);

  assert.match(workerManifest, /workingDir:\s+\/app\b/);
  assert.doesNotMatch(workerManifest, /workingDir:\s+\/app\/apps\/webapp\b/);

  assert.match(migrationManifest, /workingDir:\s+\/app\b/);
  assert.doesNotMatch(migrationManifest, /workingDir:\s+\/app\/apps\/webapp\b/);
});

// /tmp holds only Bun and library scratch files; the reference limits bound runaway writes.
const K8S_WORKLOADS = {
	webapp: { redis: true, tmpLimit: "256Mi" },
	worker: { redis: true, tmpLimit: "256Mi" },
	migration: { redis: false, tmpLimit: "64Mi" },
	"db-seed": { redis: false, tmpLimit: "64Mi" },
};

test("reference Kubernetes workloads run the Bun images as UID 1000 on a read-only root", async () => {
	for (const [workload, { redis, tmpLimit }] of Object.entries(K8S_WORKLOADS)) {
		const manifest = (await readRepoFile(`deploy/k8s/${workload}.yaml`)).replace(/\r\n/g, "\n");
		const pod = manifest.split("\n---\n")[0];

		for (const field of ["runAsUser", "runAsGroup", "fsGroup"]) {
			assert.match(pod, new RegExp(`^\\s+${field}: 1000$`, "m"), `${workload} ${field}`);
		}
		assert.match(pod, /^\s+runAsNonRoot: true$/m, workload);
		assert.doesNotMatch(pod, /^ {10}(?:command|args):/m, `${workload} must inherit the image ENTRYPOINT and CMD`);
		assert.doesNotMatch(pod, /\b(?:node|tsx|curl)\b/, `${workload} must not run node, tsx, or curl`);
		assert.match(pod, /^\s+readOnlyRootFilesystem: true$/m, workload);
		assert.match(pod, /- name: tmp\n\s+mountPath: \/tmp\n/, `${workload} must mount /tmp`);
		assert.match(pod, new RegExp(`- name: tmp\\n\\s+emptyDir:\\n\\s+sizeLimit: ${tmpLimit}\\n`), `${workload} must back /tmp with a bounded emptyDir`);
		for (const [name, value] of [["HOME", "/tmp"], ["TMPDIR", "/tmp"]]) {
			assert.match(pod, new RegExp(`- name: ${name}\\n\\s+value: "${value}"\\n`), `${workload} ${name}`);
		}
		assert.equal(
			/- name: REDIS_USERNAME\n\s+valueFrom:\n\s+secretKeyRef:\n\s+name: z8-secrets\n\s+key: redis-username\n\s+optional: true\n/.test(pod),
			redis,
			`${workload} optional REDIS_USERNAME`,
		);
	}

	const worker = (await readRepoFile("deploy/k8s/worker.yaml")).replace(/\r\n/g, "\n");
	assert.match(
		worker,
		/livenessProbe:\n\s+exec:\n\s+command:\n\s+- bun\n\s+- --no-env-file\n\s+- scripts\/worker-healthcheck\.ts\n/,
		"the worker liveness probe runs the checked-in Redis healthcheck",
	);
	assert.doesNotMatch(worker, /VALKEY_|require\('ioredis'\)/);
});

test("the self-hosted Compose stack runs the Bun images as UID 1000 on a read-only root", async () => {
	const compose = (await readRepoFile("deploy/compose/docker-compose.yml")).replace(/\r\n/g, "\n");
	const service = (name) => compose.split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/)[0];

	for (const name of ["migration", "db-seed", "webapp", "docs", "worker"]) {
		const definition = service(name);
		assert.ok(definition, `${name} service exists`);
		assert.match(definition, /^ {4}user: "1000:1000"$/m, `${name} user`);
		assert.match(definition, /^ {4}read_only: true$/m, `${name} read-only root`);
		assert.match(definition, /^ {4}tmpfs:\n {6}- \/tmp\n/m, `${name} /tmp tmpfs`);
		assert.match(definition, /^ {6}HOME: \/tmp$/m, `${name} HOME`);
		assert.match(definition, /^ {6}TMPDIR: \/tmp$/m, `${name} TMPDIR`);
		assert.doesNotMatch(definition, /^ {4}(?:command|entrypoint):/m, `${name} must inherit the image ENTRYPOINT and CMD`);
		assert.doesNotMatch(definition, /\bcurl\b|\bnode\b|\btsx\b/, `${name} must not run curl, node, or tsx`);
	}
	for (const name of ["webapp", "worker"]) {
		assert.match(service(name), /^ {6}REDIS_USERNAME: \$\{REDIS_USERNAME:-\}$/m, `${name} optional REDIS_USERNAME`);
	}
	for (const [name, url] of [["webapp", "http://127.0.0.1:3000/api/health"], ["docs", "http://127.0.0.1:3001"]]) {
		const test = JSON.parse(service(name).match(/^ {6}test: (\[.*\])$/m)?.[1] ?? "null");
		assert.deepEqual(test?.slice(0, 4), ["CMD", "bun", "--no-env-file", "-e"], `${name} healthcheck runs Bun fetch`);
		assert.ok(test[4].startsWith(`fetch('${url}'`), `${name} healthcheck URL`);
	}
	// The seed job reaches the database through PgBouncer, so `up db-seed` must start it.
	assert.match(service("db-seed"), /^ {4}depends_on:\n(?: {6}.+\n)*? {6}pgbouncer:\n {8}condition: service_started$/m);
	// The worker inherits the image HEALTHCHECK (the checked-in Redis healthcheck script).
	assert.doesNotMatch(service("worker"), /^ {4}healthcheck:/m);
});

test("the worker gets the main address and license for the usage report (#2382)", async () => {
	const [compose, worker] = (
		await Promise.all([readRepoFile("deploy/compose/docker-compose.yml"), readRepoFile("deploy/k8s/worker.yaml")])
	).map((manifest) => manifest.replace(/\r\n/g, "\n"));
	const composeWorker = compose.split("\n  worker:\n")[1].split(/\n  [\w-]+:\n/)[0];

	for (const [name, key] of [
		["BETTER_AUTH_URL", "auth-url"],
		["NEXT_PUBLIC_APP_URL", "app-url"],
		["LICENSE_TYPE", "license-type"],
		["TELEMETRY_ENABLED", "telemetry-enabled"],
	]) {
		assert.match(composeWorker, new RegExp(`^ {6}${name}: \\$\\{${name}:`, "m"), `Compose worker ${name}`);
		assert.match(
			worker,
			new RegExp(`- name: ${name}\\n\\s+valueFrom:\\n\\s+configMapKeyRef:\\n\\s+name: z8-config\\n\\s+key: ${key}\\n`),
			`Kubernetes worker ${name}`,
		);
	}
});

test("the webapp gets the license, which turns the fair use notice off (#2383)", async () => {
	const [compose, webapp] = (
		await Promise.all([readRepoFile("deploy/compose/docker-compose.yml"), readRepoFile("deploy/k8s/webapp.yaml")])
	).map((manifest) => manifest.replace(/\r\n/g, "\n"));
	const composeWebapp = compose.split("\n  webapp:\n")[1].split(/\n  [\w-]+:\n/)[0];

	assert.match(composeWebapp, /^ {6}LICENSE_TYPE: \$\{LICENSE_TYPE:/m);
	assert.match(
		webapp,
		/- name: LICENSE_TYPE\n\s+valueFrom:\n\s+configMapKeyRef:\n\s+name: z8-config\n\s+key: license-type\n/,
	);
});

test("Kustomize never applies placeholder authentication secrets", async () => {
	const [kustomization, secretTemplate] = await Promise.all([
		fs.readFile(new URL("../../deploy/k8s/kustomization.yaml", import.meta.url), "utf8"),
		fs.readFile(new URL("../../deploy/k8s/secret.yaml", import.meta.url), "utf8"),
	]);

	assert.doesNotMatch(kustomization, /^\s*-\s+secret\.yaml\s*$/m);
	assert.match(secretTemplate, /^\s+auth-secret:/m);
	assert.match(secretTemplate, /^\s+scim-credential-hash-secret:/m);
});

test("every target installs react and react-dom in the same version (#2366)", async () => {
	for (const target of ["worker", "migration", "db-seed"]) {
		const lock = await fs.readFile(new URL(`../targets/${target}/bun.lock`, import.meta.url), "utf8");
		const versions = (name) =>
			[...lock.matchAll(new RegExp(`\\["${name}@([^"]+)"`, "g"))].map((match) => match[1]);
		const reactDom = versions("react-dom");
		if (target === "worker") assert.equal(reactDom.length, 1);
		for (const version of reactDom) assert.deepEqual(versions("react"), [version], target);
	}
});

test("the images that send emails render one while they are built (#2366)", async () => {
	for (const [name, root] of [
		["webapp", "/app/apps/webapp"],
		["worker", "/app"],
	]) {
		const dockerfile = await fs.readFile(new URL(`../Dockerfile.${name}`, import.meta.url), "utf8");
		const runtime = dockerfile.slice(dockerfile.lastIndexOf("USER 1000:1000"));
		assert.match(runtime, new RegExp(`bun /tmp/verify-email-rendering\\.mjs ${root}\\r?\\n`));
	}
});
