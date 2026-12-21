import { isShorthandPropertyAssignment, type Node, type SourceFile } from "typescript/unstable/ast";
import {
	API,
	type Checker as RemoteChecker,
	type Diagnostic,
	type NodeHandle as RemoteNodeHandle,
	type Project,
	type Snapshot,
	type Symbol as RemoteSymbol,
	SymbolFlags,
} from "typescript/unstable/async";
import { createVirtualFileSystem, type FileSystem } from "typescript/unstable/fs";
import * as nodeTimers from "node:timers";

/*
 * TypeScript 7's native API, driven through its asynchronous client. The synchronous client
 * reads Node's private `child.stdout._handle.fd`, which Bun's child processes do not have
 * (oven-sh/bun#39747, microsoft/TypeScript#64387), so it cannot open under Bun on Linux.
 *
 * The analyzers built on this module walk the AST and ask the checker synchronously, often
 * per node. Rather than turning thousands of those questions into round trips, everything
 * they can ask is fetched before the callback runs: each file's AST, every node's symbol in
 * one batch per file, shorthand-assignment value symbols, the nodes every such symbol
 * declares, and the syntactic diagnostics. The callback then runs synchronously against
 * that prefetched view, so the analyzers keep their logic and results.
 */

// Kept in this module: the thread test loads it as plain TypeScript, without path aliases.
/*
 * TypeScript 7's asynchronous client schedules its message handling on the global timers.
 * With fake timers in place it waits forever. The `node:timers` exports are the reference:
 * on Node and Bun they are the very functions the globals start as, and fake timers (Vitest's
 * @sinonjs/fake-timers) replace only the globals, never these exports. Comparing against them
 * holds however late or early this module was first imported, and it also catches timers
 * replaced by hand, which carry no fake-timer marker.
 */

/** Rejects when the global timers are not the real ones the TypeScript client needs. */
export function assertRealTimers(user: string): void {
	if (
		globalThis.setTimeout !== nodeTimers.setTimeout ||
		globalThis.setImmediate !== nodeTimers.setImmediate ||
		globalThis.clearTimeout !== nodeTimers.clearTimeout
	) {
		throw new Error(
			`${user} needs real timers: its TypeScript client would wait on fake ones forever`,
		);
	}
}

/**
 * Settles with `work`, or rejects with `message` once `timeoutMs` passed on a real timer that
 * neither fake timers nor a replaced global can stop. The timer does not keep the process alive.
 */
export function withRealDeadline<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
	let timer: ReturnType<typeof nodeTimers.setTimeout> | undefined;
	const deadline = new Promise<never>((_resolve, reject) => {
		timer = nodeTimers.setTimeout(() => reject(new Error(message)), timeoutMs);
		timer.unref?.();
	});
	return Promise.race([work, deadline]).finally(() => nodeTimers.clearTimeout(timer));
}

const CLOSERS = Symbol.for("z8.nativeSourceAnalysis.closers");
const CONFIG_FILE_NAME = "/__native_source_analysis__/tsconfig.json";
const CALLBACK_SCOPE_ERROR =
	"Native source analysis callback results must not escape callback-scoped TypeScript objects or lazy iterators";

export type { Diagnostic };

/** A declaration of a {@link NativeSymbol}, resolved to its node before the callback ran. */
export interface NativeNodeHandle {
	readonly kind: number;
	readonly path: string;
	resolve(): Node | undefined;
}

/** A checker symbol: the fields of TypeScript's own, with declarations resolvable synchronously. */
export interface NativeSymbol {
	readonly id: number;
	readonly name: string;
	readonly escapedName: string;
	readonly flags: number;
	readonly declarations: readonly NativeNodeHandle[];
	readonly valueDeclaration: NativeNodeHandle | undefined;
}

