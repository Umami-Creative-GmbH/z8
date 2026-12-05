import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Only the documenting command records a statutory acknowledgement (#2204, "Documenting a finding"
 * in CONTEXT.md): it judges the finding again and records the server's subject and fingerprint, so
 * no other code path may reach acknowledgement storage, nor write its table by hand. Test files
 * (`*.test.*`, `*.spec.*`) set the scene with storage directly and are not scanned; nothing else
 * is exempt, test helpers and seeds included. Deleting rows is no recording: maternity retention
 * erases them (`maternity/retention.ts`).
 */

const WEBAPP_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SCANNED_ROOTS = ["src", "scripts"];

const API_RULE = "acknowledgement storage write outside the documenting command";
const TABLE_RULE = "hand-written write to the acknowledgement table";

/** The rules a file is exempt from, each for its own reason. */
const ALLOWED: Record<string, readonly string[]> = {
	// Acknowledgement storage itself.
	"src/lib/statutory/acknowledgements.ts": [API_RULE, TABLE_RULE],
	// The documenting command.
	"src/lib/statutory/documenting/define-documentation.ts": [API_RULE],
};

/** The statutory barrel may re-export storage's public contract; the rest of it is scanned. */
const BARREL = "src/lib/statutory/index.ts";
const BARREL_REEXPORT = /export\s*\{[^}]*\}\s*from\s*["']\.\/acknowledgements["']\s*;?/g;

const STORAGE_API = /\b(?:insert|record)StatutoryAcknowledgement\b/g;
const TABLE = "contractReviewAcknowledgement";
const SQL_TABLE = "contract_review_acknowledgement";
const ID = String.raw`[A-Za-z_$][\w$]*`;

const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?ts|tsx)$/;
const SOURCE_FILE = /\.(?:[cm]?ts|tsx)$/;

function isTest(path: string): boolean {
	return TEST_FILE.test(path);
}

function walk(dir: string, files: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		const fullPath = join(dir, entry);
		if (statSync(fullPath).isDirectory()) {
			if (entry === "node_modules") continue;
			walk(fullPath, files);
		} else if (SOURCE_FILE.test(entry) && !/\.d\.[cm]?ts$/.test(entry)) {
			files.push(fullPath);
		}
	}
	return files;
}

/** Spaces in place of `text`, its line breaks kept, so offsets and line numbers stay put. */
function blank(text: string): string {
	return text.replace(/[^\n]/g, " ");
}

function stripComments(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, blank)
		.replace(
			/(^|[^:\\])(\/\/[^\n]*)/gm,
			(_match, before: string, comment: string) => `${before}${blank(comment)}`,
		);
}

function escapeIdentifier(name: string): string {
	return name.replace(/\$/g, "\\$");
}

/** The table, alone or as a member (`schema.x`, `schema["x"]`), or a name bound to it. */
function tableReference(aliases: ReadonlySet<string>): string {
	return [
		String.raw`(?:${ID}\s*\??\.\s*)*\b${TABLE}\b`,
		String.raw`${ID}\s*\[\s*["'\`]${TABLE}["'\`]\s*\]`,
		...[...aliases].map((name) => String.raw`(?<![\w$.])${escapeIdentifier(name)}(?![\w$])`),
	].join("|");
}

/**
 * Names bound to the table: an import or export alias, a renaming destructuring, and assignments
 * of the table or of such a name, transitively. Scopes are ignored, so a guard errs strict.
 */
function tableAliases(code: string): Set<string> {
	const aliases = new Set<string>();
	for (const match of code.matchAll(new RegExp(String.raw`\b${TABLE}\s+as\s+(${ID})`, "g"))) {
		aliases.add(match[1]);
	}
	const destructuring = new RegExp(
		String.raw`\b(?:const|let|var)\s*\{[^}]*?["']?\b${TABLE}["']?\s*:\s*(${ID})[^}]*\}\s*=`,
		"g",
	);
	for (const match of code.matchAll(destructuring)) aliases.add(match[1]);
	let known = -1;
	while (known !== aliases.size) {
		known = aliases.size;
		const assignment = new RegExp(
			String.raw`(${ID})\s*=\s*(?:${tableReference(aliases)})(?![\w$]|\s*(?:\??\.|\[|\())`,
			"g",
		);
		for (const match of code.matchAll(assignment)) aliases.add(match[1]);
	}
	return aliases;
}

