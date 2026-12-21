import * as ts from "typescript/unstable/ast";
import type {
	Diagnostic,
	NativeSymbol as TypeScriptSymbol,
} from "@/lib/typescript/native-source-analysis";
import {
	normalizeNativeSourceFileName,
	withNativeSource,
} from "@/lib/typescript/native-source-analysis";
import {
	ApprovalWorkflowEventAnalysisLimitError,
	evaluateConstantSql,
	findEventTableSqlMutations,
} from "./event-append-only-sql";

export interface ApprovalWorkflowEventMutationViolation {
	column: number;
	fileName: string;
	kind:
		| "drizzle_update"
		| "drizzle_delete"
		| "raw_sql_update"
		| "raw_sql_delete";
	line: number;
}

/*
 * "drizzle_node_pg_namespace" stands for either Drizzle PostgreSQL driver namespace,
 * `drizzle-orm/node-postgres` or `drizzle-orm/bun-sql`. A "bun_sql_client" is a Bun.SQL
 * client from `"bun"` (or the global `Bun`): it runs SQL through `unsafe()`, as a tagged
 * template, and in the clients its `begin()`/`transaction()`/`savepoint()` callbacks receive.
 */
type Provenance =
	| "approval_db_service"
	| "bun_namespace"
	| "bun_sql_client"
	| "bun_sql_constructor"
	| "database_namespace"
	| "database_receiver"
	| "drizzle_namespace"
	| "drizzle_node_pg_namespace"
	| "drizzle_factory"
	| "drizzle_sql"
	| "event_table"
	| "pg_namespace"
	| "pg_pool_constructor"
	| "schema_namespace"
	| "sql_raw";

const DRIZZLE_PG_DRIVER_MODULES = new Set(["drizzle-orm/node-postgres", "drizzle-orm/bun-sql"]);
const DRIZZLE_PG_DATABASE_TYPES = new Set(["NodePgDatabase", "BunSQLDatabase"]);
const BUN_SQL_CLIENT_TYPES = new Set(["SQL", "ReservedSQL", "TransactionSQL", "SavepointSQL"]);
const BUN_SQL_SCOPED_CLIENT_METHODS = new Set(["begin", "transaction", "savepoint"]);

interface SymbolWrite {
	conditional: boolean;
	declaration: boolean;
	position: number;
	propertyPath: readonly string[];
	value: ts.Expression;
}

function formatDiagnosticText(diagnostic: Diagnostic): string {
	return [
		diagnostic.text,
		...(diagnostic.messageChain ?? []).map(formatDiagnosticText),
	].join(" ");
}

const SCHEMA_MODULES = new Set([
	"@/db",
	"@/db/schema",
	"@/db/schema/approval-workflow",
]);

function normalizedFileName(fileName: string): string {
	const normalized = fileName.replaceAll("\\", "/");
	const absolute = normalized.startsWith("/");
	const drivePrefixed = /^[A-Za-z]:\//.test(normalized);
	const segments: string[] = [];
	for (const segment of normalized.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			const atDriveRoot = drivePrefixed && segments.length === 1;
			if (segments.length > 0 && segments.at(-1) !== ".." && !atDriveRoot) {
				segments.pop();
			} else if (!absolute && !drivePrefixed) {
				segments.push(segment);
			}
			continue;
		}
		segments.push(segment);
	}
	return `${absolute ? "/" : ""}${segments.join("/")}`;
}

function compareAscii(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function normalizedRelativeModulePath(
	fileName: string,
	moduleName: string,
): string {
	const segments = normalizedFileName(fileName).split("/");
	segments.pop();
	for (const segment of moduleName.replaceAll("\\", "/").split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (segments.at(-1) !== "") segments.pop();
			continue;
		}
		segments.push(segment);
	}
	return segments
		.join("/")
		.replace(/\.[cm]?tsx?$/, "")
		.replace(/\/index$/, "");
}

function isSchemaModule(moduleName: string, fileName: string): boolean {
	if (SCHEMA_MODULES.has(moduleName)) return true;
	if (!moduleName.startsWith(".")) return false;
	const resolved = normalizedRelativeModulePath(fileName, moduleName);
	return (
		resolved.endsWith("/apps/webapp/src/db") ||
		resolved.endsWith("/apps/webapp/src/db/schema") ||
		resolved.endsWith("/apps/webapp/src/db/schema/approval-workflow")
	);
}

