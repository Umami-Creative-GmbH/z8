import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API } from "typescript/unstable/async";
import { closeNativeSourceAnalysis, withNativeSource } from "./native-source-analysis";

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

	it("bounds a call that cannot finish and keeps later calls working", async () => {
		await closeNativeSourceAnalysis();
		const updateSnapshot = vi
			.spyOn(API.prototype, "updateSnapshot")
			.mockReturnValueOnce(new Promise(() => undefined));
		try {
			const stuck = withNativeSource(
				"export const e = 5;",
				"/fixture/e.ts",
				({ sourceFile }) => sourceFile.statements.length,
				{ timeoutMs: 1_000 },
			);
			const queued = withNativeSource("export const f = 6;", "/fixture/f.ts", ({ sourceFile }) => sourceFile.statements.length);

			await expect(stuck).rejects.toThrowError("Native source analysis did not finish within 1000 ms");
			expect(await queued).toBe(1);
		} finally {
			updateSnapshot.mockRestore();
		}
	}, 30_000);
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
