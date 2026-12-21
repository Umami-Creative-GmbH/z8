import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const WEBAPP_ROOT = path.join(REPO_ROOT, "apps", "webapp");
const TARGETS_ROOT = path.join(REPO_ROOT, "docker", "targets");
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];
const IMPORT_PATTERN = /(?:import|export)\s+(?:[^\"']+?\s+from\s+)?[\"']([^\"']+)[\"']|import\(\s*[\"']([^\"']+)[\"']\s*\)|require\(\s*[\"']([^\"']+)[\"']\s*\)/g;
const NON_WEB_OVERRIDE_EXCLUSIONS = new Set(["@types/react", "@types/react-dom"]);
const SYNC_COMMAND = "bun run docker:sync:non-web-targets";

function toPackageName(specifier) {
  if (specifier.startsWith("node:")) return null;
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0];
}

/** `drizzle-kit@0.31.11` -> `drizzle-kit`, `@scope/pkg@1.0.0` -> `@scope/pkg`. */
function patchedPackageName(patchKey) {
  return patchKey.slice(0, patchKey.lastIndexOf("@"));
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

function targetOverrides(rootPackage) {
  return Object.fromEntries(
    Object.entries(rootPackage.overrides ?? {}).filter(
      ([packageName]) => !NON_WEB_OVERRIDE_EXCLUSIONS.has(packageName),
    ),
  );
}

/** Root patches whose package the target installs directly. */
function targetPatchedDependencies(rootPackage, dependencies) {
  return Object.fromEntries(
    Object.entries(rootPackage.patchedDependencies ?? {}).filter(([patchKey]) =>
      Object.hasOwn(dependencies, patchedPackageName(patchKey)),
    ),
  );
}

async function readIncludeManifest(target) {
  const manifestPath = path.join(TARGETS_ROOT, target, "include.txt");
  const text = await fs.readFile(manifestPath, "utf8");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

async function resolveFile(baseDir, specifier) {
  const raw = path.resolve(baseDir, specifier);
  const candidates = [
    raw,
    ...SOURCE_EXTENSIONS.map((extension) => `${raw}${extension}`),
    ...SOURCE_EXTENSIONS.map((extension) => path.join(raw, `index${extension}`)),
  ];

  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) {
      continue;
    }

    const stats = await fs.stat(candidate);
    if (stats.isFile()) {
      return candidate;
    }
  }

  throw new Error(`Unable to resolve local import: ${specifier} from ${baseDir}`);
}

async function listFilesRecursively(directoryPath) {
  const entries = await fs.readdir(directoryPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(entryPath)));
      continue;
    }
    files.push(entryPath);
  }

  return files;
}

export async function collectTarget(target) {
  const includeEntries = await readIncludeManifest(target);
  const visitedFiles = new Set();
  const explicitFiles = new Set();
  const externalPackages = new Set();

  async function visitFile(absoluteFilePath) {
    const relativePath = path.relative(WEBAPP_ROOT, absoluteFilePath);
    if (visitedFiles.has(relativePath)) return;
    visitedFiles.add(relativePath);

    const source = await fs.readFile(absoluteFilePath, "utf8");
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier) continue;

      if (specifier.startsWith("@/")) {
        const resolved = await resolveFile(path.join(WEBAPP_ROOT, "src"), specifier.slice(2));
        await visitFile(resolved);
        continue;
      }

      if (specifier.startsWith(".")) {
        const resolved = await resolveFile(path.dirname(absoluteFilePath), specifier);
        await visitFile(resolved);
        continue;
      }

      const packageName = toPackageName(specifier);
      if (packageName) externalPackages.add(packageName);
    }
  }

  for (const includeEntry of includeEntries) {
    // `package:<name>` installs a package the code loads by name only, such as a Pino transport.
    if (includeEntry.startsWith("package:")) {
      const packageName = includeEntry.slice("package:".length).trim();
      if (!packageName) {
        throw new Error(`docker/targets/${target}/include.txt: "package:" needs a package name`);
      }
      externalPackages.add(packageName);
      continue;
    }
    const absoluteEntryPath = path.join(WEBAPP_ROOT, includeEntry);
    const stats = await fs.stat(absoluteEntryPath);

    if (stats.isDirectory()) {
      const files = await listFilesRecursively(absoluteEntryPath);
      for (const absoluteFilePath of files) {
        explicitFiles.add(path.relative(WEBAPP_ROOT, absoluteFilePath));
        await visitFile(absoluteFilePath);
      }
      continue;
    }

    explicitFiles.add(includeEntry);
    await visitFile(absoluteEntryPath);
  }

  return {
    files: [...new Set([...explicitFiles, ...visitedFiles])].sort(),
    packages: [...externalPackages].sort(),
  };
}

/**
 * Every generated file of a target except its lockfile, relative to the target directory.
 * The lockfile is produced by `bun install --lockfile-only` from these files.
 */
