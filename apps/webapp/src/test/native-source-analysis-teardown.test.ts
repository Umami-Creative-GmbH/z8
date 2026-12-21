import { API } from "typescript/unstable/async";
import { describe, expect, it, vi } from "vitest";
import { closeLoadedNativeSourceAnalysis } from "./native-source-analysis-teardown";

describe("closeLoadedNativeSourceAnalysis", () => {
	it("does nothing, and loads nothing, in a file that never used native analysis", async () => {
		const close = vi.spyOn(API.prototype, "close");
		try {
			await closeLoadedNativeSourceAnalysis();
			expect(close).not.toHaveBeenCalled();
		} finally {
			close.mockRestore();
		}
	});

	it("closes the TypeScript client a file opened, so no tsgo process outlives it", async () => {
		const { withNativeSource } = await import("@/lib/typescript/native-source-analysis");
		await withNativeSource("export const a = 1;", "/fixture/a.ts", ({ sourceFile }) => sourceFile.text);
		const close = vi.spyOn(API.prototype, "close");
		try {
			await closeLoadedNativeSourceAnalysis();
			expect(close).toHaveBeenCalledTimes(1);
			await closeLoadedNativeSourceAnalysis();
			expect(close).toHaveBeenCalledTimes(1);
		} finally {
			close.mockRestore();
		}
	});
});
