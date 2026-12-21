import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeNativeSourceAnalysis, withNativeSource } from "./native-source-analysis";

// Vitest's threads pool runs every test file of a run in one process. TypeScript 7's
// synchronous API names its Windows pipe `tsgo-sync-<pid>-<Date.now()>`, so two test
// threads opening native source analysis in the same millisecond collided: tsgo logged
// "failed to create pipe transport: ... access denied" and the other side failed with
// "SyncRpcChannel: timed out connecting to named pipe". Frozen fake clocks made every
// thread pick the same name.
const analysisModule = fileURLToPath(new URL("./native-source-analysis.ts", import.meta.url));
const BARRIER_TIMEOUT_MS = 20_000;
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");
const { analysisModule, barrier, threads, frozenNow, barrierTimeoutMs } = workerData;
import(pathToFileURL(analysisModule).href).then((analysis) => {
	if (frozenNow !== undefined) Date.now = () => frozenNow;
	Atomics.add(barrier, 0, 1);
	Atomics.notify(barrier, 0);
	const deadline = performance.now() + barrierTimeoutMs;
	for (let seen = Atomics.load(barrier, 0); seen < threads; seen = Atomics.load(barrier, 0)) {
		if (performance.now() > deadline) return parentPort.postMessage("barrier timed out");
		Atomics.wait(barrier, 0, seen, 50);
	}
	try {
		const statements = analysis.withNativeSource(
			"export const answer = 42;",
			"/fixture/answer.ts",
			({ sourceFile }) => sourceFile.statements.length,
		);
		analysis.closeNativeSourceAnalysis();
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
	afterEach(() => {
		vi.useRealTimers();
		closeNativeSourceAnalysis();
	});

	it("opens in every thread when parallel test files start it at the same moment", async () => {
		expect(await openInParallelThreads(6)).toEqual([1, 1, 1, 1, 1, 1]);
	}, 60_000);

	it("opens in every thread even when their clocks are frozen at the same instant", async () => {
		expect(await openInParallelThreads(4, Date.UTC(2026, 0, 1))).toEqual([1, 1, 1, 1]);
	}, 60_000);

	it("opens under fake timers and leaves the faked clock as it found it", () => {
		vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
		closeNativeSourceAnalysis();

		const statements = withNativeSource(
			"export const a = 1;",
			"/fixture/a.ts",
			({ sourceFile }) => sourceFile.statements.length,
		);

		expect(statements).toBe(1);
		expect(Date.now()).toBe(Date.UTC(2026, 0, 1));
	}, 30_000);

	it("relies on TypeScript reading the clock only to name the pipe while the API opens", () => {
		// openNativeApi answers Date.now() during `new API()` with a fixed identity. That is
		// safe only while the pipe name is the sole clock read on that path; a TypeScript
		// upgrade that used Date.now() for, say, a connect deadline would spin forever.
		const api = join(
			dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
			"dist/api",
		);
		const clockReads = (file: string) =>
			readFileSync(join(api, file), "utf8").match(/Date\.now\(\)/g)?.length ?? 0;

		const channel = readFileSync(join(api, "syncChannel.js"), "utf8");
		expect(clockReads("syncChannel.js")).toBe(1);
		expect(channel).toMatch(
			/const pipePath = `[^`]*tsgo-sync-\$\{process\.pid\}-\$\{Date\.now\(\)\}`;/,
		);
		expect(clockReads("sync/api.js")).toBe(0);
		expect(clockReads("sync/client.js")).toBe(0);
	});

	it("reopens after closing in the same thread", () => {
		for (let round = 0; round < 3; round++) {
			closeNativeSourceAnalysis();
			expect(
				withNativeSource(
					"export const b = 2;",
					"/fixture/b.ts",
					({ sourceFile }) => sourceFile.statements.length,
				),
			).toBe(1);
		}
	}, 30_000);
});
