/**
 * Finds PostgreSQL SQLSTATE checks that bypass `@/db/postgres-error`: they read `.code` only,
 * which misses Bun.SQL's errors (SQLSTATE in `.errno`, `ERR_POSTGRES_*` in `.code`).
 */

const SQLSTATE_LITERAL = String.raw`["'\x60][0-9A-Z]{5}["'\x60]`;
/** A constant named for a SQLSTATE, such as `PG_UNIQUE_VIOLATION` or `MONTH_CLOSED_SQLSTATE`. */
const SQLSTATE_CONSTANT = String.raw`\b[A-Z][A-Z0-9_]*(?:SQLSTATE|VIOLATION|PG_[A-Z0-9_]+)\b`;
const SQLSTATE_OPERAND = `(?:${SQLSTATE_LITERAL}|${SQLSTATE_CONSTANT})`;
const CODE_READ = String.raw`(?:\??\.code\b|\[\s*["']code["']\s*\])`;
const COMPARISON = String.raw`\s*[!=]==?\s*`;

const RULES: { name: string; pattern: RegExp }[] = [
	{
		name: "a raw .code comparison with a SQLSTATE",
		pattern: new RegExp(
			`${CODE_READ}\\)?${COMPARISON}${SQLSTATE_OPERAND}|${SQLSTATE_OPERAND}${COMPARISON}[\\w$.?()]*${CODE_READ}`,
			"g",
		),
	},
	{
		name: "a hand-rolled SQLSTATE pattern",
		pattern: /\/\^\[0-9A-Z\]\{5\}\$\//g,
	},
];

/** The files that define the canonical helper itself. */
export const RAW_SQLSTATE_ALLOWED_FILES = new Set([
	"src/db/postgres-error.ts",
	"scripts/boundary-migration-engine.js",
]);

export interface RawSqlStateCheck {
	path: string;
	line: number;
	rule: string;
	text: string;
}

export function findRawSqlStateChecks(file: { path: string; text: string }): RawSqlStateCheck[] {
	if (RAW_SQLSTATE_ALLOWED_FILES.has(file.path)) return [];
	const findings: RawSqlStateCheck[] = [];
	for (const rule of RULES) {
		for (const match of file.text.matchAll(rule.pattern)) {
			const line = file.text.slice(0, match.index).split("\n").length;
			findings.push({ path: file.path, line, rule: rule.name, text: match[0] });
		}
	}
	return findings.sort((left, right) => left.line - right.line);
}