/** Drizzle inserts, upserts and updates of the table, and SQL that inserts into or updates it. */
function tableWrites(code: string): RegExp[] {
	const table = tableReference(tableAliases(code));
	const method = String.raw`(?:\.\s*(?:insert|update)|\[\s*["'\`](?:insert|update)["'\`]\s*\])`;
	const sqlWrite = String.raw`\b(?:insert\s+into|update|merge\s+into|copy)\s+(?:only\s+)?`;
	return [
		new RegExp(String.raw`${method}\s*\(\s*(?:\(\s*)*(?:${table})(?![\w$])`, "g"),
		new RegExp(String.raw`${sqlWrite}\$\{\s*(?:${table})\s*\}`, "gi"),
		new RegExp(String.raw`${sqlWrite}(?:"?\w+"?\s*\.\s*)?"?${SQL_TABLE}\b`, "gi"),
	];
}

function lineOf(code: string, index: number): number {
	return code.slice(0, index).split("\n").length;
}

/** Storage writes in `source`, the file at `path` (relative to the webapp, `/`-separated). */
function findStorageWrites(source: string, path: string): Array<{ line: number; rule: string }> {
	let code = stripComments(source);
	if (path === BARREL) code = code.replace(BARREL_REEXPORT, blank);
	const allowed = ALLOWED[path] ?? [];
	const rules = [
		{ rule: API_RULE, patterns: [STORAGE_API] },
		{ rule: TABLE_RULE, patterns: tableWrites(code) },
	];
	const found: Array<{ line: number; rule: string }> = [];
	for (const { rule, patterns } of rules) {
		if (allowed.includes(rule)) continue;
		for (const pattern of patterns) {
			for (const match of code.matchAll(pattern)) {
				found.push({ line: lineOf(code, match.index), rule });
			}
		}
	}
	return found.sort((a, b) => a.line - b.line);
}

const SCHEMA_IMPORT = 'import * as schema from "@/db/schema";\n';
const ALIAS_IMPORT = 'import { contractReviewAcknowledgement as acks } from "@/db/schema";\n';

