import type { ChildProcess } from "node:child_process";
import { API } from "typescript/unstable/async";
import { describe, expect, it, vi } from "vitest";
import { abandonLoadedNativeSourceAnalysis } from "./native-source-analysis-teardown";

/** Whether the child process has exited, waiting up to five seconds. */
async function exited(child: ChildProcess): Promise<boolean> {
	for (let attempt = 0; attempt < 50 && child.exitCode === null && child.signalCode === null; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return child.exitCode !== null || child.signalCode !== null;
}

describe("abandonLoadedNativeSourceAnalysis", () => {
	it("does nothing, and loads nothing, in a file that never used native analysis", () => {
		const close = vi.spyOn(API.prototype, "close");
		try {
			abandonLoadedNativeSourceAnalysis();
			expect(close).not.toHaveBeenCalled();
		} finally {
			close.mockRestore();
		}
	});

	it("ends the tsgo process a file opened without waiting on TypeScript, once", async () => {
		const { withNativeSource } = await import("@/lib/typescript/native-source-analysis");
		const updateSnapshot = vi.spyOn(API.prototype, "updateSnapshot");
		await withNativeSource("export const a = 1;", "/fixture/a.ts", ({ sourceFile }) => sourceFile.text);
		// Test-only reach into the client: the tsgo child it spawned.
		const child = (updateSnapshot.mock.contexts[0] as unknown as { client: { process: ChildProcess } }).client
			.process;
		updateSnapshot.mockRestore();
		const close = vi.spyOn(API.prototype, "close");
		try {
			abandonLoadedNativeSourceAnalysis();
			expect(close).not.toHaveBeenCalled();
			expect(await exited(child)).toBe(true);
			abandonLoadedNativeSourceAnalysis();
			expect(close).not.toHaveBeenCalled();
		} finally {
			close.mockRestore();
		}
	});
});