function isDatabaseModule(moduleName: string, fileName: string): boolean {
	if (moduleName === "@/db") return true;
	if (!moduleName.startsWith(".")) return false;
	return normalizedRelativeModulePath(fileName, moduleName).endsWith(
		"/apps/webapp/src/db",
	);
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
	let current = expression;
	while (
		ts.isParenthesizedExpression(current) ||
		ts.isAsExpression(current) ||
		ts.isTypeAssertion(current) ||
		ts.isNonNullExpression(current) ||
		ts.isSatisfiesExpression(current)
	) {
		current = current.expression;
	}
	return current;
}

function staticPropertyName(node: ts.Node): string | null {
	if (
		ts.isIdentifier(node) ||
		ts.isStringLiteralLikeNode(node) ||
		ts.isNumericLiteral(node)
	) {
		return node.text;
	}
	return null;
}

function accessedProperty(
	expression: ts.Expression,
): { name: string; target: ts.Expression } | null {
	const unwrapped = unwrapExpression(expression);
	if (ts.isPropertyAccessExpression(unwrapped)) {
		return { name: unwrapped.name.text, target: unwrapped.expression };
	}
	if (ts.isElementAccessExpression(unwrapped) && unwrapped.argumentExpression) {
		const name = staticPropertyName(
			unwrapExpression(unwrapped.argumentExpression),
		);
		return name === null ? null : { name, target: unwrapped.expression };
	}
	return null;
}

function applyProperty(
	provenance: Provenance | null,
	propertyName: string,
): Provenance | null {
	if (
		provenance === "schema_namespace" &&
		propertyName === "approvalWorkflowEvent"
	) {
		return "event_table";
	}
	if (
		provenance === "database_namespace" &&
		propertyName === "approvalWorkflowEvent"
	) {
		return "event_table";
	}
	if (provenance === "database_namespace" && propertyName === "db") {
		return "database_receiver";
	}
	if (provenance === "drizzle_namespace" && propertyName === "sql") {
		return "drizzle_sql";
	}
	if (
		provenance === "drizzle_node_pg_namespace" &&
		propertyName === "drizzle"
	) {
		return "drizzle_factory";
	}
	if (provenance === "drizzle_sql" && propertyName === "raw") {
		return "sql_raw";
	}
	if (
		provenance === "pg_namespace" &&
		(propertyName === "Client" || propertyName === "Pool")
	) {
		return "pg_pool_constructor";
	}
	if (provenance === "approval_db_service" && propertyName === "db") {
		return "database_receiver";
	}
	if (provenance === "bun_namespace" && propertyName === "SQL") {
		return "bun_sql_constructor";
	}
	if (provenance === "bun_namespace" && propertyName === "sql") {
		return "bun_sql_client";
	}
	return null;
}

function isApprovalDbServiceModule(
	moduleName: string,
	fileName: string,
): boolean {
	if (moduleName === "@/lib/approvals/server/types") return true;
	if (!moduleName.startsWith(".")) return false;
	const resolved = normalizedRelativeModulePath(fileName, moduleName);
	return resolved.endsWith("/apps/webapp/src/lib/approvals/server/types");
}

function isApprovalWorkflowPortsModule(
	moduleName: string,
	fileName: string,
): boolean {
	if (moduleName === "@/lib/approvals/workflow/ports") return true;
	if (!moduleName.startsWith(".")) return false;
	const resolved = normalizedRelativeModulePath(fileName, moduleName);
	return resolved.endsWith("/apps/webapp/src/lib/approvals/workflow/ports");
}

