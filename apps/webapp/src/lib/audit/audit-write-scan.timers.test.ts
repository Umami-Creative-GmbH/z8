import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("scanAuditWrites with fake timers", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("refuses fake timers, even when they were on before the scan was imported", async () => {
		vi.useFakeTimers();
		vi.resetModules();
		const { scanAuditWrites } = await import("./audit-write-scan");

		await expect(scanAuditWrites(resolve(import.meta.dirname, "../../.."))).rejects.toThrowError(
			"The audit write scan needs real timers",
		);
	}, 30_000);
});
