import { verifyReleaseHandoff } from "./verify-release-handoff.mjs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workflowPath = path.resolve(scriptDir, "../../.github/workflows/publish-images.yml");
const webappDockerfilePath = path.resolve(scriptDir, "../../docker/Dockerfile.webapp");

const workflow = await readFile(workflowPath, "utf8");
const webappDockerfile = await readFile(webappDockerfilePath, "utf8");
const errors = [];

function expect(condition, message) {
	if (!condition) {
		errors.push(message);
	}
}

function getJobBlock(jobName) {
	const lines = workflow.split(/\r?\n/);
	const startIndex = lines.findIndex((line) => line === `  ${jobName}:`);
	if (startIndex === -1) {
		return null;
	}

	let endIndex = lines.length;
	for (let index = startIndex + 1; index < lines.length; index += 1) {
		if (/^ {2}[a-z0-9-]+:$/.test(lines[index])) {
			endIndex = index;
			break;
		}
	}

	return lines.slice(startIndex, endIndex).join("\n");
}

function getStepBlock(jobBlock, stepName) {
	const lines = jobBlock.split(/\r?\n/);
	const startIndex = lines.findIndex((line) => line === `      - name: ${stepName}`);
	if (startIndex === -1) {
		return null;
	}

	let endIndex = lines.length;
	for (let index = startIndex + 1; index < lines.length; index += 1) {
		if (lines[index].startsWith("      - name: ")) {
			endIndex = index;
			break;
		}
	}

	return lines.slice(startIndex, endIndex).join("\n");
}

function includesAll(text, snippets, context) {
	for (const snippet of snippets) {
		expect(text.includes(snippet), `${context} missing: ${snippet}`);
	}
}

function getPushBlock() {
	const lines = workflow.split(/\r?\n/);
	const startIndex = lines.findIndex((line) => line === "  push:");
	if (startIndex === -1) {
		return "";
	}

	let endIndex = lines.length;
	for (let index = startIndex + 1; index < lines.length; index += 1) {
		if (/^ {2}[a-zA-Z0-9_-]+:$/.test(lines[index])) {
			endIndex = index;
			break;
		}
	}

	return lines.slice(startIndex, endIndex).join("\n");
}

function getPushPaths(pushBlock) {
	const lines = pushBlock.split(/\r?\n/);
	const startIndex = lines.findIndex((line) => line === "    paths:");
	if (startIndex === -1) {
		return [];
	}

	const paths = [];
	for (let index = startIndex + 1; index < lines.length; index += 1) {
		const line = lines[index];
		const match = line.match(/^ {6}- (?:"([^"]+)"|(.+?))\s*$/);
		if (match) {
			paths.push(match[1] ?? match[2].trim());
			continue;
		}

		if (/^ {0,6}\S/.test(line) || line.trim() === "") {
			break;
		}
	}

	return paths;
}

function expectPushPathFilters(expectedPaths) {
	const pushBlock = getPushBlock();

	includesAll(
		pushBlock,
		["  push:", "    branches:", "      - main", "    tags:", '      - "v*.*.*"', "    paths:"],
		"push trigger path filters",
	);

	const actualPaths = getPushPaths(pushBlock);
	const expectedPathSet = new Set(expectedPaths);
	const actualPathSet = new Set(actualPaths);

	for (const expectedPath of [...expectedPathSet].sort()) {
		expect(actualPathSet.has(expectedPath), `push trigger paths missing: ${expectedPath}`);
	}

	for (const actualPath of [...actualPathSet].sort()) {
		expect(expectedPathSet.has(actualPath), `push trigger paths extra: ${actualPath}`);
	}
}

function getDockerStageBlock(dockerfile, stageName) {
	const lines = dockerfile.split(/\r?\n/);
	const startIndex = lines.findIndex((line) => line.endsWith(` AS ${stageName}`));
	if (startIndex === -1) {
		return null;
	}

	let endIndex = lines.length;
	for (let index = startIndex + 1; index < lines.length; index += 1) {
		if (lines[index].startsWith("FROM ")) {
			endIndex = index;
			break;
		}
	}

	return lines.slice(startIndex, endIndex).join("\n");
}

const publishTargetsJob = getJobBlock("publish-targets");
const publishManifestsJob = getJobBlock("publish-manifests");
const cleanupPackageVersionsJob = getJobBlock("cleanup-package-versions");
const webappRuntimeStage = getDockerStageBlock(webappDockerfile, "webapp");