describe("statutory acknowledgement storage guard", () => {
	it.each([
		// The storage write API, however it is reached.
		["await recordStatutoryAcknowledgement(db, input);", true],
		["const { record } = await insertStatutoryAcknowledgement(tx, input);", true],
		['import { recordStatutoryAcknowledgement as record } from "@/lib/statutory";', true],
		["await statutory.insertStatutoryAcknowledgement(db, input);", true],
		["await recordStatutoryAcknowledgement(\n\tdb,\n\tinput,\n);", true],
		// Drizzle writes to the table, wrapped, qualified, aliased.
		["await tx.insert(contractReviewAcknowledgement).values(row);", true],
		["await db.insert( contractReviewAcknowledgement )", true],
		["await db.insert(\n\tcontractReviewAcknowledgement,\n).values(row);", true],
		["await db.insert(contractReviewAcknowledgement,).values(row);", true],
		["await db.insert((contractReviewAcknowledgement as any)).values(row);", true],
		["await db.insert(schema.contractReviewAcknowledgement).values(row);", true],
		[`${SCHEMA_IMPORT}await db.update(schema.contractReviewAcknowledgement).set(patch);`, true],
		[`${SCHEMA_IMPORT}await db.insert(schema["contractReviewAcknowledgement"]).values(row);`, true],
		["await db.update(contractReviewAcknowledgement).set({ note: reason });", true],
		["await db\n\t.update(\n\t\tcontractReviewAcknowledgement,\n\t)\n\t.set(patch);", true],
		[
			"await db.insert(contractReviewAcknowledgement).values(row).onConflictDoUpdate({ target, set });",
			true,
		],
		['await db["insert"](contractReviewAcknowledgement).values(row);', true],
		[`${ALIAS_IMPORT}await tx.insert(acks).values(row);`, true],
		[`${SCHEMA_IMPORT}const acks = schema.contractReviewAcknowledgement;\ntx.insert(acks);`, true],
		[
			`${SCHEMA_IMPORT}const { contractReviewAcknowledgement: acks } = schema;\ntx.update(acks);`,
			true,
		],
		[`${ALIAS_IMPORT}let table;\ntable = acks;\nconst again = table;\ntx.insert(again);`, true],
		// SQL writes: raw, multi-line, schema-qualified, through a tagged template.
		['await client.query(`INSERT INTO "contract_review_acknowledgement" (id) VALUES ($1)`);', true],
		[
			"await tx.execute(sql`INSERT INTO\n\tcontract_review_acknowledgement (id) VALUES (1)`);",
			true,
		],
		[
			"await tx.execute(sql`insert into public.contract_review_acknowledgement (id) values (1)`);",
			true,
		],
		['await tx.execute(sql`INSERT INTO "public"."contract_review_acknowledgement" (id)`);', true],
		["await tx.execute(sql`UPDATE public.contract_review_acknowledgement SET note = ''`);", true],
		[
			'await tx.execute(sql`update "public"."contract_review_acknowledgement" set note = 1`);',
			true,
		],
		["await tx.execute(sql`UPDATE ONLY contract_review_acknowledgement SET note = ''`);", true],
		[
			"await tx.execute(sql`insert into ${contractReviewAcknowledgement} (id) values (${id})`);",
			true,
		],
		[
			"await tx.execute(sql`update\n\t${contractReviewAcknowledgement}\nset note = ${note}`);",
			true,
		],
		[`${ALIAS_IMPORT}await tx.execute(sql\`insert into \${acks} (id) values (\${id})\`);`, true],
		// Reads, erasure (maternity retention deletes), other tables and comments are no writes.
		["await acknowledgeMinijobExceedance(db, request);", false],
		["await listStatutoryAcknowledgements(db, { organizationId });", false],
		["await db.select().from(contractReviewAcknowledgement);", false],
		["await tx.delete(contractReviewAcknowledgement).where(eq(t.employeeId, id));", false],
		["await tx.execute(sql`delete from contract_review_acknowledgement where id = ${id}`);", false],
		["await tx.execute(sql`select 1 from contract_review_acknowledgement`);", false],
		["await db.insert(contractReviewAcknowledgementArchive).values(row);", false],
		["await tx.execute(sql`update contract_review_acknowledgement_archive set note = ''`);", false],
		["const updated = contractReviewAcknowledgement.id;", false],
		["// recordStatutoryAcknowledgement is reserved for the documenting command", false],
		["/* insertStatutoryAcknowledgement(db, input) */", false],
		["/*\n * db.insert(\n *   contractReviewAcknowledgement,\n * )\n */", false],
	] as const)("classifies %s", (source, forbidden) => {
		expect(findStorageWrites(source, "src/lib/feature.ts").length > 0).toBe(forbidden);
	});

	it("reports the line a wrapped write's call starts on, past a block comment", () => {
		const source =
			"/*\n * Why.\n */\nawait db\n\t.insert(\n\t\tcontractReviewAcknowledgement,\n\t);";
		expect(findStorageWrites(source, "src/lib/feature.ts")).toEqual([
			{ line: 5, rule: "hand-written write to the acknowledgement table" },
		]);
	});

	it("lets the statutory barrel re-export storage, and nothing more", () => {
		const reexport = `export {\n\tlistStatutoryAcknowledgements,\n\trecordStatutoryAcknowledgement,\n\ttype StatutoryAcknowledgementRecord,\n} from "./acknowledgements";\n`;
		expect(findStorageWrites(reexport, "src/lib/statutory/index.ts")).toEqual([]);
		expect(
			findStorageWrites(
				`${reexport}await recordStatutoryAcknowledgement(db, input);`,
				"src/lib/statutory/index.ts",
			),
		).toEqual([{ line: 6, rule: "acknowledgement storage write outside the documenting command" }]);
		expect(findStorageWrites(reexport, "src/lib/statutory/other-barrel.ts")).toHaveLength(1);
	});

	it.each([
		["src/lib/statutory/short-term/short-term.integration.test.ts", true],
		["src/components/settings/contracts/reviews.test.tsx", true],
		["src/lib/statutory/scheduling/statutory-schedule.integration.test.ts", true],
		["scripts/verify-something.test.mts", true],
		["src/lib/x.spec.cts", true],
		["src/lib/statutory/__tests__/statutory-domains-acknowledgements.ts", false],
		["src/lib/statutory/youth/testing/youth-seed.ts", false],
		["src/lib/testing/operational.ts", false],
		["src/lib/statutory/working-student/working-student.test.fixture.ts", false],
		["src/db/seed/do-seed.ts", false],
		["src/lib/statutory/minijob/acknowledge-minijob-exceedance.ts", false],
		["src/app/[locale]/(app)/settings/contracts/minijob-review-actions.ts", false],
		["scripts/backfill-acknowledgements.ts", false],
	] as const)("treats %s as a test: %s", (path, test) => {
		expect(isTest(path)).toBe(test);
	});

	it("keeps acknowledgement storage behind the documenting command", () => {
		const offenders: string[] = [];
		for (const root of SCANNED_ROOTS) {
			for (const file of walk(join(WEBAPP_ROOT, root))) {
				const path = relative(WEBAPP_ROOT, file).split(sep).join("/");
				if (isTest(path)) continue;
				for (const { line, rule } of findStorageWrites(readFileSync(file, "utf8"), path)) {
					offenders.push(`${path}:${line} ${rule}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	}, 30_000);
});