async function generateTargetFiles(target) {
  const rootPackage = await readJson(path.join(REPO_ROOT, "package.json"));
  const rootBunfig = await fs.readFile(path.join(REPO_ROOT, "bunfig.toml"), "utf8");
  const webappPackage = await readJson(path.join(WEBAPP_ROOT, "package.json"));
  const { packages } = await collectTarget(target);
  const dependencyEntries = packages.map((packageName) => {
    const version =
      webappPackage.dependencies?.[packageName] ?? webappPackage.devDependencies?.[packageName];

    if (!version) {
      throw new Error(`Package ${packageName} is imported by ${target} but missing from apps/webapp/package.json`);
    }

    return [packageName, version];
  });
  const dependencies = Object.fromEntries(dependencyEntries);
  const overrides = targetOverrides(rootPackage);
  const patchedDependencies = targetPatchedDependencies(rootPackage, dependencies);

  const targetPackage = {
    name: `@z8-target/${target}`,
    private: true,
    type: "module",
    packageManager: rootPackage.packageManager,
    dependencies,
    trustedDependencies: rootPackage.trustedDependencies ?? [],
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    ...(Object.keys(patchedDependencies).length > 0 ? { patchedDependencies } : {}),
  };

  const files = new Map([
    ["package.json", `${JSON.stringify(targetPackage, null, "\t")}\n`],
    ["bunfig.toml", rootBunfig.replace(/\r\n/g, "\n")],
  ]);
  for (const patchPath of Object.values(patchedDependencies)) {
    const contents = await fs.readFile(path.join(REPO_ROOT, patchPath), "utf8");
    files.set(patchPath, contents.replace(/\r\n/g, "\n"));
  }
  return files;
}

async function listTargetPatches(target) {
  const patchesDir = path.join(TARGETS_ROOT, target, "patches");
  if (!(await pathExists(patchesDir))) return [];
  return (await fs.readdir(patchesDir)).map((name) => `patches/${name}`);
}

async function writeTargetPackage(target) {
  const targetDir = path.join(TARGETS_ROOT, target);
  const files = await generateTargetFiles(target);

  await fs.rm(path.join(targetDir, "patches"), { recursive: true, force: true });
  for (const [relativePath, contents] of files) {
    const outputPath = path.join(targetDir, relativePath);
    await ensureDir(path.dirname(outputPath));
    await fs.writeFile(outputPath, contents);
  }
  console.log(`wrote ${path.relative(REPO_ROOT, targetDir)}`);
}

export async function checkTargetPackage(target) {
  const targetDir = path.join(TARGETS_ROOT, target);
  const expected = await generateTargetFiles(target);
  const committedPatches = await listTargetPatches(target);
  const driftedFiles = [];

  for (const relativePath of new Set([...expected.keys(), ...committedPatches])) {
    const filePath = path.join(targetDir, relativePath);
    const committed = (await pathExists(filePath)) ? await fs.readFile(filePath, "utf8") : null;
    if (committed?.replace(/\r\n/g, "\n") !== expected.get(relativePath)) {
      driftedFiles.push(path.relative(REPO_ROOT, filePath));
    }
  }

  if (driftedFiles.length > 0) {
    throw new Error(
      [
        `Docker target ${target} generated files are stale:`,
        ...driftedFiles.map((filePath) => `- ${filePath}`),
        `Run ${SYNC_COMMAND} and commit the generated files.`,
      ].join("\n"),
    );
  }
}

/** Regenerates a target's manifest files, then resolves its isolated lockfile. */
async function syncTarget(target) {
  await writeTargetPackage(target);
  const bun = process.env.Z8_BUN_BIN || "bun";
  const result = spawnSync(bun, ["install", "--lockfile-only"], {
    cwd: path.join(TARGETS_ROOT, target),
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`bun install --lockfile-only failed for docker/targets/${target}`);
  }
}

async function copyTargetRuntime(target, outputDirectory) {
  const outputPath = path.resolve(outputDirectory);
  const targetDir = path.join(TARGETS_ROOT, target);
  const { files } = await collectTarget(target);

  await fs.rm(outputPath, { recursive: true, force: true });
  await ensureDir(outputPath);

  for (const relativePath of files) {
    const sourcePath = path.join(WEBAPP_ROOT, relativePath);
    const destinationPath = path.join(outputPath, relativePath);
    await ensureDir(path.dirname(destinationPath));
    await fs.copyFile(sourcePath, destinationPath);
  }

  for (const fileName of ["package.json", "bun.lock", "bunfig.toml"]) {
    await fs.copyFile(path.join(targetDir, fileName), path.join(outputPath, fileName));
  }
  // Always present so Dockerfiles can copy it, even for targets without patches.
  await ensureDir(path.join(outputPath, "patches"));
  for (const patchPath of await listTargetPatches(target)) {
    await fs.copyFile(path.join(targetDir, patchPath), path.join(outputPath, patchPath));
  }
}

async function main() {
  const [command, target, outputDirectory] = process.argv.slice(2);

  if (!command || !target) {
    throw new Error("Usage: node docker/scripts/prepare-target-runtime.mjs <list|manifest|sync|copy|check> <target> [outputDir]");
  }

  if (command === "list") {
    console.log(JSON.stringify(await collectTarget(target), null, 2));
    return;
  }

  if (command === "manifest") {
    await writeTargetPackage(target);
    return;
  }

  if (command === "sync") {
    for (const targetName of process.argv.slice(3)) {
      await syncTarget(targetName);
    }
    return;
  }

  if (command === "copy") {
    if (!outputDirectory) {
      throw new Error("copy requires an output directory");
    }
    await copyTargetRuntime(target, outputDirectory);
    return;
  }

  if (command === "check") {
    const targets = process.argv.slice(3);
    for (const targetName of targets) {
      await checkTargetPackage(targetName);
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