export function analyzeApprovalWorkflowEventMutations(
	source: string,
	fileName: string,
): Promise<ApprovalWorkflowEventMutationViolation[]> {
	return withNativeSource(
		source,
		fileName,
		({ checker, program, sourceFile }) => {
			const diagnostics = [
				...program.getSyntacticDiagnostics(sourceFile.fileName),
			].sort((left, right) => left.pos - right.pos || left.code - right.code);
			const diagnostic = diagnostics[0];
			if (diagnostic) {
				const location = sourceFile.getLineAndCharacterOfPosition(
					diagnostic.pos,
				);
				throw new Error(
					`Approval workflow event mutation analysis parse error at ${normalizedFileName(fileName)}:${location.line + 1}:${location.character + 1} [TS${diagnostic.code}] ${formatDiagnosticText(diagnostic)}`,
				);
			}
			const roots = new Map<TypeScriptSymbol, Provenance>();
			const writes = new Map<TypeScriptSymbol, SymbolWrite[]>();
			const knownTypeSymbols = new Map<TypeScriptSymbol, Provenance>();
			const typedDeclarations: Array<{
				name: ts.BindingName;
				type: ts.TypeNode;
			}> = [];
			const scopedClientCallbacks: Array<{
				parameter: ts.Identifier;
				position: number;
				target: ts.Expression;
			}> = [];

			/** Bun's global `Bun` namespace: the name, declared nowhere in this file. */
			const isGlobalBun = (node: ts.Node): boolean => {
				if (!ts.isIdentifier(node) || node.text !== "Bun") return false;
				const symbol = checker.getSymbolAtLocation(node);
				return (
					!symbol ||
					symbol.declarations.every(
						(declaration) =>
							normalizeNativeSourceFileName(declaration.path) !==
							normalizeNativeSourceFileName(sourceFile.fileName),
					)
				);
			};
			const addRoot = (
				identifier: ts.Identifier,
				provenance: Provenance,
			): void => {
				const symbol = checker.getSymbolAtLocation(identifier);
				if (symbol) roots.set(symbol, provenance);
			};
			const addKnownType = (
				identifier: ts.Identifier,
				provenance: Provenance,
			): void => {
				const symbol = checker.getSymbolAtLocation(identifier);
				if (symbol) knownTypeSymbols.set(symbol, provenance);
			};
			const addWrite = (
				identifier: ts.Identifier,
				value: ts.Expression,
				position: number,
				propertyPath: readonly string[] = [],
				declaration = false,
				conditional = false,
			): void => {
				const symbol = checker.getSymbolAtLocation(identifier);
				if (!symbol) return;
				addSymbolWrite(
					symbol,
					value,
					position,
					propertyPath,
					declaration,
					conditional,
				);
			};
			const addSymbolWrite = (
				symbol: TypeScriptSymbol,
				value: ts.Expression,
				position: number,
				propertyPath: readonly string[] = [],
				declaration = false,
				conditional = false,
			): void => {
				const symbolWrites = writes.get(symbol) ?? [];
				symbolWrites.push({
					conditional,
					declaration,
					position,
					propertyPath,
					value,
				});
				writes.set(symbol, symbolWrites);
			};
			const addBindingWrites = (
				name: ts.BindingName,
				value: ts.Expression,
				position: number,
				propertyPath: readonly string[] = [],
				conditional = false,
			): void => {
				if (ts.isIdentifier(name)) {
					addWrite(name, value, position, propertyPath, true, conditional);
					return;
				}
				for (const element of name.elements) {
					if (ts.isOmittedExpression(element) || !element.name) continue;
					const propertyName = ts.isObjectBindingPattern(name)
						? staticPropertyName(element.propertyName ?? element.name)
						: String(name.elements.indexOf(element));
					if (propertyName === null) continue;
					addBindingWrites(
						element.name,
						value,
						position,
						[...propertyPath, propertyName],
						conditional,
					);
				}
			};
			const addAssignmentWrites = (
				target: ts.Expression,
				value: ts.Expression,
				position: number,
				propertyPath: readonly string[] = [],
				conditional = false,
			): void => {
				const candidate = unwrapExpression(target);
				if (ts.isIdentifier(candidate)) {
					addWrite(
						candidate,
						value,
						position,
						propertyPath,
						false,
						conditional,
					);
					return;
				}
				if (
					ts.isBinaryExpression(candidate) &&
					candidate.operatorToken.kind === ts.SyntaxKind.EqualsToken
				) {
					addAssignmentWrites(
						candidate.left,
						value,
						position,
						propertyPath,
						conditional,
					);
					return;
				}
				if (ts.isObjectLiteralExpression(candidate)) {
					for (const property of candidate.properties) {
						if (ts.isPropertyAssignment(property)) {
							const propertyName = staticPropertyName(property.name);
							if (propertyName !== null) {
								addAssignmentWrites(
									property.initializer,
									value,
									position,
									[...propertyPath, propertyName],
									conditional,
								);
							}
						} else if (
							ts.isShorthandPropertyAssignment(property) &&
							ts.isIdentifier(property.name)
						) {
							const symbol =
								checker.getShorthandAssignmentValueSymbol(property);
							if (symbol) {
								addSymbolWrite(
									symbol,
									value,
									position,
									[...propertyPath, property.name.text],
									false,
									conditional,
								);
							}
						}
					}
					return;
				}
				if (ts.isArrayLiteralExpression(candidate)) {
					for (const [index, element] of candidate.elements.entries()) {
						if (ts.isOmittedExpression(element)) continue;
						addAssignmentWrites(
							ts.isSpreadElement(element) ? element.expression : element,
							value,
							position,
							[...propertyPath, String(index)],
							conditional,
						);
					}
				}
			};
			const isNestedAssignmentTarget = (node: ts.Node): boolean => {
				for (let parent = node.parent; parent; parent = parent.parent) {
					if (
						ts.isBinaryExpression(parent) &&
						parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
						node.getStart(sourceFile) >= parent.left.getStart(sourceFile) &&
						node.getEnd() <= parent.left.getEnd()
					) {
						return true;
					}
					if (ts.isStatement(parent)) return false;
				}
				return false;
			};
			const isWithin = (node: ts.Node, container: ts.Node): boolean =>
				node.getStart(sourceFile) >= container.getStart(sourceFile) &&
				node.getEnd() <= container.getEnd();
			const isConditionalWrite = (node: ts.Node): boolean => {
				for (let parent = node.parent; parent; parent = parent.parent) {
					if (
						ts.isIfStatement(parent) &&
						(isWithin(node, parent.thenStatement) ||
							(parent.elseStatement && isWithin(node, parent.elseStatement)))
					) {
						return true;
					}
					if (
						(ts.isForStatement(parent) ||
							ts.isForInStatement(parent) ||
							ts.isForOfStatement(parent) ||
							ts.isWhileStatement(parent) ||
							ts.isDoStatement(parent)) &&
						isWithin(node, parent.statement)
					) {
						return true;
					}
					if (
						ts.isTryStatement(parent) &&
						(isWithin(node, parent.tryBlock) ||
							(parent.catchClause && isWithin(node, parent.catchClause)))
					) {
						return true;
					}
					if (ts.isBinaryExpression(parent)) {
						const operatorKind = parent.operatorToken.kind;
						if (
							(operatorKind === ts.SyntaxKind.AmpersandAmpersandToken ||
								operatorKind === ts.SyntaxKind.BarBarToken ||
								operatorKind === ts.SyntaxKind.QuestionQuestionToken) &&
							isWithin(node, parent.right)
						) {
							return true;
						}
					}
					if (ts.isCaseClause(parent) || ts.isDefaultClause(parent))
						return true;
					if (
						ts.isConditionalExpression(parent) &&
						(isWithin(node, parent.whenTrue) ||
							isWithin(node, parent.whenFalse))
					) {
						return true;
					}
					if (ts.isFunctionLikeDeclaration(parent)) return false;
				}
				return false;
			};

			const index = (node: ts.Node): void => {
				if (
					ts.isImportDeclaration(node) &&
					node.importClause &&
					ts.isStringLiteralLikeNode(node.moduleSpecifier)
				) {
					const moduleName = node.moduleSpecifier.text;
					const bindings = node.importClause.namedBindings;
					if (bindings && ts.isNamespaceImport(bindings)) {
						if (moduleName === "drizzle-orm") {
							addRoot(bindings.name, "drizzle_namespace");
						} else if (DRIZZLE_PG_DRIVER_MODULES.has(moduleName)) {
							addRoot(bindings.name, "drizzle_node_pg_namespace");
						} else if (moduleName === "bun") {
							addRoot(bindings.name, "bun_namespace");
						} else if (moduleName === "pg") {
							addRoot(bindings.name, "pg_namespace");
						} else if (isDatabaseModule(moduleName, fileName)) {
							addRoot(bindings.name, "database_namespace");
						} else if (isSchemaModule(moduleName, fileName)) {
							addRoot(bindings.name, "schema_namespace");
						}
					} else if (bindings && ts.isNamedImports(bindings)) {
						for (const element of bindings.elements) {
							const importedName = (element.propertyName ?? element.name).text;
							if (
								moduleName === "pg" &&
								(importedName === "Client" ||
									importedName === "Pool" ||
									importedName === "PoolClient")
							) {
								addKnownType(element.name, "database_receiver");
								if (importedName === "Client" || importedName === "Pool") {
									addRoot(element.name, "pg_pool_constructor");
								}
							} else if (
								DRIZZLE_PG_DRIVER_MODULES.has(moduleName) &&
								importedName === "drizzle"
							) {
								addRoot(element.name, "drizzle_factory");
							} else if (
								DRIZZLE_PG_DRIVER_MODULES.has(moduleName) &&
								DRIZZLE_PG_DATABASE_TYPES.has(importedName)
							) {
								addKnownType(element.name, "database_receiver");
							} else if (moduleName === "bun" && importedName === "sql") {
								addRoot(element.name, "bun_sql_client");
							} else if (
								moduleName === "bun" &&
								BUN_SQL_CLIENT_TYPES.has(importedName)
							) {
								addKnownType(element.name, "bun_sql_client");
								if (importedName === "SQL") {
									addRoot(element.name, "bun_sql_constructor");
								}
							} else if (
								(isApprovalDbServiceModule(moduleName, fileName) ||
									isApprovalWorkflowPortsModule(moduleName, fileName)) &&
								importedName === "ApprovalDbService"
							) {
								addKnownType(element.name, "approval_db_service");
							} else if (
								isApprovalWorkflowPortsModule(moduleName, fileName) &&
								importedName === "ApprovalTransactionClient"
							) {
								addKnownType(element.name, "database_receiver");
							} else if (
								isApprovalDbServiceModule(moduleName, fileName) &&
								importedName === "ApprovalDatabase"
							) {
								addKnownType(element.name, "database_receiver");
							} else if (
								moduleName === "drizzle-orm" &&
								importedName === "sql"
							) {
								addRoot(element.name, "drizzle_sql");
							} else if (
								isSchemaModule(moduleName, fileName) &&
								importedName === "approvalWorkflowEvent"
							) {
								addRoot(element.name, "event_table");
							} else if (
								isDatabaseModule(moduleName, fileName) &&
								importedName === "db"
							) {
								addRoot(element.name, "database_receiver");
							}
						}
					}
				}
				if (ts.isVariableDeclaration(node) && node.initializer) {
					addBindingWrites(
						node.name,
						node.initializer,
						node.initializer.getEnd(),
						[],
						isConditionalWrite(node),
					);
				}
				if (
					(ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node)) &&
					node.type
				) {
					typedDeclarations.push({ name: node.name, type: node.type });
				}
				if (ts.isCallExpression(node)) {
					const access = accessedProperty(node.expression);
					const callback = node.arguments.find(
						(argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
					);
					const parameter =
						callback &&
						(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
							? callback.parameters[0]?.name
							: undefined;
					if (
						access &&
						BUN_SQL_SCOPED_CLIENT_METHODS.has(access.name) &&
						parameter &&
						ts.isIdentifier(parameter)
					) {
						scopedClientCallbacks.push({
							parameter,
							position: node.getStart(sourceFile),
							target: access.target,
						});
					}
				}
				if (
					ts.isBinaryExpression(node) &&
					node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
					!isNestedAssignmentTarget(node)
				) {
					addAssignmentWrites(
						node.left,
						node.right,
						node.getEnd(),
						[],
						isConditionalWrite(node),
					);
				}
				if (
					(ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
					ts.isExpression(node.initializer)
				) {
					addAssignmentWrites(
						node.initializer,
						node.expression,
						node.expression.getEnd(),
						[],
						true,
					);
				}
				node.forEachChild(index);
			};
			index(sourceFile);
			const activeTypeSymbols = new Set<TypeScriptSymbol>();
			const typeProvenance = (typeNode: ts.TypeNode): Provenance | null => {
				if (ts.isParenthesizedTypeNode(typeNode)) {
					return typeProvenance(typeNode.type);
				}
				if (ts.isTypeReferenceNode(typeNode)) {
					const symbol = checker.getSymbolAtLocation(typeNode.typeName);
					if (symbol) {
						const known = knownTypeSymbols.get(symbol);
						if (known) return known;
						if (activeTypeSymbols.has(symbol)) return null;
						const alias = symbol.declarations
							.map((declaration) => declaration.resolve())
							.find(
								(declaration) =>
									declaration !== undefined &&
									ts.isTypeAliasDeclaration(declaration),
							);
						if (alias) {
							activeTypeSymbols.add(symbol);
							try {
								return typeProvenance(alias.type);
							} finally {
								activeTypeSymbols.delete(symbol);
							}
						}
					}
					if (ts.isQualifiedName(typeNode.typeName)) {
						const namespaceSymbol = checker.getSymbolAtLocation(
							typeNode.typeName.left,
						);
						const namespace = isGlobalBun(typeNode.typeName.left)
							? "bun_namespace"
							: namespaceSymbol
								? roots.get(namespaceSymbol)
								: null;
						if (
							namespace === "bun_namespace" &&
							BUN_SQL_CLIENT_TYPES.has(typeNode.typeName.right.text)
						) {
							return "bun_sql_client";
						}
						if (
							namespace === "pg_namespace" &&
							(typeNode.typeName.right.text === "Client" ||
								typeNode.typeName.right.text === "Pool" ||
								typeNode.typeName.right.text === "PoolClient")
						) {
							return "database_receiver";
						}
						if (
							namespace === "drizzle_node_pg_namespace" &&
							DRIZZLE_PG_DATABASE_TYPES.has(typeNode.typeName.right.text)
						) {
							return "database_receiver";
						}
					}
					return null;
				}
				if (ts.isIndexedAccessTypeNode(typeNode)) {
					const propertyName = ts.isLiteralTypeNode(typeNode.indexType)
						? staticPropertyName(typeNode.indexType.literal)
						: null;
					return propertyName === "db" &&
						typeProvenance(typeNode.objectType) === "approval_db_service"
						? "database_receiver"
						: null;
				}
				if (ts.isImportTypeNode(typeNode)) {
					const moduleName = ts.isLiteralTypeNode(typeNode.argument)
						? staticPropertyName(typeNode.argument.literal)
						: null;
					const qualifier = typeNode.qualifier;
					const importedName =
						qualifier && ts.isIdentifier(qualifier) ? qualifier.text : null;
					if (
						moduleName === "pg" &&
						(importedName === "Client" ||
							importedName === "Pool" ||
							importedName === "PoolClient")
					) {
						return "database_receiver";
					}
					if (
						moduleName !== null &&
						DRIZZLE_PG_DRIVER_MODULES.has(moduleName) &&
						importedName !== null &&
						DRIZZLE_PG_DATABASE_TYPES.has(importedName)
					) {
						return "database_receiver";
					}
					if (
						moduleName === "bun" &&
						importedName !== null &&
						BUN_SQL_CLIENT_TYPES.has(importedName)
					) {
						return "bun_sql_client";
					}
					if (
						moduleName &&
						(isApprovalDbServiceModule(moduleName, fileName) ||
							isApprovalWorkflowPortsModule(moduleName, fileName)) &&
						importedName === "ApprovalDbService"
					) {
						return "approval_db_service";
					}
					if (
						moduleName &&
						isApprovalWorkflowPortsModule(moduleName, fileName) &&
						importedName === "ApprovalTransactionClient"
					) {
						return "database_receiver";
					}
				}
				return null;
			};
			const objectPropertyType = (
				typeNode: ts.TypeNode,
				propertyName: string,
			): ts.TypeNode | null => {
				const candidate = ts.isParenthesizedTypeNode(typeNode)
					? typeNode.type
					: typeNode;
				if (!ts.isTypeLiteralNode(candidate)) return null;
				for (const member of candidate.members) {
					if (
						!ts.isPropertySignatureDeclaration(member) ||
						!member.name ||
						!member.type
					)
						continue;
					if (staticPropertyName(member.name) === propertyName)
						return member.type;
				}
				return null;
			};
			const addTypedBindingRoots = (
				name: ts.BindingName,
				typeNode: ts.TypeNode,
				provenance = typeProvenance(typeNode),
			): void => {
				if (ts.isIdentifier(name)) {
					if (provenance) addRoot(name, provenance);
					return;
				}
				if (!ts.isObjectBindingPattern(name)) return;
				for (const element of name.elements) {
					if (!element.name) continue;
					const propertyName = staticPropertyName(
						element.propertyName ?? element.name,
					);
					if (propertyName === null) continue;
					const propertyType = objectPropertyType(typeNode, propertyName);
					const propertyProvenance =
						applyProperty(provenance, propertyName) ??
						(propertyType ? typeProvenance(propertyType) : null);
					addTypedBindingRoots(
						element.name,
						propertyType ?? typeNode,
						propertyProvenance,
					);
				}
			};
			for (const declaration of typedDeclarations) {
				addTypedBindingRoots(declaration.name, declaration.type);
			}
			for (const symbolWrites of writes.values()) {
				symbolWrites.sort((left, right) => left.position - right.position);
			}

			const activeResolutions = new Map<TypeScriptSymbol, Set<number>>();
			const resolveSymbol = (
				symbol: TypeScriptSymbol,
				usePosition: number,
			): Provenance | null => {
				const activePositions =
					activeResolutions.get(symbol) ?? new Set<number>();
				if (activePositions.has(usePosition)) return null;
				activePositions.add(usePosition);
				activeResolutions.set(symbol, activePositions);
				try {
					const candidates = writes.get(symbol) ?? [];
					const reachingWrites = candidates.filter(
						(write) => write.position < usePosition,
					);
					let latestUnconditional = -1;
					for (const [index, write] of reachingWrites.entries()) {
						if (!write.conditional) latestUnconditional = index;
					}
					const possibleWrites = reachingWrites.slice(
						Math.max(latestUnconditional, 0),
					);
					const provenances = possibleWrites.map((write) => {
						let provenance = resolveExpression(write.value, write.position);
						if (provenance === null && write.declaration) {
							provenance = roots.get(symbol) ?? null;
						}
						for (const propertyName of write.propertyPath) {
							provenance = applyProperty(provenance, propertyName);
						}
						return provenance;
					});
					if (latestUnconditional === -1)
						provenances.push(roots.get(symbol) ?? null);
					if (provenances.includes("event_table")) return "event_table";
					return (
						provenances.findLast((provenance) => provenance !== null) ?? null
					);
				} finally {
					activePositions.delete(usePosition);
				}
			};
			const resolveExpression = (
				expression: ts.Expression,
				usePosition: number,
			): Provenance | null => {
				const candidate = unwrapExpression(expression);
				if (
					ts.isBinaryExpression(candidate) &&
					candidate.operatorToken.kind === ts.SyntaxKind.EqualsToken
				) {
					return resolveExpression(candidate.right, usePosition);
				}
				if (ts.isIdentifier(candidate)) {
					if (isGlobalBun(candidate)) return "bun_namespace";
					const symbol = checker.getSymbolAtLocation(candidate);
					return symbol ? resolveSymbol(symbol, usePosition) : null;
				}
				if (ts.isNewExpression(candidate)) {
					const constructor = resolveExpression(candidate.expression, usePosition);
					if (constructor === "pg_pool_constructor") return "database_receiver";
					if (constructor === "bun_sql_constructor") return "bun_sql_client";
					return null;
				}
				if (
					ts.isCallExpression(candidate) &&
					resolveExpression(candidate.expression, usePosition) === "drizzle_factory"
				) {
					return "database_receiver";
				}
				// `await client.reserve()` hands out one of the client's connections.
				const reserveCall = ts.isAwaitExpression(candidate)
					? unwrapExpression(candidate.expression)
					: candidate;
				if (ts.isCallExpression(reserveCall)) {
					const callee = accessedProperty(reserveCall.expression);
					if (
						callee?.name === "reserve" &&
						resolveExpression(callee.target, usePosition) === "bun_sql_client"
					) {
						return "bun_sql_client";
					}
				}
				const access = accessedProperty(candidate);
				if (access) {
					return applyProperty(
						resolveExpression(access.target, usePosition),
						access.name,
					);
				}
				return null;
			};

			// `client.begin(async (tx) => …)`: the callback's client runs SQL like its parent.
			for (const callback of scopedClientCallbacks) {
				const symbol = checker.getSymbolAtLocation(callback.parameter);
				if (
					symbol &&
					resolveExpression(callback.target, callback.position) === "bun_sql_client"
				) {
					roots.set(symbol, "bun_sql_client");
				}
			}

			const violations: ApprovalWorkflowEventMutationViolation[] = [];
			const emit = (
				node: ts.Node,
				kind: ApprovalWorkflowEventMutationViolation["kind"],
			): void => {
				const location = sourceFile.getLineAndCharacterOfPosition(
					node.getStart(sourceFile),
				);
				violations.push({
					column: location.character + 1,
					fileName,
					kind,
					line: location.line + 1,
				});
			};
			const rethrowAnalysisLimit = (node: ts.Node, error: unknown): never => {
				if (!(error instanceof ApprovalWorkflowEventAnalysisLimitError))
					throw error;
				const location = sourceFile.getLineAndCharacterOfPosition(
					node.getStart(sourceFile),
				);
				throw new Error(
					`Approval workflow event mutation analysis failed at ${fileName}:${location.line + 1}:${location.character + 1}: ${error.message}`,
					{ cause: error },
				);
			};
			const inspectSql = (node: ts.Node, sqlText: string): void => {
				try {
					for (const kind of findEventTableSqlMutations(sqlText))
						emit(node, kind);
				} catch (error) {
					rethrowAnalysisLimit(node, error);
				}
			};
			const inspectConstantSql = (
				node: ts.Node,
				expression: ts.Expression,
			): void => {
				try {
					const sqlText = evaluateConstantSql(unwrapExpression(expression), {
						checker,
						usePosition: node.getStart(sourceFile),
					});
					if (sqlText !== null) inspectSql(node, sqlText);
				} catch (error) {
					rethrowAnalysisLimit(node, error);
				}
			};
			const inspectTemplateSql = (
				node: ts.Node,
				template: ts.TemplateLiteral,
			): void => {
				if (ts.isNoSubstitutionTemplateLiteral(template)) {
					inspectSql(node, template.text);
					return;
				}
				try {
					let sqlText = template.head.text;
					for (const span of template.templateSpans) {
						const value =
							resolveExpression(span.expression, node.getStart(sourceFile)) ===
							"event_table"
								? "approval_workflow_event"
								: evaluateConstantSql(unwrapExpression(span.expression), {
										checker,
										usePosition: node.getStart(sourceFile),
									});
						sqlText +=
							(value ?? " __dynamic_expression__ ") + span.literal.text;
					}
					inspectSql(node, sqlText);
				} catch (error) {
					rethrowAnalysisLimit(node, error);
				}
			};
			const inspectSqlArgument = (node: ts.Node, expression: ts.Expression): void => {
				const argument = unwrapExpression(expression);
				if (
					ts.isTemplateExpression(argument) ||
					ts.isNoSubstitutionTemplateLiteral(argument)
				) {
					inspectTemplateSql(node, argument);
				} else {
					inspectConstantSql(node, argument);
				}
			};
			const inspect = (node: ts.Node): void => {
				if (ts.isCallExpression(node)) {
					const access = accessedProperty(node.expression);
					if (
						node.arguments[0] &&
						resolveExpression(node.expression, node.getStart(sourceFile)) ===
							"sql_raw"
					) {
						inspectConstantSql(node, node.arguments[0]);
					}
					if (
						access &&
						(access.name === "update" || access.name === "delete") &&
						node.arguments[0] &&
						resolveExpression(access.target, node.getStart(sourceFile)) ===
							"database_receiver" &&
						resolveExpression(node.arguments[0], node.getStart(sourceFile)) ===
							"event_table"
					) {
						emit(
							node,
							access.name === "update" ? "drizzle_update" : "drizzle_delete",
						);
					}
					if (
						access &&
						(access.name === "query" || access.name === "execute") &&
						node.arguments[0] &&
						resolveExpression(access.target, node.getStart(sourceFile)) ===
							"database_receiver"
					) {
						inspectSqlArgument(node, node.arguments[0]);
					}
					if (
						access &&
						access.name === "unsafe" &&
						node.arguments[0] &&
						resolveExpression(access.target, node.getStart(sourceFile)) ===
							"bun_sql_client"
					) {
						inspectSqlArgument(node, node.arguments[0]);
					}
				}
				if (ts.isTaggedTemplateExpression(node)) {
					const tag = resolveExpression(node.tag, node.getStart(sourceFile));
					if (tag === "drizzle_sql" || tag === "bun_sql_client") {
						inspectTemplateSql(node, node.template);
					}
				}
				node.forEachChild(inspect);
			};
			inspect(sourceFile);

			const unique = new Map<string, ApprovalWorkflowEventMutationViolation>();
			for (const violation of violations) {
				unique.set(
					`${violation.fileName}\0${violation.line}\0${violation.column}\0${violation.kind}`,
					violation,
				);
			}
			return [...unique.values()].sort(
				(left, right) =>
					compareAscii(left.fileName, right.fileName) ||
					left.line - right.line ||
					left.column - right.column ||
					compareAscii(left.kind, right.kind),
			);
		},
	);
}