expect(publishTargetsJob, "Missing publish-targets job");
expect(publishManifestsJob, "Missing publish-manifests job");
expect(webappRuntimeStage, "Dockerfile.webapp missing final webapp stage");

if (webappRuntimeStage) {
	includesAll(
		webappRuntimeStage,
		[
			"ARG NEXT_DEPLOYMENT_ID",
			"ARG BUILD_HASH",
			"ARG NEXT_PUBLIC_BUILD_HASH",
			"ENV NEXT_DEPLOYMENT_ID=${NEXT_DEPLOYMENT_ID}",
			"BUILD_HASH=${BUILD_HASH}",
			"NEXT_PUBLIC_BUILD_HASH=${NEXT_PUBLIC_BUILD_HASH}",
		],
		"Dockerfile.webapp runtime build hash env",
	);
}

const webappBuilderStage = getDockerStageBlock(webappDockerfile, "webapp-builder");
expect(webappBuilderStage, "Dockerfile.webapp missing webapp-builder stage");

if (webappBuilderStage) {
	// Server action IDs are salted with this key at build time; a per-build
	// random key breaks every open tab on each deploy.
	includesAll(
		webappBuilderStage,
		[
			"--mount=type=secret,id=next_server_actions_encryption_key",
			'export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(cat /run/secrets/next_server_actions_encryption_key)"',
		],
		"Dockerfile.webapp build-time server action key",
	);
	expect(
		!webappBuilderStage.includes("ARG NEXT_SERVER_ACTIONS_ENCRYPTION_KEY"),
		"Dockerfile.webapp must pass the server action key as a build secret, not a build arg",
	);
}

expect(!/arm64|ubuntu-24\.04-arm/i.test(workflow), "ARM64 image publishing is paused");

expectPushPathFilters([
	"apps/webapp/**",
	"!apps/webapp/**/*.md",
	"!apps/webapp/**/*.test.ts",
	"!apps/webapp/**/*.test.tsx",
	"!apps/webapp/vitest.config.ts",
	"docker/Dockerfile.webapp",
	"docker/Dockerfile.webapp.dockerignore",
	"docker/Dockerfile.worker",
	"docker/Dockerfile.worker.dockerignore",
	"docker/Dockerfile.migration",
	"docker/Dockerfile.migration.dockerignore",
	"docker/scripts/**",
	"scripts/build.mjs",
	"docker/targets/**",
	"packages/**",
	"patches/**",
	"package.json",
	"bun.lock",
	"bunfig.toml",
	"turbo.json",
]);

