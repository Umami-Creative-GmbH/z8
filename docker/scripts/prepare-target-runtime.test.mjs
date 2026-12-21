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

test("webapp builds use pinned tools instead of ad hoc downloads", async () => {
	const webappPackage = JSON.parse(await readRepoFile("apps/webapp/package.json"));

	assert.equal(webappPackage.devDependencies["license-report"], "6.8.6");
	assert.match(webappPackage.scripts["generate-licenses"], /&& license-report --only=prod /);
	assert.match(webappPackage.scripts["auth:generate"], /^bunx auth@1\.7\.27 generate /);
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

test("Dockerfiles inject the pinned Bun binary into the Node 26 base", async () => {
	const rootPackage = await readRootPackage();
	const bunVersion = rootPackage.packageManager.slice("bun@".length);

	for (const dockerfile of DOCKERFILES) {
		const contents = await fs.readFile(new URL(`../${dockerfile}`, import.meta.url), "utf8");

		assert.match(contents, /^ARG NODE_VERSION=26$/m, `${dockerfile} keeps Node 26 as its runtime`);
		assert.match(contents, /^FROM node:\$\{NODE_VERSION\}-alpine AS /m, `${dockerfile} keeps the Node 26 Alpine base`);
		assert.match(contents, new RegExp(`^ARG BUN_VERSION=${bunVersion.replaceAll(".", "\\.")}$`, "m"), `${dockerfile} must pin the workspace Bun version`);
		assert.match(contents, /^FROM oven\/bun:\$\{BUN_VERSION\}-alpine AS bun$/m, `${dockerfile} must take Bun from the official Alpine image`);
		assert.match(contents, /^COPY --from=bun \/usr\/local\/bin\/bun \/usr\/local\/bin\/bun$/m, `${dockerfile} must inject bun`);
		assert.match(contents, /ln -s \/usr\/local\/bin\/bun \/usr\/local\/bin\/bunx/, `${dockerfile} must provide bunx`);
		assert.doesNotMatch(contents, /\bpnpm\b|PNPM_|\bcorepack\b|npm install --global/, `${dockerfile} must not install or invoke pnpm`);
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

test("non-root runtime Dockerfiles can run without root-owned workspace paths", async () => {
	const contents = await fs.readFile(new URL("../Dockerfile.docs", import.meta.url), "utf8");

	assert.match(
		contents,
		/(?:^|\n)\s*(?:RUN\s+)?chown(?:\s+-\S+)* [^\n]+ \/app$/m,
		"Dockerfile.docs must make the workspace root writable for its runtime user",
	);
});

test("standalone webapp image contains only traced server dependencies plus explicit assets", async () => {
	const contents = await fs.readFile(new URL("../Dockerfile.webapp", import.meta.url), "utf8");
	const runtime = contents.split(" AS webapp\n")[1] ?? contents.split(" AS webapp\r\n")[1];
	assert.ok(runtime, "webapp runtime stage exists");
	assert.match(runtime, /\.next\/standalone \.\//);
	assert.match(runtime, /\.next\/static \.\/apps\/webapp\/\.next\/static/);
	assert.match(runtime, /\/public \.\/apps\/webapp\/public/);
	assert.match(runtime, /chown app:nodejs \/app/);
	assert.match(runtime, /verify-standalone\.mjs \/app --native/);
	assert.match(runtime, /CMD \["node", "server.js"\]/);
	assert.doesNotMatch(runtime, /--from=prod-deps|apps\/webapp\/src|apps\/webapp\/drizzle|next\.config\.ts|bunfig\.toml|bun\.lock/);
	assert.doesNotMatch(contents, /FROM base AS prod-deps/);
	assert.match(contents, /id=bun-cache,target=\/root\/\.bun\/install\/cache/);
	assert.match(contents, /bun install --frozen-lockfile/);
	assert.match(contents, /bun run --filter webapp generate-licenses/);
});

test("marketing uses the supported Node runtime without package resolution at startup", async () => {
	const contents = await fs.readFile(new URL("../Dockerfile.marketing", import.meta.url), "utf8");
	assert.match(contents, /FROM node:\$\{NODE_VERSION\}-alpine AS marketing-base/);
	// Bun only installs and builds; the runtime stages carry neither the binary nor a Bun command.
	const runtime = contents.replace(/\r\n/g, "\n").split("AS marketing-base\n")[1];
	assert.doesNotMatch(runtime, /oven\/bun|--from=bun\b|\bbunx?\b|CMD \["bun"/);
	assert.match(contents, /CMD \["node", "node_modules\/next\/dist\/bin\/next", "start", "-p", "3000"\]/);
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
	assert.deepEqual(cmd, ["node", "./scripts/migrate-with-lock.js"]);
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

test("docs runtime Dockerfile starts Next.js on the Kubernetes service port", async () => {
	const contents = await fs.readFile(new URL("../Dockerfile.docs", import.meta.url), "utf8");

	assert.match(contents, /CMD \["node", "node_modules\/next\/dist\/bin\/next", "start", "-p", "3001"\]/);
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
	assert.ok(result.files.includes("tsconfig.json"));
	assert.ok(result.packages.includes("bullmq"));
	assert.ok(result.packages.includes("dotenv"));
	assert.ok(result.files.some((filePath) => filePath.endsWith(".tsx")));
	assert.ok(result.packages.includes("react"));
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

  assert.ok(Array.isArray(result.files));
  assert.ok(Array.isArray(result.packages));
  assert.ok(result.files.includes("scripts/migrate-with-lock.js"));
  // Traced (not listed) files use platform separators.
  assert.ok(result.files.map((file) => file.replaceAll("\\", "/")).includes("scripts/drizzle-migrate-command.js"));
  assert.ok(result.files.includes("drizzle.config.ts"));
  assert.ok(result.packages.includes("drizzle-kit"));
  assert.ok(result.packages.includes("pg"));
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

test("collectTarget lists traced db-seed runtime files and packages", async () => {
  const result = await collectTarget("db-seed");

  assert.ok(Array.isArray(result.files));
  assert.ok(Array.isArray(result.packages));
  assert.ok(result.files.includes("src/db/seed/do-seed.ts"));
  assert.ok(result.files.includes("tsconfig.json"));
  assert.ok(result.packages.includes("dotenv"));
  assert.ok(result.packages.includes("pino"));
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
	const [worker, migration] = await Promise.all(
		["worker", "migration"].map((target) => readRepoFile(`docker/targets/${target}/package.json`).then(JSON.parse)),
	);

	assert.equal(worker.patchedDependencies["next@16.4.6"], "patches/next@16.4.6.patch");
	assert.equal(migration.patchedDependencies["drizzle-kit@0.31.11"], "patches/drizzle-kit@0.31.11.patch");
});

for (const [label, relativePath, mutate] of [
	["dependencies", "package.json", (text) => {
		const stale = JSON.parse(text);
		delete stale.dependencies.luxon;
		return `${JSON.stringify(stale, null, 2)}\n`;
	}],
	["install policy", "bunfig.toml", (text) => text.replace("minimumReleaseAge = 86400", "minimumReleaseAge = 0")],
	["patches", "patches/drizzle-kit@0.31.11.patch", (text) => `${text}\n# drift\n`],
]) {
	test(`target manifest check fails when generated ${label} drift`, async () => {
		const fileUrl = new URL(`../targets/migration/${relativePath}`, import.meta.url);
		const original = await fs.readFile(fileUrl, "utf8");

		try {
			await fs.writeFile(fileUrl, mutate(original));
			await assert.rejects(
				checkTargetPackage("migration"),
				(error) => {
					assert.match(error.message, new RegExp(`docker[\\\\/]targets[\\\\/]migration[\\\\/]${relativePath.replace(/[./@]/g, "[\\\\/.@]")}`));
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

test("copied migration runtime carries its Bun lockfile, policy, and patches for frozen installs", async () => {
	const outputUrl = new URL("../targets/.tmp-migration-runtime/", import.meta.url);

	try {
		await execFileAsync(process.execPath, [
			"docker/scripts/prepare-target-runtime.mjs",
			"copy",
			"migration",
			fileURLToPath(outputUrl),
		], {
			cwd: new URL("../../", import.meta.url),
		});

		for (const relativePath of ["package.json", "bun.lock", "bunfig.toml", "patches/drizzle-kit@0.31.11.patch"]) {
			assert.equal(
				await fs.readFile(new URL(relativePath, outputUrl), "utf8"),
				await readRepoFile(`docker/targets/migration/${relativePath}`),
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
		/CMD \["tsx", "--import", "\.\/src\/worker-preload\.mjs", "src\/worker\.ts"\]/,
	);
	assert.match(
		workerManifest,
		/-\s+tsx\s+-\s+--import\s+-\s+\.\/src\/worker-preload\.mjs\s+-\s+src\/worker\.ts/,
	);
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

test("Kustomize never applies placeholder authentication secrets", async () => {
	const [kustomization, secretTemplate] = await Promise.all([
		fs.readFile(new URL("../../deploy/k8s/kustomization.yaml", import.meta.url), "utf8"),
		fs.readFile(new URL("../../deploy/k8s/secret.yaml", import.meta.url), "utf8"),
	]);

	assert.doesNotMatch(kustomization, /^\s*-\s+secret\.yaml\s*$/m);
	assert.match(secretTemplate, /^\s+auth-secret:/m);
	assert.match(secretTemplate, /^\s+scim-credential-hash-secret:/m);
});