/** The checker questions the analyzers ask, answered from what was prefetched. */
export interface NativeChecker {
	getSymbolAtLocation(node: Node): NativeSymbol | undefined;
	getSymbolAtLocation(nodes: readonly Node[]): (NativeSymbol | undefined)[];
	getShorthandAssignmentValueSymbol(node: Node): NativeSymbol | undefined;
	/** The symbol an alias (an import or export specifier) resolves to; the symbol itself otherwise. */
	getAliasedSymbol(symbol: NativeSymbol): NativeSymbol;
}

export interface NativeProgram {
	getSourceFile(fileName: string): SourceFile | undefined;
	getSourceFileNames(): readonly string[];
	getSyntacticDiagnostics(fileName?: string): readonly Diagnostic[];
}

export interface NativeSourceContext {
	checker: NativeChecker;
	program: NativeProgram;
	sourceFile: SourceFile;
}

export interface NativeProgramOptions {
	/**
	 * Prefetch symbols so the callback may use the checker (default). A callback that only
	 * reads the AST passes false and skips that work; its checker then throws.
	 */
	checker?: boolean;
	/** How long one call may take before it is abandoned with an error (default two minutes). */
	timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const CLOSE_TIMEOUT_MS = 30_000;

type DisallowedResult =
	| PromiseLike<unknown>
	| AsyncIterable<unknown>
	| Iterator<unknown>
	| CallableFunction
	| Node
	| NativeProgram
	| NativeChecker
	| NativeSymbol;
type IsAny<T> = 0 extends 1 & T ? true : false;
type ContainsDisallowedResult<T> =
	IsAny<T> extends true ? true : [Extract<T, DisallowedResult>] extends [never] ? false : true;
type SynchronousCallback<T> = ((context: NativeSourceContext) => T) &
	(ContainsDisallowedResult<T> extends true ? never : unknown);

interface NativeRuntime {
	api: API;
	fileSystem: FileSystem;
	projectOpen: boolean;
	sourceFileNames: Set<string>;
	sources: Map<string, string>;
}

let runtime: NativeRuntime | undefined;
/** Calls share one runtime and its virtual file system, so they run one after another. */
let queue: Promise<unknown> = Promise.resolve();

export function normalizeNativeSourceFileName(fileName: string): string {
	const segments: string[] = [];
	for (const segment of fileName.replaceAll("\\", "/").split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			segments.pop();
			continue;
		}
		segments.push(segment);
	}
	return `/${segments.join("/")}`;
}

function getRuntime(): NativeRuntime {
	if (runtime) {
		return runtime;
	}

	const fileSystem = createVirtualFileSystem({});
	runtime = {
		api: new API({ fs: fileSystem }),
		fileSystem,
		projectOpen: false,
		sourceFileNames: new Set(),
		sources: new Map(),
	};
	return runtime;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		((typeof value === "object" && value !== null) || typeof value === "function") &&
		"then" in value &&
		typeof value.then === "function"
	);
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	if (!((typeof value === "object" && value !== null) || typeof value === "function")) {
		return false;
	}
	return (
		typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function"
	);
}

