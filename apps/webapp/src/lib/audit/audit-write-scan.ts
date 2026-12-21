import { join, posix, resolve } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API, type Checker, type Type } from "typescript/unstable/async";
import {
	assertRealTimers,
	connectTsgo,
	endTsgo,
	NativeSourceAnalysisAbandonedError,
	registerNativeAbandon,
} from "@/lib/typescript/native-source-analysis";

/**
 * Finds every place that writes an `audit_log` row (#2208), for the guard tests in
 * `audit-write-guards.test.ts`. It asks the type checker of the real program, so an action that
 * comes from a constant, a ternary, a parameter or a helper's return value counts with every value
 * its type allows, and one typed `string` counts as unknown.
 */
export interface AuditInsertSite {
	/** Path below `apps/webapp`. */
	file: string;
	line: number;
	kind: "orm" | "sql";
	/** Every entity type and action the row can have; null when the type does not say. */
	entityTypes: string[] | null;
	actions: string[] | null;
}

export interface AuditWriteScan {
	inserts: AuditInsertSite[];
	/** `file:line` of each cast to `AuditAction`, which would hide an undeclared string. */
	actionCasts: string[];
}

const SQL_INSERT = /\binsert\s+into\s+(?:"?public"?\s*\.\s*)?(?:"?audit_log"?(?![\w"])|\uFFFC)/i;
/** Stands for a `${}` in SQL text. */
const HOLE = "\uFFFC";

/**
 * Scans `src` and `scripts` of the webapp at `root`, without tests. `extraFiles` (path below `root`
 * to source) join the program without existing on disk.
 */
export async function scanAuditWrites(
	root: string,
	extraFiles: Readonly<Record<string, string>> = {},
): Promise<AuditWriteScan> {
	// The TypeScript client waits on the global timers; refuse fakes.
	assertRealTimers("The audit write scan");
	let scan!: RunningScan;
	const abandoned = new Promise<never>((_resolve, reject) => {
		scan = { api: undefined, reject };
	});
	runningScans.add(scan);
	// Abandoning rejects the scan at once; whatever it still awaits fails once its tsgo ended.
	return Promise.race([scanProgram(root, extraFiles, scan), abandoned]).finally(() =>
		runningScans.delete(scan),
	);
}

interface RunningScan {
	api: API | undefined;
	reject(error: Error): void;
}
const runningScans = new Set<RunningScan>();

/** Rejects every running scan and ends its tsgo process, without waiting on TypeScript. */
export function abandonAuditWriteScans(): void {
	for (const scan of runningScans) {
		scan.reject(new NativeSourceAnalysisAbandonedError("The audit write scan was abandoned"));
		if (scan.api) endTsgo(scan.api);
	}
	runningScans.clear();
}

registerNativeAbandon(abandonAuditWriteScans);

async function scanProgram(
	root: string,
	extraFiles: Readonly<Record<string, string>>,
	running: RunningScan,
): Promise<AuditWriteScan> {
	const rootPath = resolve(root).replaceAll("\\", "/");
	const configFile = posix.join(rootPath, "tsconfig.audit-write-scan.json");
	const virtual = new Map(
		Object.entries(extraFiles).map(([name, source]) => [posix.join(rootPath, name), source]),
	);
	virtual.set(
		configFile,
		JSON.stringify({
			extends: "./tsconfig.json",
			compilerOptions: { incremental: false, plugins: [] },
			files: Object.keys(extraFiles),
			include: ["src", "scripts"],
			exclude: ["node_modules", "**/*.test.*"],
		}),
	);
	const api = new API({
		cwd: join(rootPath),
		fs: {
			readFile: (name) => virtual.get(name),
			fileExists: (name) => (virtual.has(name) ? true : undefined),
		},
	});
	running.api = api;
	try {
		await connectTsgo(api);
		const snapshot = await api.updateSnapshot({ openProjects: [configFile] });
		const project = snapshot.getProject(configFile);
		if (!project) throw new Error("The audit write scan could not open its project");
		const scan: AuditWriteScan = { inserts: [], actionCasts: [] };
		const prefix = `${rootPath}/`.toLowerCase();
		for (const name of await project.program.getSourceFileNames()) {
			if (!name.toLowerCase().startsWith(prefix) || name.includes("/node_modules/")) continue;
			const sourceFile = await project.program.getSourceFile(name);
			// A re-exported table may have any name, so every insert is looked at.
			if (!sourceFile || !/audit|\binsert\b/i.test(sourceFile.text)) continue;
			await scanFile(scan, project.checker, sourceFile, name.slice(prefix.length));
		}
		return scan;
	} finally {
		await api.close();
	}
}

async function scanFile(
	scan: AuditWriteScan,
	checker: Checker,
	sourceFile: ts.SourceFile,
	file: string,
): Promise<void> {
	const lineOf = (node: ts.Node) =>
		sourceFile.text.slice(0, node.getStart(sourceFile)).split("\n").length;
	// The checker answers asynchronously, so the tree is walked in order and each node awaited.
	const visit = async (node: ts.Node): Promise<void> => {
		if (
			(ts.isAsExpression(node) || ts.isTypeAssertion(node)) &&
			/\bAuditAction\b/.test(node.type.getText(sourceFile))
		) {
			scan.actionCasts.push(`${file}:${lineOf(node)}`);
		}
		const [table] = ts.isCallExpression(node) ? node.arguments : [];
		if (
			table &&
			ts.isCallExpression(node) &&
			isMemberCall(node, "insert") &&
			(await isAuditLogTable(checker, table))
		) {
			const row = insertedRows(node);
			scan.inserts.push({
				file,
				line: lineOf(node),
				kind: "orm",
				entityTypes: row ? await rowValues(checker, row, "entityType") : null,
				actions: row ? await rowValues(checker, row, "action") : null,
			});
		}
		const statement = await sqlText(checker, node);
		if (statement && SQL_INSERT.test(statement.text)) {
			scan.inserts.push({
				file,
				line: lineOf(node),
				kind: "sql",
				entityTypes: await sqlValues(checker, statement, "entity_type"),
				actions: await sqlValues(checker, statement, "action"),
			});
		}
		for (const child of children(node)) await visit(child);
	};
	for (const child of children(sourceFile)) await visit(child);
}

function children(node: ts.Node): ts.Node[] {
	const nodes: ts.Node[] = [];
	node.forEachChild((child) => {
		nodes.push(child);
	});
	return nodes;
}

function isMemberCall(node: ts.CallExpression, name: string): boolean {
	return ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name;
}

/** By the table's type, so an alias or a namespace import counts too. */
async function isAuditLogTable(checker: Checker, node: ts.Expression): Promise<boolean> {
	const type = await checker.getTypeAtLocation(node);
	const config = type && (await propertyType(checker, type, "_", node));
	const name = config && (await propertyType(checker, config, "name", node));
	return name?.isStringLiteralType() === true && name.value === "audit_log";
}

async function propertyType(
	checker: Checker,
	type: Type,
	name: string,
	location: ts.Node,
): Promise<Type | undefined> {
	const property = await checker.getPropertyOfType(type, name);
	return property && checker.getTypeOfSymbolAtLocation(property, location);
}

/** The argument of `.insert(auditLog).values(...)`. */
function insertedRows(insert: ts.CallExpression): ts.Expression | undefined {
	const member = insert.parent;
	const call = member?.parent;
	return call && ts.isCallExpression(call) && isMemberCall(call, "values")
		? call.arguments[0]
		: undefined;
}

/** Every string a value of this type can be; null when it can be any. */
async function stringsOf(type: Type | undefined): Promise<string[] | null> {
	if (type?.isStringLiteralType()) return [type.value];
	if (!type?.isUnionType()) return null;
	const members = await Promise.all((await type.getTypes()).map(stringsOf));
	return members.includes(null) ? null : members.flatMap((member) => member ?? []);
}

/** A cast does not change what is stored, so the value below it counts. */
function withoutCasts(node: ts.Expression): ts.Expression {
	if (ts.isAsExpression(node) && node.type.getText() === "const") return node;
	return ts.isAsExpression(node) || ts.isTypeAssertion(node) || ts.isParenthesizedExpression(node)
		? withoutCasts(node.expression)
		: node;
}

/** The values of a column in the inserted row, or in each row of an inserted array. */
async function rowValues(
	checker: Checker,
	rows: ts.Expression,
	column: string,
): Promise<string[] | null> {
	const node = withoutCasts(rows);
	if (ts.isObjectLiteralExpression(node)) {
		// The literal's own type widens strings, so read the property itself; a spread after it wins.
		const last = node.properties.findLast(
			(property) => ts.isSpreadAssignment(property) || propertyName(property) === column,
		);
		if (last && ts.isPropertyAssignment(last)) {
			return stringsOf(await checker.getTypeAtLocation(withoutCasts(last.initializer)));
		}
		if (last && ts.isShorthandPropertyAssignment(last)) {
			const value = await checker.getShorthandAssignmentValueSymbol(last);
			return value ? stringsOf(await checker.getTypeOfSymbolAtLocation(value, last.name)) : null;
		}
	}
	if (ts.isCallExpression(node) && isMemberCall(node, "map")) {
		const [callback] = node.arguments;
		if (callback && ts.isArrowFunction(callback) && !ts.isBlock(callback.body)) {
			return rowValues(checker, callback.body, column);
		}
	}
	const type = await checker.getTypeAtLocation(node);
	const [element] =
		type && (await checker.isArrayType(type)) ? await checker.getTypeArguments(type as never) : [];
	const row = element ?? type;
	return row ? stringsOf(await propertyType(checker, row, column, node)) : null;
}

function propertyName(property: ts.ObjectLiteralElementLike): string | undefined {
	const name = ts.isSpreadAssignment(property) ? undefined : property.name;
	return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

/** SQL text with `HOLE` for each `${}`, and what stands there. */
interface SqlText {
	text: string;
	values: ts.Expression[];
}

async function sqlText(checker: Checker, node: ts.Node): Promise<SqlText | undefined> {
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
		return { text: node.text, values: [] };
	}
	if (!ts.isTemplateExpression(node)) return undefined;
	const values = node.templateSpans.map((span) => span.expression);
	const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(HOLE);
	// `insert into ${table}` counts only for this table.
	const named = /\binsert\s+into\s+$/i.exec(text.split(HOLE, 1)[0] ?? "");
	const [table] = values;
	return named && table && !(await isAuditLogTable(checker, table)) ? undefined : { text, values };
}

/**
 * The value of a column in `insert into audit_log (columns) values (values)`. Null for a statement with
 * anything more: several rows, a call such as `now()` in the row, a second statement.
 */
async function sqlValues(
	checker: Checker,
	{ text, values }: SqlText,
	column: string,
): Promise<string[] | null> {
	const insert = SQL_INSERT.exec(text);
	const start = insert ? insert.index + insert[0].length : 0;
	const statement = /^\s*\(([^)]*)\)\s*values\s*\(([^)]*)\)\s*;?\s*$/i.exec(text.slice(start));
	const [, columns = "", row = ""] = statement ?? [];
	const index = columns.split(",").findIndex((name) => name.trim().replaceAll('"', "") === column);
	const value = row.split(",")[index]?.trim();
	if (!statement || value === undefined) return null;
	const literal = /^'([^']*)'$/.exec(value);
	if (literal?.[1] !== undefined) return [literal[1]];
	if (value !== HOLE) return null;
	const before = text.slice(0, start + statement[0].lastIndexOf(row));
	const position = (part: string) => part.split(HOLE).length - 1;
	const expression = values[position(before) + position(row.split(",").slice(0, index).join(","))];
	return expression ? stringsOf(await checker.getTypeAtLocation(withoutCasts(expression))) : null;
}