if (publishTargetsJob) {
	includesAll(
		publishTargetsJob,
		[
			"name: Restore webapp build mounts",
			"name: Import webapp build mounts",
			"name: Export webapp build mounts",
			"name: Save bounded webapp build mounts",
			"webapp-mounts-v2-${{ matrix.arch }}-",
		],
		"bounded opt-in build mounts",
	);
	// Verify the flag from the actual workflow, including the empty inputs on a push.
	const mountFlag = publishTargetsJob.match(/PERSIST_WEBAPP_MOUNTS: >-\n\s+\$\{\{([\s\S]*?)\}\}/);
	expect(mountFlag, "missing job-level webapp mount flag");
	if (mountFlag) {
		const enabled = new Function("matrix", "github", "vars", "inputs", "return (" + mountFlag[1] + ")");
		const cases = [
			// event, ref, repository flag, manual input, expected for webapp
			["push", "refs/heads/main", "true", undefined, true],
			["push", "refs/heads/main", "false", undefined, false],
			["push", "refs/heads/main", "", undefined, false],
			["push", "refs/tags/v1.0.0", "true", undefined, false],
			["workflow_dispatch", "refs/heads/main", "true", false, false],
			["workflow_dispatch", "refs/heads/main", "false", true, true],
			["workflow_dispatch", "refs/heads/feature", "false", true, true],
			["workflow_dispatch", "refs/tags/v1.0.0", "true", false, false],
			["workflow_dispatch", "refs/tags/v1.0.0", "false", true, true],
		];
		for (const [event_name, ref, globalFlag, manual, expected] of cases) {
			const inputs = manual === undefined ? {} : { persist_build_cache: manual };
			for (const repository of ["z8-webapp", "z8-worker", "z8-migration"]) {
				const actual = enabled({ repository }, { event_name, ref }, { NEXT_BUILD_CACHE_ENABLED: globalFlag }, inputs);
				expect(Boolean(actual) === (repository === "z8-webapp" && expected),
					"unexpected build mount selection: " + [repository, event_name, ref, globalFlag, manual].join(" "));
			}
		}
	}
	const mountsEnabled = "env.PERSIST_WEBAPP_MOUNTS == 'true'";
	for (const [step, condition] of [
		["Restore webapp build mounts", mountsEnabled],
		["Import webapp build mounts", mountsEnabled],
		["Export webapp build mounts", mountsEnabled + " && steps.build_mounts.outputs.cache-hit != 'true'"],
		["Save bounded webapp build mounts", mountsEnabled + " && steps.export_mounts.outcome == 'success' && steps.export_mounts.outputs.cacheable == 'true'"],
	]) {
		expect(getStepBlock(publishTargetsJob, step)?.split("\n").includes("        if: " + condition),
			step + " must respect mount selection and cache state");
	}
	const mountRestore = getStepBlock(publishTargetsJob, "Restore webapp build mounts");
	expect(
		mountRestore?.includes("actions/cache/restore@"),
		"build mounts require explicit host cache restoration",
	);
	expect(
		mountRestore?.includes("hashFiles('bun.lock', 'bunfig.toml'"),
		"build mount cache must distinguish dependency inputs",
	);
	expect(
		/persist_build_cache:\s+description:[^\r\n]+\r?\n\s+type: boolean\s+default: false/.test(
			workflow,
		),
		"build mount persistence must remain opt-in",
	);
	const verifyStep = getStepBlock(publishTargetsJob, "Verify workflow contract");
	expect(verifyStep, "publish-targets missing Verify workflow contract step");

	if (verifyStep) {
		expect(
			verifyStep.includes("run: node scripts/ci/verify-publish-images-workflow.mjs"),
			"publish-targets Verify workflow contract step must run the publish images verifier",
		);
	}

	includesAll(
		publishTargetsJob,
		[
			"name: Publish Target (${{ matrix.repository }} ${{ matrix.arch }})",
			"name: Checkout",
			"uses: docker/setup-buildx-action@",
			"uses: docker/login-action@",
			"name: target-digest-${{ matrix.repository }}-${{ matrix.arch }}",
			'echo "::error::target artifact digest is empty"',
		],
		"publish-targets",
	);

	const includeMatches = [
		...publishTargetsJob.matchAll(
			/repository: (z8-webapp|z8-worker|z8-migration)\n\s+dockerfile: (docker\/Dockerfile\.webapp|docker\/Dockerfile\.worker|docker\/Dockerfile\.migration)\n\s+arch: (amd64|arm64)/g,
		),
	];
	expect(
		includeMatches.length === 3,
		`publish-targets expected 3 matrix entries, found ${includeMatches.length}`,
	);

	const expectedMatrixEntries = new Set([
		"z8-webapp:docker/Dockerfile.webapp:amd64",
		"z8-worker:docker/Dockerfile.worker:amd64",
		"z8-migration:docker/Dockerfile.migration:amd64",
	]);

	for (const match of includeMatches) {
		expectedMatrixEntries.delete(`${match[1]}:${match[2]}:${match[3]}`);
	}

	expect(
		publishTargetsJob.includes("file: ./${{ matrix.dockerfile }}"),
		"publish-targets build step must use file: ./${{ matrix.dockerfile }}",
	);

	includesAll(
		publishTargetsJob,
		[
			"NEXT_DEPLOYMENT_ID=${{ github.sha }}",
			"BUILD_HASH=${{ github.sha }}",
			"NEXT_PUBLIC_BUILD_HASH=${{ github.sha }}",
		],
		"publish-targets build args",
	);

	includesAll(
		publishTargetsJob,
		[
			"secrets: |",
			"next_server_actions_encryption_key=${{ secrets.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY }}",
		],
		"publish-targets build secrets",
	);

	expect(
		!publishTargetsJob.includes("type=gha"),
		"publish-targets must use GHCR registry cache rather than GHA cache to avoid exhausting the 10 GB repo cache quota",
	);
	includesAll(
		publishTargetsJob,
		[
			"cache-from: type=registry,ref=${{ env.REGISTRY }}/${{ env.IMAGE_NAMESPACE }}/${{ matrix.repository }}:buildcache-${{ matrix.arch }}",
			"image-manifest=true,oci-mediatypes=true,compression=zstd",
		],
		"publish-targets registry build cache",
	);

	expect(
		expectedMatrixEntries.size === 0,
		`publish-targets missing matrix entries: ${[...expectedMatrixEntries].join(", ")}`,
	);

	expect(
		!publishTargetsJob.includes("build-shared"),
		"publish-targets still references removed build-shared job",
	);
	expect(
		!publishTargetsJob.includes("shared-runtime-${{ matrix.arch }}"),
		"publish-targets still references shared-runtime artifacts",
	);
	expect(
		!publishTargetsJob.includes("RUNTIME_BASE_IMAGE=${{ env.RUNTIME_BASE_IMAGE }}"),
		"publish-targets still passes shared runtime build arg",
	);
}

