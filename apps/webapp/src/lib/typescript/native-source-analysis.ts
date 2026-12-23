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
import type { ChildProcess } from "node:child_process";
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
 * @sinonjs/fake-timers) replace only the globals, never these exports. That last part holds
 * while Vitest's `fakeTimers.fakeNodeBuiltins` keeps its default, false, which no webapp
 * config changes. Comparing against them holds however late or early this module was first
 * imported, and it also catches timers replaced by hand, which carry no fake-timer marker.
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

/** Rejects a call, or an audit write scan, that teardown abandoned before it settled. */
export class NativeSourceAnalysisAbandonedError extends Error {
	constructor(message = "Native source analysis was abandoned before it finished") {
		super(message);
		this.name = "NativeSourceAnalysisAbandonedError";
	}
}

/*
 * Ends a client's tsgo process at once. `API.close()` cannot: in TypeScript 7.0.2 it first
 * releases each snapshot with a request and only then ends tsgo's stdin, so a client whose
 * transport stalled never ends its child. The API exposes no handle on the process, and the
 * socket option that would let us own the transport drops the virtual file system. So this
 * reads the client's `process` field, and connectTsgo calls its `connect`; the real-process
 * tests in native-api-threads.test.ts fail if a TypeScript upgrade moves them. A client still
 * connecting has no process yet, so connectTsgo ends the one it spawns.
 */
export function endTsgo(api: API): void {
	endedApis.add(api);
	const child = (api as unknown as { client?: { process?: ChildProcess } }).client?.process;
	child?.stdin?.end();
	// SIGKILL: with a request in flight, tsgo does not exit on SIGTERM (seen on Linux).
	child?.kill("SIGKILL");
}
const endedApis = new WeakSet<API>();

/**
 * Connects a client, which spawns its tsgo; does nothing once connected. Await it before the
 * first request: for a client that {@link endTsgo} ended meanwhile it ends the new process too
 * and rejects with {@link NativeSourceAnalysisAbandonedError}.
 */
export async function connectTsgo(api: API): Promise<void> {
	await (api as unknown as { client: { connect(): Promise<void> } }).client.connect();
	if (!endedApis.has(api)) return;
	endTsgo(api);
	throw new NativeSourceAnalysisAbandonedError();
}

/*
 * Test setup abandons every client a worker opened after each file
 * (src/test/native-source-analysis-teardown.ts), so no tsgo process outlives the file that
 * started it, however its calls ended. Only a worker that loaded a user registers anything.
 */
const ABANDONERS = Symbol.for("z8.nativeSourceAnalysis.abandoners");

export function registerNativeAbandon(abandon: () => void): void {
	const registry = globalThis as { [ABANDONERS]?: Set<() => void> };
	registry[ABANDONERS] ??= new Set();
	registry[ABANDONERS].add(abandon);
}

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
}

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

/** A call not yet settled. Once cancelled it touches no shared state and never runs its callback. */
interface PendingCall {
	cancelled: boolean;
	reject(error: Error): void;
}
const pendingCalls = new Set<PendingCall>();

function throwIfCancelled(call: PendingCall): void {
	if (call.cancelled) throw new NativeSourceAnalysisAbandonedError();
}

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

/** Clients whose close has not settled, each with what settles it once its tsgo was ended. */
const closingApis = new Map<API, () => void>();

/** Drops the runtime and closes its client; abandoning ends a close that stalled. */
async function closeRuntime(currentRuntime: NativeRuntime): Promise<void> {
	if (runtime === currentRuntime) {
		runtime = undefined;
	}
	const { api } = currentRuntime;
	const ended = new Promise<void>((resolve) => closingApis.set(api, resolve));
	try {
		await Promise.race([api.close(), ended]);
	} finally {
		closingApis.delete(api);
	}
}

async function invalidateRuntime(currentRuntime: NativeRuntime): Promise<void> {
	try {
		await closeRuntime(currentRuntime);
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

/**
 * Fetches everything the synchronous context can be asked, then builds that context. It checks
 * the call after each reply, so an abandoned one sends nothing more.
 */
async function prefetchContext(
	project: Project,
	fileNames: readonly string[],
	withChecker: boolean,
	scope: { open: boolean },
	call: PendingCall,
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
		throwIfCancelled(call);
		if (sourceFile) sourceFiles.set(fileName, sourceFile);
	}
	const diagnostics = await project.program.getSyntacticDiagnostics();
	throwIfCancelled(call);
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
		throwIfCancelled(call);
		nodes.forEach((node, index) => symbolAt.set(node, symbols[index]));
		const shorthands = nodes.filter(isShorthandPropertyAssignment);
		const values = await Promise.all(
			shorthands.map((node) => remoteChecker.getShorthandAssignmentValueSymbol(node)),
		);
		throwIfCancelled(call);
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
		throwIfCancelled(call);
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
	throwIfCancelled(call);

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
	call: PendingCall,
): Promise<T> {
	throwIfCancelled(call);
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
		await connectTsgo(currentRuntime.api);
		throwIfCancelled(call);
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
				throwIfCancelled(call);
				await disposeSnapshot(invalidationSnapshot, currentRuntime, false);
				throwIfCancelled(call);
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
			throwIfCancelled(call);
			currentRuntime.projectOpen = true;
		}
		throwIfCancelled(call);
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
			call,
		);
		const sourceFile = program.getSourceFile(normalizedEntryFileName);
		if (!sourceFile) {
			throw new Error(`Native entry source could not be retrieved: ${normalizedEntryFileName}`);
		}
		setupComplete = true;

		// The last check before the callback: an abandoned call never runs it.
		throwIfCancelled(call);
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
		// An abandoned call's runtime was already dropped and its tsgo ended: nothing to clean up.
		if (!setupComplete && !call.cancelled) await invalidateRuntime(currentRuntime);
		throw error;
	} finally {
		scope.open = false;
		if (snapshot && !call.cancelled) await disposeSnapshot(snapshot, currentRuntime, failed);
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
	let call!: PendingCall;
	const abandoned = new Promise<never>((_resolve, reject) => {
		call = { cancelled: false, reject };
	});
	pendingCalls.add(call);
	// Abandoning rejects the call at once, so it never holds the queue, while whatever it
	// still awaits settles unobserved and stops at its next check.
	const run = Promise.race([
		queue.then(() => runNativeProgram(sources, entryFileName, callback, options, call)),
		abandoned,
	]).finally(() => pendingCalls.delete(call));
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

/**
 * Ends native source analysis now, without waiting on TypeScript: every pending call rejects
 * with {@link NativeSourceAnalysisAbandonedError} and never runs its callback, and the client's
 * tsgo process is ended, also when it was already closing; that close then settles. The next
 * call opens a fresh client.
 */
export function abandonNativeSourceAnalysis(): void {
	for (const call of pendingCalls) {
		call.cancelled = true;
		call.reject(new NativeSourceAnalysisAbandonedError());
	}
	pendingCalls.clear();
	const currentRuntime = runtime;
	runtime = undefined;
	if (currentRuntime) endTsgo(currentRuntime.api);
	for (const [api, settle] of closingApis) {
		endTsgo(api);
		settle();
	}
}

/** Closes the client once the calls before it settled; it waits on TypeScript to release it. */
export function closeNativeSourceAnalysis(): Promise<void> {
	const close = queue.then(async () => {
		if (runtime) await closeRuntime(runtime);
	});
	queue = close.then(
		() => undefined,
		() => undefined,
	);
	return close;
}

registerNativeAbandon(abandonNativeSourceAnalysis);