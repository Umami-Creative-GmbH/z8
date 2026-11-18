import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

describe("WorkerQueueContent request boundary", () => {
	it("enters the request before reading a session-bound stats snapshot", () => {
		const contentStart = source.indexOf("async function WorkerQueueContent");
		const contentEnd = source.indexOf("\nfunction WorkerQueueLoading", contentStart);
		const contentSource = source.slice(contentStart, contentEnd);
		const connectionIndex = contentSource.indexOf("await connection();");
		const statsIndex = contentSource.indexOf("const statsResult = await getWorkerQueueSnapshot();");

		expect(connectionIndex).toBeGreaterThanOrEqual(0);
		expect(statsIndex).toBeGreaterThan(connectionIndex);
		expect(contentSource).not.toMatch(/["']use cache/);
	});
});
