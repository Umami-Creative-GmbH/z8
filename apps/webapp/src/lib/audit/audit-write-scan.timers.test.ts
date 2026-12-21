import type { ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { API } from "typescript/unstable/async";
import { afterEach, describe, expect, it, vi } from "vitest";
import { abandonLoadedNativeSourceAnalysis } from "@/test/native-source-analysis-teardown";

const webapp = resolve(import.meta.dirname, "../../..");

describe("scanAuditWrites with fake timers", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("refuses fake timers, even when they were on before the scan was imported", async () => {
		vi.useFakeTimers();
		vi.resetModules();
		const { scanAuditWrites } = await import("./audit-write-scan");

		await expect(scanAuditWrites(webapp)).rejects.toThrowError("The audit write scan needs real timers");
	}, 30_000);
});

describe("an abandoned audit write scan", () => {
	it("rejects at once and ends its tsgo process", async () => {
		// Imported here: the test above reset the module registry, and the scan rejects with its class.
		const { scanAuditWrites } = await import("./audit-write-scan");
		const { NativeSourceAnalysisAbandonedError } = await import("@/lib/typescript/native-source-analysis");
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot");
		try {
			const scan = scanAuditWrites(webapp);
			// Test-only reach into the client: the tsgo child it spawned once it connected.
			let child: ChildProcess | undefined;
			for (let attempt = 0; attempt < 100 && !child; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				child = (updateSnapshot.mock.contexts[0] as { client?: { process?: ChildProcess } } | undefined)
					?.client?.process;
			}
			expect(child).toBeDefined();

			abandonLoadedNativeSourceAnalysis();
			await expect(scan).rejects.toBeInstanceOf(NativeSourceAnalysisAbandonedError);
			for (let attempt = 0; attempt < 50 && child?.exitCode === null && child.signalCode === null; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
		} finally {
			updateSnapshot.mockRestore();
		}
	}, 15_000);
});
