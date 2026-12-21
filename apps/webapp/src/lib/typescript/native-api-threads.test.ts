import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

// Vitest's threads pool runs every test file of a run in one process. TypeScript 7's
// synchronous API names its Windows pipe `tsgo-sync-<pid>-<Date.now()>`, so two test
// threads opening native source analysis in the same millisecond collided: tsgo logged
// "failed to create pipe transport: ... access denied" and the other side failed with
// "SyncRpcChannel: timed out connecting to named pipe". Each thread here opens its own
// analysis at the same moment, as parallel test files do.
const analysisModule = fileURLToPath(new URL("./native-source-analysis.ts", import.meta.url));
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");
import(pathToFileURL(workerData.analysisModule).href).then((analysis) => {
	const barrier = workerData.barrier;
	Atomics.add(barrier, 0, 1);
	while (Atomics.load(barrier, 0) < workerData.threads) {}
	try {
		const statements = analysis.withNativeSource(
			"export const answer = 42;",
			"/fixture/answer.ts",
			({ sourceFile }) => sourceFile.statements.length,
		);
		analysis.closeNativeSourceAnalysis();
		parentPort.postMessage(statements);
	} catch (error) {
		parentPort.postMessage(String(error && error.message));
	}
});
`;

describe("native source analysis across threads of one process", () => {
	it("opens in every thread when parallel test files start it at the same moment", async () => {
		const threads = 6;
		const barrier = new Int32Array(new SharedArrayBuffer(4));

		const outcomes = await Promise.all(
			Array.from(
				{ length: threads },
				() =>
					new Promise<unknown>((resolve, reject) => {
						const worker = new Worker(workerSource, {
							eval: true,
							workerData: { analysisModule, barrier, threads },
						});
						worker.once("message", (outcome: unknown) => {
							resolve(outcome);
							void worker.terminate();
						});
						worker.once("error", reject);
					}),
			),
		);

		expect(outcomes).toEqual(Array.from({ length: threads }, () => 1));
	}, 60_000);
});
