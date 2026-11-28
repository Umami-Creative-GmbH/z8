// Runs the web-app typecheck steps. `src/data/licenses.json` is gitignored and produced by
// `generate-licenses` (which needs network access), so a fresh checkout has no module for
// `src/app/[locale]/licenses/page.tsx` to import. When the generated file is absent, a
// placeholder is written for the duration of the run and removed afterwards. A generated
// file is never touched, so typecheck always checks against the real data when it exists.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webappRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const licensesPath = resolve(webappRoot, "src/data/licenses.json");
const steps = [
	"next typegen",
	"tsc --project tsconfig.typecheck.json --noEmit --incremental false",
	"tsc --project tsconfig.workflow-contracts.json --noEmit --incremental false",
	"tsc --project tsconfig.smoke.json --noEmit --incremental false",
];

const placeholderWritten = !existsSync(licensesPath);
if (placeholderWritten) {
	mkdirSync(dirname(licensesPath), { recursive: true });
	writeFileSync(licensesPath, "[]\n");
}

let status = 0;
try {
	for (const command of steps) {
		const result = spawnSync(command, { cwd: webappRoot, shell: true, stdio: "inherit" });
		if (result.status !== 0) {
			status = result.status ?? 1;
			break;
		}
	}
} finally {
	if (placeholderWritten) rmSync(licensesPath, { force: true });
}
process.exit(status);
