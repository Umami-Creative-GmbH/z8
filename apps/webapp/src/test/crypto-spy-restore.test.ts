// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// Bun declares Crypto.prototype methods non-configurable, so vi.spyOn copied that
// descriptor onto the crypto instance and mockRestore could never remove the spy:
// one test's randomUUID spy kept answering every later test in the file.
describe("crypto spies in the unit project", () => {
	it.each(["randomUUID", "getRandomValues"] as const)(
		"restores crypto.%s once the spy is restored",
		(method) => {
			const original = crypto[method];
			const spy = vi.spyOn(crypto, method);
			spy.mockRestore();

			expect(crypto[method]).toBe(original);
			expect(vi.isMockFunction(crypto[method])).toBe(false);
		},
	);

	it("still answers with the real implementation after a restored spy", () => {
		vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
		vi.restoreAllMocks();

		expect(crypto.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(crypto.randomUUID()).not.toBe(crypto.randomUUID());
	});
});