function isPlainObject(value: object): boolean {
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function ownResultData(value: object): {
	hasAccessor: boolean;
	values: unknown[];
} {
	const descriptors = Object.getOwnPropertyDescriptors(value);
	const values: unknown[] = [];
	let hasAccessor = false;
	for (const key of Reflect.ownKeys(descriptors)) {
		const descriptor = Reflect.get(descriptors, key) as PropertyDescriptor | undefined;
		if (!descriptor || !("value" in descriptor)) {
			hasAccessor = true;
		} else {
			values.push(descriptor.value);
		}
	}
	return { hasAccessor, values };
}

function hasOwnAccessor(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	return ownResultData(value).hasAccessor;
}

function isCallbackScopedResult(value: unknown, seen = new WeakSet<object>()): boolean {
	if (typeof value === "function") return true;
	if (typeof value !== "object" || value === null) return false;
	if (seen.has(value)) return false;
	seen.add(value);
	const { hasAccessor, values: ownValues } = ownResultData(value);
	let disallowed = hasAccessor;
	if (!hasAccessor && isPromiseLike(value)) {
		void Promise.resolve(value).then(
			() => undefined,
			() => undefined,
		);
		disallowed = true;
	}
	for (const item of ownValues) {
		if (isCallbackScopedResult(item, seen)) disallowed = true;
	}
	if (Array.isArray(value)) {
		return disallowed;
	}
	if (value instanceof Map) {
		for (const [key, item] of value) {
			if (isCallbackScopedResult(key, seen)) disallowed = true;
			if (isCallbackScopedResult(item, seen)) disallowed = true;
		}
		return disallowed;
	}
	if (value instanceof Set) {
		for (const item of value) {
			if (isCallbackScopedResult(item, seen)) disallowed = true;
		}
		return disallowed;
	}
	if (!isPlainObject(value)) return true;
	return disallowed;
}

function isAsyncFunction(callback: (context: NativeSourceContext) => unknown): boolean {
	const tag = Object.prototype.toString.call(callback);
	return tag === "[object AsyncFunction]" || tag === "[object AsyncGeneratorFunction]";
}

function isGeneratorFunction(callback: (context: NativeSourceContext) => unknown): boolean {
	return Object.prototype.toString.call(callback) === "[object GeneratorFunction]";
}

async function invalidateRuntime(currentRuntime: NativeRuntime): Promise<void> {
	if (runtime === currentRuntime) {
		runtime = undefined;
	}
	try {
		await currentRuntime.api.close();
	} catch {
		// The disposal failure remains the useful error; this close is best-effort cleanup.
	}
}

async function disposeSnapshot(
	snapshot: Snapshot,
	currentRuntime: NativeRuntime,
	suppressError: boolean,
): Promise<void> {
	try {
		await snapshot.dispose();
	} catch (error) {
		await invalidateRuntime(currentRuntime);
		if (!suppressError) {
			throw error;
		}
	}
}

function collectNodes(sourceFile: SourceFile): Node[] {
	const nodes: Node[] = [];
	const visit = (node: Node): void => {
		nodes.push(node);
		node.forEachChild(visit);
	};
	visit(sourceFile);
	return nodes;
}

/** Fetches everything the synchronous context can be asked, then builds that context. */
async function prefetchContext(
	project: Project,
	fileNames: readonly string[],
	withChecker: boolean,
	scope: { open: boolean },
): Promise<{ checker: NativeChecker; program: NativeProgram }> {
	// Like the remote objects they stand for, these answers end with the callback.
	const inScope =
		<A extends unknown[], R>(answer: (...args: A) => R) =>
		(...args: A): R => {
			if (!scope.open)
				throw new Error("Native source analysis was used after its callback returned");
			return answer(...args);
		};
	const sourceFiles = new Map<string, SourceFile>();
	for (const fileName of fileNames) {
		const sourceFile = await project.program.getSourceFile(fileName);
		if (sourceFile) sourceFiles.set(fileName, sourceFile);
	}
	const diagnostics = await project.program.getSyntacticDiagnostics();
	const program: NativeProgram = {
		getSourceFileNames: inScope(() => [...sourceFiles.keys()]),
		getSourceFile: inScope((fileName: string) =>
			sourceFiles.get(normalizeNativeSourceFileName(fileName)),
		),
		getSyntacticDiagnostics: inScope((fileName?: string) =>
			fileName === undefined
				? diagnostics
				: diagnostics.filter(
						(diagnostic) =>
							diagnostic.fileName !== undefined &&
							normalizeNativeSourceFileName(diagnostic.fileName) ===
								normalizeNativeSourceFileName(fileName),
					),
		),
	};
	if (!withChecker) {
		const unavailable = (): never => {
			throw new Error("This native source analysis was opened without the checker");
		};
		return {
			program,
			checker: {
				getSymbolAtLocation: unavailable as NativeChecker["getSymbolAtLocation"],
				getShorthandAssignmentValueSymbol: unavailable,
				getAliasedSymbol: unavailable,
			},
		};
	}

	const remoteChecker: RemoteChecker = project.checker;
	const symbolAt = new Map<Node, RemoteSymbol | undefined>();
	const shorthandValue = new Map<Node, RemoteSymbol | undefined>();
	for (const sourceFile of sourceFiles.values()) {
		const nodes = collectNodes(sourceFile);
		const symbols = await remoteChecker.getSymbolAtLocation(nodes);
		nodes.forEach((node, index) => symbolAt.set(node, symbols[index]));
		const shorthands = nodes.filter(isShorthandPropertyAssignment);
		const values = await Promise.all(
			shorthands.map((node) => remoteChecker.getShorthandAssignmentValueSymbol(node)),
		);
		shorthands.forEach((node, index) => shorthandValue.set(node, values[index]));
	}

	const remoteSymbols = new Set<RemoteSymbol>();
	for (const symbol of [...symbolAt.values(), ...shorthandValue.values()]) {
		if (symbol) remoteSymbols.add(symbol);
	}
	const aliasedById = new Map<number, RemoteSymbol>();
	// A snapshot: aliased symbols join the set while it is walked.
	for (const symbol of Array.from(remoteSymbols)) {
		if ((symbol.flags & SymbolFlags.Alias) === 0) continue;
		const aliased = await remoteChecker.getAliasedSymbol(symbol);
		aliasedById.set(symbol.id, aliased);
		remoteSymbols.add(aliased);
	}
	const resolvedHandles = new Map<RemoteNodeHandle, Node | undefined>();
	await Promise.all(
		[...remoteSymbols]
			.flatMap((symbol) => [...symbol.declarations, symbol.valueDeclaration])
			.filter((handle): handle is RemoteNodeHandle => handle !== undefined)
			.map(async (handle) => {
				if (!resolvedHandles.has(handle)) resolvedHandles.set(handle, await handle.resolve());
			}),
	);

	const handles = new Map<RemoteNodeHandle, NativeNodeHandle>();
	const nativeHandle = (handle: RemoteNodeHandle): NativeNodeHandle => {
		let native = handles.get(handle);
		if (!native) {
			native = {
				kind: handle.kind,
				path: handle.path,
				resolve: inScope(() => resolvedHandles.get(handle)),
			};
			handles.set(handle, native);
		}
		return native;
	};
	const symbolsById = new Map<number, NativeSymbol>();
	const nativeSymbol = (symbol: RemoteSymbol | undefined): NativeSymbol | undefined => {
		if (!symbol) return undefined;
		let native = symbolsById.get(symbol.id);
		if (!native) {
			native = {
				id: symbol.id,
				name: symbol.name,
				escapedName: symbol.escapedName,
				flags: symbol.flags,
				declarations: symbol.declarations.map(nativeHandle),
				valueDeclaration: symbol.valueDeclaration && nativeHandle(symbol.valueDeclaration),
			};
			symbolsById.set(symbol.id, native);
		}
		return native;
	};
	const symbolOf = (node: Node): NativeSymbol | undefined => {
		if (!symbolAt.has(node)) {
			throw new Error("Native source analysis has no symbol for a node outside its source files");
		}
		return nativeSymbol(symbolAt.get(node));
	};
	function getSymbolAtLocation(node: Node): NativeSymbol | undefined;
	function getSymbolAtLocation(nodes: readonly Node[]): (NativeSymbol | undefined)[];
	function getSymbolAtLocation(
		nodeOrNodes: Node | readonly Node[],
	): NativeSymbol | undefined | (NativeSymbol | undefined)[] {
		return Array.isArray(nodeOrNodes) ? nodeOrNodes.map(symbolOf) : symbolOf(nodeOrNodes as Node);
	}
	return {
		program,
		checker: {
			getSymbolAtLocation: inScope(getSymbolAtLocation) as NativeChecker["getSymbolAtLocation"],
			getShorthandAssignmentValueSymbol: inScope((node: Node) => {
				if (!shorthandValue.has(node)) {
					throw new Error("Native source analysis has no shorthand value for this node");
				}
				return nativeSymbol(shorthandValue.get(node));
			}),
			getAliasedSymbol: inScope((symbol: NativeSymbol) => {
				const aliased = aliasedById.get(symbol.id);
				return aliased ? (nativeSymbol(aliased) as NativeSymbol) : symbol;
			}),
		},
	};
}

async function runNativeProgram<T>(
	sources: ReadonlyMap<string, string>,
	entryFileName: string,
	callback: SynchronousCallback<T>,
	{ checker: withChecker = true }: NativeProgramOptions,
): Promise<T> {
	if (isAsyncFunction(callback)) {
		throw new Error("Native source analysis callbacks must be synchronous");
	}
	assertRealTimers("Native source analysis");
	if (isGeneratorFunction(callback)) {
		throw new Error(CALLBACK_SCOPE_ERROR);
	}

	const normalizedEntryFileName = normalizeNativeSourceFileName(entryFileName);
	const normalizedSources = new Map<string, string>();
	const originalFileNames = new Map<string, string>();
	for (const [fileName, source] of sources) {
		const normalizedFileName = normalizeNativeSourceFileName(fileName);
		const originalFileName = originalFileNames.get(normalizedFileName);
		if (originalFileName !== undefined && originalFileName !== fileName) {
			throw new Error(
				`Native source path collision at ${normalizedFileName}: ${originalFileName}, ${fileName}`,
			);
		}
		originalFileNames.set(normalizedFileName, fileName);
		normalizedSources.set(normalizedFileName, source);
	}

	if (!normalizedSources.has(normalizedEntryFileName)) {
		throw new Error(`Native source entry is missing: ${normalizedEntryFileName}`);
	}

	const currentRuntime = getRuntime();
	let snapshot: Snapshot | undefined;
	let setupComplete = false;
	let failed = false;
	const scope = { open: true };
	try {
		const previousSourceFileNames = currentRuntime.sourceFileNames;
		const sourcesUnchanged =
			currentRuntime.sources.size === normalizedSources.size &&
			[...normalizedSources].every(
				([fileName, source]) => currentRuntime.sources.get(fileName) === source,
			);
		if (!sourcesUnchanged) {
			for (const previousFileName of previousSourceFileNames) {
				if (!normalizedSources.has(previousFileName)) {
					currentRuntime.fileSystem.removeFile?.(previousFileName);
				}
			}
			for (const [fileName, source] of normalizedSources) {
				currentRuntime.fileSystem.writeFile?.(fileName, source);
			}
			currentRuntime.fileSystem.writeFile?.(
				CONFIG_FILE_NAME,
				JSON.stringify({
					compilerOptions: {
						allowJs: true,
						module: "ESNext",
						moduleDetection: "force",
						noCheck: true,
						noLib: true,
						noResolve: true,
						target: "ESNext",
					},
					files: [...normalizedSources.keys()],
				}),
			);
		}
		currentRuntime.sourceFileNames = new Set(normalizedSources.keys());
		currentRuntime.sources = normalizedSources;

		if (currentRuntime.projectOpen) {
			if (!sourcesUnchanged) {
				const invalidationSnapshot = await currentRuntime.api.updateSnapshot({
					fileChanges: { invalidateAll: true },
				});
				await disposeSnapshot(invalidationSnapshot, currentRuntime, false);
			}
			snapshot = await currentRuntime.api.updateSnapshot({
				fileChanges: {
					changed: sourcesUnchanged
						? []
						: [
								CONFIG_FILE_NAME,
								...[...normalizedSources.keys()].filter((fileName) =>
									previousSourceFileNames.has(fileName),
								),
							],
					created: [...normalizedSources.keys()].filter(
						(fileName) => !previousSourceFileNames.has(fileName),
					),
					deleted: [...previousSourceFileNames].filter(
						(fileName) => !normalizedSources.has(fileName),
					),
				},
			});
		} else {
			snapshot = await currentRuntime.api.updateSnapshot({
				fileChanges: { invalidateAll: true },
				openProjects: [CONFIG_FILE_NAME],
			});
			currentRuntime.projectOpen = true;
		}
		currentRuntime.api.clearSourceFileCache();
		const project = snapshot.getProject(CONFIG_FILE_NAME);
		if (!project) {
			throw new Error(`Native project could not be retrieved for: ${normalizedEntryFileName}`);
		}
		const { checker, program } = await prefetchContext(
			project,
			[...normalizedSources.keys()],
			withChecker,
			scope,
		);
		const sourceFile = program.getSourceFile(normalizedEntryFileName);
		if (!sourceFile) {
			throw new Error(`Native entry source could not be retrieved: ${normalizedEntryFileName}`);
		}
		setupComplete = true;

		const result = callback({ checker, program, sourceFile });
		const resultHasOwnAccessor = hasOwnAccessor(result);
		if (!resultHasOwnAccessor && isPromiseLike(result)) {
			void Promise.resolve(result).then(
				() => undefined,
				() => undefined,
			);
			throw new Error("Native source analysis callbacks must be synchronous");
		}
		if (!resultHasOwnAccessor && isAsyncIterable(result)) {
			throw new Error("Native source analysis callbacks must be synchronous");
		}
		if (isCallbackScopedResult(result)) {
			throw new Error(CALLBACK_SCOPE_ERROR);
		}
		return result;
	} catch (error) {
		failed = true;
		if (!setupComplete) await invalidateRuntime(currentRuntime);
		throw error;
	} finally {
		scope.open = false;
		if (snapshot) await disposeSnapshot(snapshot, currentRuntime, failed);
	}
}

/**
 * Opens `sources` as one program and runs `callback` on the entry file. The callback must
 * synchronously derive plain values without retaining TypeScript objects. Remote and lazy
 * values are rejected throughout arrays, maps, sets, and plain object graphs without invoking
 * accessors. Top-level unknown proxies may observe promise/async-iterator probes after their
 * own descriptors have been checked.
 */
export function withNativeProgram<T>(
	sources: ReadonlyMap<string, string>,
	entryFileName: string,
	callback: SynchronousCallback<T>,
	options: NativeProgramOptions = {},
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	// A call that cannot finish must not hold the queue: after the deadline it rejects, and its
	// runtime is abandoned so the next call opens a fresh one.
	const run = queue.then(() =>
		withRealDeadline(
			runNativeProgram(sources, entryFileName, callback, options),
			timeoutMs,
			`Native source analysis did not finish within ${timeoutMs} ms`,
		).catch((error: unknown) => {
			if (error instanceof Error && error.message.startsWith("Native source analysis did not finish")) {
				abandonRuntime();
			}
			throw error;
		}),
	);
	queue = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

export function withNativeSource<T>(
	source: string,
	fileName: string,
	callback: SynchronousCallback<T>,
	options: NativeProgramOptions = {},
): Promise<T> {
	return withNativeProgram(new Map([[fileName, source]]), fileName, callback, options);
}

/** Drops the current runtime without waiting for it; its client is closed in the background. */
function abandonRuntime(): void {
	const currentRuntime = runtime;
	runtime = undefined;
	currentRuntime?.api.close().catch(() => undefined);
}

export function closeNativeSourceAnalysis(): Promise<void> {
	const close = queue.then(async () => {
		const currentRuntime = runtime;
		runtime = undefined;
		if (!currentRuntime) {
			return;
		}

		await withRealDeadline(
			currentRuntime.api.close(),
			CLOSE_TIMEOUT_MS,
			`Native source analysis did not close within ${CLOSE_TIMEOUT_MS} ms`,
		);
	});
	queue = close.then(
		() => undefined,
		() => undefined,
	);
	return close;
}

// Test setup closes every client a worker opened after each file
// (src/test/native-source-analysis-teardown.ts), so no tsgo process outlives the file that
// started it. Only a worker that loaded this module registers anything.
const registry = globalThis as { [CLOSERS]?: Set<() => Promise<void>> };
registry[CLOSERS] ??= new Set();
registry[CLOSERS].add(closeNativeSourceAnalysis);