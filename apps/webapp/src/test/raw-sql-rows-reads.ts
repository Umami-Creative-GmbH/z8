/**
 * Finds raw SQL result rows read without `@/db/sql-rows`. `.rows` exists only on pg's result:
 * Bun.SQL returns the rows as a native Array, so a `.rows` read there is `undefined` and a
 * hand-rolled `"rows" in result` reader silently answers no rows.
 */

/** Files allowed to read `.rows` themselves, with why. */
export const RAW_SQL_ROWS_ALLOWED_FILES: ReadonlyMap<string, string> = new Map([
	["src/db/sql-rows.ts", "the canonical reader"],
	[
		"src/lib/performance-fixture-observer.ts",
		"observes pg's own driver responses; Phase 3 replaces it with the Bun.SQL dispatch hook",
	],
	[
		"src/components/settings/work-balance/opening-balance-upload-panel.tsx",
		"an upload outcome's rows, not a SQL result",
	],
]);

const EXECUTE_CALL = String.raw`await\s+[\w$.]+(?:\(\))?\.execute\b`;

const RULES: { name: string; pattern: RegExp }[] = [
	{
		name: 'a hand-rolled `"rows" in` reader',
		pattern: /["']rows["']\s+in\s+\w/g,
	},
	{
		name: "a hand-rolled Array.isArray(… .rows) reader",
		pattern: /Array\.isArray\(\s*[\w$.?()]*\??\.rows\s*\)/g,
	},
	{
		name: "a cast to { rows … }",
		pattern: /\bas\s+\{\s*rows\??\s*:/g,
	},
	{
		name: "a { rows } destructuring of an execute() result",
		pattern: new RegExp(String.raw`\{\s*rows\b[^}]*\}\s*(?::[^=]+)?=\s*${EXECUTE_CALL}`, "g"),
	},
	{
		name: "a .rows read on an awaited execute() call",
		pattern: new RegExp(String.raw`\(\s*${EXECUTE_CALL}[^;]*?\)\s*\)\??\.rows\b`, "g"),
	},
];

/** `const result = await db.execute(…)` and the like: the names bound to execute() results. */
const EXECUTE_BINDING = new RegExp(
	String.raw`\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*${EXECUTE_CALL}`,
	"g",
);

export interface RawSqlRowsRead {
	path: string;
	line: number;
	rule: string;
	text: string;
}

function lineOf(text: string, index: number): number {
	return text.slice(0, index).split("\n").length;
}

export function findRawSqlRowsReads(file: { path: string; text: string }): RawSqlRowsRead[] {
	if (RAW_SQL_ROWS_ALLOWED_FILES.has(file.path)) return [];
	const findings: RawSqlRowsRead[] = [];
	for (const rule of RULES) {
		for (const match of file.text.matchAll(rule.pattern)) {
			findings.push({
				path: file.path,
				line: lineOf(file.text, match.index),
				rule: rule.name,
				text: match[0].replace(/\s+/g, " ").slice(0, 120),
			});
		}
	}
	const bound = new Set([...file.text.matchAll(EXECUTE_BINDING)].map((match) => match[1]));
	for (const name of bound) {
		const escaped = name.replace(/\$/g, "\\$");
		for (const match of file.text.matchAll(
			new RegExp(String.raw`(?<![\w$.])${escaped}\??\.rows\b`, "g"),
		)) {
			findings.push({
				path: file.path,
				line: lineOf(file.text, match.index),
				rule: "a .rows read on a variable bound to an execute() result",
				text: match[0],
			});
		}
	}
	return findings.sort((left, right) => left.line - right.line);
}