if (publishManifestsJob) {
	includesAll(
		publishManifestsJob,
		[
			"name: Publish Manifests (${{ matrix.repository }})",
			"needs: publish-targets",
			"uses: docker/setup-buildx-action@",
			"uses: docker/login-action@",
			"name: target-digest-${{ matrix.repository }}-amd64",
			"uses: docker/metadata-action@",
			"type=raw,value=latest,enable={{is_default_branch}}",
			"type=sha,prefix=sha-",
			"type=semver,pattern=v{{version}}",
			"type=semver,pattern=v{{major}}.{{minor}}",
			"type=semver,pattern=v{{major}}",
			'AMD64_REFERENCE="$(tr -d \'\\n\' < "${DIGEST_ROOT}/targets/amd64/reference.txt")"',
			'"$AMD64_REFERENCE"',
		],
		"publish-manifests",
	);

	expect(
		!publishManifestsJob.includes("if: ${{ false }}"),
		"publish-manifests still has temporary false gate",
	);

	const validateTargetArtifactsStep = getStepBlock(
		publishManifestsJob,
		"Validate target artifacts",
	);
	expect(validateTargetArtifactsStep, "publish-manifests missing Validate target artifacts step");

	if (validateTargetArtifactsStep) {
		includesAll(
			validateTargetArtifactsStep,
			[
				"reference.txt",
				"digest.txt",
				"repository.txt",
				"arch.txt",
				'ARTIFACT_REFERENCE="$(tr -d \'\\n\' < "${artifact_dir}/reference.txt")"',
				'ARTIFACT_DIGEST="$(tr -d \'\\n\' < "${artifact_dir}/digest.txt")"',
				'ARTIFACT_REPOSITORY="$(tr -d \'\\n\' < "${artifact_dir}/repository.txt")"',
				'if [ "${ARTIFACT_REFERENCE}" != "${ARTIFACT_REPOSITORY}@${ARTIFACT_DIGEST}" ]; then',
			],
			"publish-manifests Validate target artifacts",
		);
	}
}

expect(
	!cleanupPackageVersionsJob,
	"cleanup-package-versions must not be present; deleting GHCR package versions can remove child manifests still referenced by multi-arch tags",
);
expect(
	!workflow.includes("actions/delete-package-versions"),
	"workflow must not use actions/delete-package-versions for multi-arch GHCR images",
);

expect(
	!workflow.includes("name: Build Native (${{ matrix.repository }} ${{ matrix.arch }})"),
	"Legacy Build Native job name still present",
);
expect(!workflow.includes("  build-shared:"), "Removed build-shared job still present");
expect(!workflow.includes("file: ./Dockerfile"), "Retired root Dockerfile reference still present");
expect(
	!workflow.includes("SHARED_RUNTIME_REPOSITORY"),
	"Shared runtime repository env still present",
);
expect(
	!workflow.includes("name: digests-${{ matrix.repository }}-${{ matrix.arch }}"),
	"Legacy digest artifact name still present",
);

verifyReleaseHandoff(workflow, "core", "publish-manifests", expect);

if (errors.length > 0) {
	console.error("Publish images workflow contract failed:");
	for (const error of errors) {
		console.error(`- ${error}`);
	}
	process.exit(1);
}

console.log("Publish images workflow contract OK");
