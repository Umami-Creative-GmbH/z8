import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API } from "typescript/unstable/async";
import {
	abandonNativeSourceAnalysis,
	closeNativeSourceAnalysis,
	NativeSourceAnalysisAbandonedError,
	withNativeProgram,
	withNativeSource,
} from "./native-source-analysis";

/** Whether the child process has exited, waiting up to five seconds. */
async function exited(child: ChildProcess): Promise<boolean> {
	for (let attempt = 0; attempt < 50 && child.exitCode === null && child.signalCode === null; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return child.exitCode !== null || child.signalCode !== null;
}

/** Test-only reach into the client: TypeScript exports neither its class nor its tsgo child. */
interface ClientInternals {
	process?: ChildProcess;
	connect(): Promise<void>;
	apiRequest(method: string, params: unknown): Promise<unknown>;
}

function clientPrototype(): ClientInternals {
	// Constructing an API starts nothing: it connects on its first request.
	const { client } = new API() as unknown as { client: ClientInternals };
	return Object.getPrototypeOf(client) as ClientInternals;
}

// Vitest's threads pool runs every test file of a run in one process, so several threads open
// native source analysis at once. TypeScript 7's synchronous client named a Windows pipe after
// the pid and Date.now() and collided; the asynchronous client analysis now uses talks to tsgo
// over the child's stdio, which no other thread shares. These tests keep opening it from
// parallel threads, under frozen clocks and under fake timers.
const analysisModule = fileURLToPath(new URL("./native-source-analysis.ts", import.meta.url));
const BARRIER_TIMEOUT_MS = 20_000;
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");
const { analysisModule, barrier, threads, frozenNow, barrierTimeoutMs } = workerData;
import(pathToFileURL(analysisModule).href).then(async (analysis) => {
	if (frozenNow !== undefined) Date.now = () => frozenNow;
	Atomics.add(barrier, 0, 1);
	Atomics.notify(barrier, 0);
	const deadline = performance.now() + barrierTimeoutMs;
	for (let seen = Atomics.load(barrier, 0); seen < threads; seen = Atomics.load(barrier, 0)) {
		if (performance.now() > deadline) return parentPort.postMessage("barrier timed out");
		Atomics.wait(barrier, 0, seen, 50);
	}
	try {
		const statements = await analysis.withNativeSource(
			"export const answer = 42;",
			"/fixture/answer.ts",
			({ sourceFile }) => sourceFile.statements.length,
		);
		await analysis.closeNativeSourceAnalysis();
		parentPort.postMessage(frozenNow === undefined || Date.now() === frozenNow ? statements : "clock not restored");
	} catch (error) {
		parentPort.postMessage(String(error && error.message));
	}
}, (error) => parentPort.postMessage("load failed: " + String(error && error.message)));
`;

async function openInParallelThreads(threads: number, frozenNow?: number): Promise<unknown[]> {
	const barrier = new Int32Array(new SharedArrayBuffer(4));
	const workers: Worker[] = [];
	try {
		return await Promise.all(
			Array.from(
				{ length: threads },
				() =>
					new Promise<unknown>((resolve, reject) => {
						const worker = new Worker(workerSource, {
							eval: true,
							workerData: {
								analysisModule,
								barrier,
								threads,
								frozenNow,
								barrierTimeoutMs: BARRIER_TIMEOUT_MS,
							},
						});
						workers.push(worker);
						worker.once("message", resolve);
						worker.once("error", reject);
						worker.once("exit", (code) =>
							reject(new Error(`worker exited with ${code} before answering`)),
						);
					}),
			),
		);
	} finally {
		await Promise.all(workers.map((worker) => worker.terminate()));
	}
}

describe("native source analysis across threads of one process", () => {
	afterEach(async () => {
		vi.useRealTimers();
		await closeNativeSourceAnalysis();
	});

	it("opens in every thread when parallel test files start it at the same moment", async () => {
		expect(await openInParallelThreads(6)).toEqual([1, 1, 1, 1, 1, 1]);
	}, 60_000);

	it("opens in every thread even when their clocks are frozen at the same instant", async () => {
		expect(await openInParallelThreads(4, Date.UTC(2026, 0, 1))).toEqual([1, 1, 1, 1]);
	}, 60_000);

	it("refuses fake timers clearly instead of waiting on them forever", async () => {
		await closeNativeSourceAnalysis();
		vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });

		await expect(
			withNativeSource(
				"export const a = 1;",
				"/fixture/a.ts",
				({ sourceFile }) => sourceFile.statements.length,
			),
		).rejects.toThrowError("Native source analysis needs real timers");
		expect(Date.now()).toBe(Date.UTC(2026, 0, 1));

		vi.useRealTimers();
		expect(
			await withNativeSource(
				"export const a = 1;",
				"/fixture/a.ts",
				({ sourceFile }) => sourceFile.statements.length,
			),
		).toBe(1);
	}, 30_000);

	it("refuses fake timers that were on before the module was first imported", async () => {
		vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
		vi.resetModules();
		const fresh = await import("./native-source-analysis");

		await expect(
			fresh.withNativeSource("export const c = 3;", "/fixture/c.ts", ({ sourceFile }) => sourceFile.statements.length),
		).rejects.toThrowError("Native source analysis needs real timers");
		vi.useRealTimers();
		await fresh.closeNativeSourceAnalysis();
	}, 30_000);

	it("refuses timers replaced by hand, which carry no fake-timer marker", async () => {
		const { setImmediate: realSetImmediate } = globalThis;
		globalThis.setImmediate = (() => 0) as unknown as typeof setImmediate;
		try {
			await expect(
				withNativeSource("export const d = 4;", "/fixture/d.ts", ({ sourceFile }) => sourceFile.statements.length),
			).rejects.toThrowError("Native source analysis needs real timers");
		} finally {
			globalThis.setImmediate = realSetImmediate;
		}
	}, 30_000);

	it("abandons a call whose transport stalled at once, and ends its tsgo process", async () => {
		await closeNativeSourceAnalysis();
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot");
		expect(
			await withNativeSource("export const e = 5;", "/fixture/e.ts", ({ sourceFile }) => sourceFile.statements.length),
		).toBe(1);
		// Test-only reach into the client: the tsgo child it spawned.
		const child = (updateSnapshot.mock.contexts[0] as unknown as { client: { process: ChildProcess } }).client
			.process;
		updateSnapshot.mockRestore();

		// Stall the transport: tsgo answers, but the reply waits unread in the pipe. API.close()
		// would wait on it forever, since it releases snapshots by request before ending tsgo.
		child.stdout?.pause();
		const stalled = withNativeSource("export const f = 6;", "/fixture/f.ts", ({ sourceFile }) => sourceFile.text);
		await new Promise((resolve) => setTimeout(resolve, 500));

		abandonNativeSourceAnalysis();
		await expect(stalled).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
		expect(await exited(child)).toBe(true);

		expect(
			await withNativeSource("export const g = 7;", "/fixture/g.ts", ({ sourceFile }) => sourceFile.statements.length),
		).toBe(1);
	}, 15_000);

	it("never runs an abandoned call's callback, even when TypeScript answers it after all", async () => {
		await closeNativeSourceAnalysis();
		const originalUpdateSnapshot = API.prototype.updateSnapshot;
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot");
		await withNativeSource("export const h = 8;", "/fixture/h.ts", ({ sourceFile }) => sourceFile.text);
		// Test-only reach into the client: the tsgo child it spawned.
		const child = (updateSnapshot.mock.contexts[0] as unknown as { client: { process: ChildProcess } }).client
			.process;
		// Keep tsgo running through the abandon, so the late answer can arrive and be acted on.
		const kill = vi.spyOn(child, "kill").mockReturnValue(true);
		const endStdin = vi.spyOn(child.stdin!, "end").mockReturnValue(child.stdin!);
		let answer!: () => void;
		const answered = new Promise<void>((resolve) => {
			answer = resolve;
		});
		updateSnapshot.mockImplementation(async function late(this: API, ...args) {
			await answered;
			return originalUpdateSnapshot.apply(this, args);
		});
		try {
			let invoked = false;
			const abandoned = withNativeSource("export const i = 9;", "/fixture/i.ts", () => {
				invoked = true;
				return 1;
			});
			while (updateSnapshot.mock.calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));

			abandonNativeSourceAnalysis();
			await expect(abandoned).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
			answer();
			// Without its checks the call would finish its work and run the callback by now.
			for (let attempt = 0; attempt < 20 && !invoked; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(invoked).toBe(false);
		} finally {
			updateSnapshot.mockRestore();
			kill.mockRestore();
			endStdin.mockRestore();
			child.kill("SIGKILL");
		}
		expect(await exited(child)).toBe(true);
	}, 15_000);

	it("ends the tsgo process that a client still connecting spawns after the abandon", async () => {
		await closeNativeSourceAnalysis();
		const connect = vi.spyOn(clientPrototype(), "connect");
		// The tsgo the client spawned; undefined until then.
		const child = () => (connect.mock.contexts[0] as ClientInternals | undefined)?.process;
		try {
			const abandoned = withNativeSource("export const j = 10;", "/fixture/j.ts", ({ sourceFile }) => sourceFile.text);
			// Microtasks only, to abandon before the spawn; bounded, since they would starve Vitest's timeout.
			for (let turn = 0; turn < 1000 && connect.mock.calls.length === 0; turn++) await Promise.resolve();
			expect(connect).toHaveBeenCalled();
			expect(child()).toBeUndefined();

			abandonNativeSourceAnalysis();
			await expect(abandoned).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
			await connect.mock.results[0]?.value;
			expect(child()?.pid).toBeDefined();
			expect(await exited(child()!)).toBe(true);
		} finally {
			// Before the restore, which clears the contexts that child() reads.
			child()?.kill("SIGKILL");
			connect.mockRestore();
		}

		expect(
			await withNativeSource("export const k = 11;", "/fixture/k.ts", ({ sourceFile }) => sourceFile.statements.length),
		).toBe(1);
	}, 15_000);

	it.each([
		"getSourceFile",
		"getSyntacticDiagnostics",
		"getSymbolsAtLocations",
		"getShorthandAssignmentValueSymbol",
		"getAliasedSymbol",
	])("sends nothing more for an abandoned call whose %s reply arrives late", async (heldMethod) => {
		await closeNativeSourceAnalysis();
		const prototype = clientPrototype();
		const originalRequest = prototype.apiRequest;
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		let hold!: (client: ClientInternals) => void;
		const held = new Promise<ClientInternals>((resolve) => {
			hold = resolve;
		});
		const request = vi
			.spyOn(prototype, "apiRequest")
			.mockImplementation(async function heldBack(this: ClientInternals, method, params) {
				const reply = await originalRequest.call(this, method, params);
				if (method === heldMethod) {
					hold(this);
					await released;
				}
				return reply;
			});
		let child: ChildProcess | undefined;
		try {
			// Two files, a shorthand and two aliases: every held reply has another request after it.
			const abandoned = withNativeProgram(
				new Map([
					["/fixture/l.ts", "const l = 1; export const m = { l }; export { l as n, m as o };"],
					["/fixture/p.ts", "export const p = 2;"],
				]),
				"/fixture/l.ts",
				({ sourceFile }) => sourceFile.text,
			);
			child = (await Promise.race([held, abandoned.then(() => undefined)]))?.process;
			expect(child).toBeDefined();
			// Keep tsgo running through the abandon, so a request sent after it would be answered.
			vi.spyOn(child!, "kill").mockReturnValue(true);
			vi.spyOn(child!.stdin!, "end").mockReturnValue(child!.stdin!);

			abandonNativeSourceAnalysis();
			await expect(abandoned).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
			const sent = request.mock.calls.length;
			release();
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(request.mock.calls.slice(sent).map(([method]) => method)).toEqual([]);
		} finally {
			release();
			request.mockRestore();
			if (child) {
				vi.mocked(child.kill).mockRestore();
				child.kill("SIGKILL");
			}
		}
		expect(await exited(child!)).toBe(true);
	}, 15_000);

	it("ends the tsgo process of a close that stalled, and settles that close", async () => {
		await closeNativeSourceAnalysis();
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot");
		await withNativeSource("export const q = 13;", "/fixture/q.ts", ({ sourceFile }) => sourceFile.text);
		const api = updateSnapshot.mock.contexts[0] as API;
		updateSnapshot.mockRestore();
		const child = (api as unknown as { client: ClientInternals }).client.process!;
		try {
			// A snapshot still open: API.close() releases it by request, whose reply stays unread.
			await api.updateSnapshot({ fileChanges: { invalidateAll: true } });
			child.stdout?.pause();
			const closing = closeNativeSourceAnalysis();
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(child.exitCode).toBeNull();

			abandonNativeSourceAnalysis();
			expect(await exited(child)).toBe(true);
			await closing;
		} finally {
			child.kill("SIGKILL");
		}
		expect(
			await withNativeSource("export const r = 14;", "/fixture/r.ts", ({ sourceFile }) => sourceFile.statements.length),
		).toBe(1);
	}, 15_000);

	it("ends the tsgo process of a failed call whose own cleanup stalled", async () => {
		await closeNativeSourceAnalysis();
		const originalUpdateSnapshot = API.prototype.updateSnapshot;
		let child: ChildProcess | undefined;
		// Fail the setup with the snapshot open and the transport stalled.
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot").mockImplementationOnce(async function failing(
			this: API,
			...args
		) {
			const snapshot = await originalUpdateSnapshot.apply(this, args);
			child = (this as unknown as { client: ClientInternals }).client.process;
			child?.stdout?.pause();
			vi.spyOn(snapshot, "getProject").mockReturnValue(undefined);
			return snapshot;
		});
		try {
			const failed = withNativeSource("export const s = 15;", "/fixture/s.ts", ({ sourceFile }) => sourceFile.text);
			while (!child) await new Promise((resolve) => setTimeout(resolve, 10));
			await new Promise((resolve) => setTimeout(resolve, 100));

			abandonNativeSourceAnalysis();
			await expect(failed).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
			expect(await exited(child)).toBe(true);
		} finally {
			updateSnapshot.mockRestore();
			child?.kill("SIGKILL");
		}
	}, 15_000);

	it("reopens after closing in the same thread", async () => {
		for (let round = 0; round < 3; round++) {
			await closeNativeSourceAnalysis();
			expect(
				await withNativeSource(
					"export const b = 2;",
					"/fixture/b.ts",
					({ sourceFile }) => sourceFile.statements.length,
				),
			).toBe(1);
		}
	}, 30_000);
});
