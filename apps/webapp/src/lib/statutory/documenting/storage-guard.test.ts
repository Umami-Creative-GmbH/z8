import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Only the documenting command records a statutory acknowledgement (#2204, "Documenting a finding"
 * in CONTEXT.md): it judges the finding again and records the server's subject and fingerprint, so
 * no other code path may reach acknowledgement storage, nor write its table by hand. Tests and
 * seeds use storage directly as a fixture and are not scanned.
 */

const WEBAPP_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SCANNED_ROOTS = ["src", "scripts"];

/** Files allowed to name the storage write API, each for its own reason. */
const ALLOWED = [
	// Acknowledgement storage itself.
	"src/lib/statutory/acknowledgements.ts",
	// The documenting command.
	"src/lib/statutory/documenting/define-documentation.ts",
	// The statutory barrel re-exports storage's public contract; it calls nothing.
	"src/lib/statutory/index.ts",
];

const FORBIDDEN: Array<{ name: string; pattern: RegExp }> = [
	{
		name: "acknowledgement storage write outside the documenting command",
		pattern: /\b(?:insert|record)StatutoryAcknowledgement\b/,
	},
	{
		name: "hand-written write to the acknowledgement table",
		pattern:
			/\.insert\(\s*contractReviewAcknowledgement\s*\)|insert\s+into\s+"?contract_review_acknowledgement\b/i,
	},
];

/** Tests, test fixtures and seeds: they use storage directly to set the scene. */
function isFixture(path: string): boolean {
	return (
		/\.(?:test|spec)\.tsx?$/.test(path) ||
		path.endsWith(".test.fixture.ts") ||
		/(?:^|\/)(?:__tests__|testing)\//.test(path) ||
		path.startsWith("src/db/seed/")
	);
}

function walk(dir: string, files: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		const fullPath = join(dir, entry);
		if (statSync(fullPath).isDirectory()) {
			if (entry === "node_modules") continue;
			walk(fullPath, files);
		} else if (/\.(?:[cm]?ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) {
			files.push(fullPath);
		}
	}
	return files;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function findStorageWrites(source: string): Array<{ line: number; rule: string }> {
	const found: Array<{ line: number; rule: string }> = [];
	stripComments(source)
		.split("\n")
		.forEach((text, index) => {
			for (const { name, pattern } of FORBIDDEN) {
				if (pattern.test(text)) found.push({ line: index + 1, rule: name });
			}
		});
	return found;
}

describe("statutory acknowledgement storage guard", () => {
	it.each([
		["await recordStatutoryAcknowledgement(db, input);", true],
		["const { record } = await insertStatutoryAcknowledgement(tx, input);", true],
		['import { recordStatutoryAcknowledgement as record } from "@/lib/statutory";', true],
		["await statutory.insertStatutoryAcknowledgement(db, input);", true],
		["await tx.insert(contractReviewAcknowledgement).values(row);", true],
		["await db.insert( contractReviewAcknowledgement )", true],
		['await client.query(`INSERT INTO "contract_review_acknowledgement" (id) VALUES ($1)`);', true],
		["await acknowledgeMinijobExceedance(db, request);", false],
		["await listStatutoryAcknowledgements(db, { organizationId });", false],
		["await db.select().from(contractReviewAcknowledgement);", false],
		["// recordStatutoryAcknowledgement is reserved for the documenting command", false],
		["/* insertStatutoryAcknowledgement(db, input) */", false],
	] as const)("classifies %s", (line, forbidden) => {
		expect(findStorageWrites(line).length > 0).toBe(forbidden);
	});

	it.each([
		["src/lib/statutory/short-term/short-term.integration.test.ts", true],
		["src/components/settings/contracts/reviews.test.tsx", true],
		["src/lib/statutory/__tests__/statutory-domains-acknowledgements.ts", true],
		["src/lib/statutory/youth/testing/youth-seed.ts", true],
		["src/lib/statutory/working-student/working-student.test.fixture.ts", true],
		["src/db/seed/do-seed.ts", true],
		["src/lib/statutory/minijob/acknowledge-minijob-exceedance.ts", false],
		["src/app/[locale]/(app)/settings/contracts/minijob-review-actions.ts", false],
		["scripts/backfill-acknowledgements.ts", false],
	] as const)("treats %s as a fixture: %s", (path, fixture) => {
		expect(isFixture(path)).toBe(fixture);
	});

	it("keeps acknowledgement storage behind the documenting command", () => {
		const offenders: string[] = [];
		for (const root of SCANNED_ROOTS) {
			for (const file of walk(join(WEBAPP_ROOT, root))) {
				const path = relative(WEBAPP_ROOT, file).split(sep).join("/");
				if (isFixture(path) || ALLOWED.includes(path)) continue;
				for (const { line, rule } of findStorageWrites(readFileSync(file, "utf8"))) {
					offenders.push(`${path}:${line} ${rule}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	}, 30_000);
});
