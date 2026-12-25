import { describe, expect, it } from "vitest";
import { parseConnectionResult } from "./connection-result";

describe("parseConnectionResult", () => {
	it("reads the outcomes the OAuth routes send", () => {
		expect(parseConnectionResult({ connected: "google" })).toEqual({ connected: "google" });
		expect(parseConnectionResult({ error: "expired" })).toEqual({ error: "expired" });
	});

	it("ignores anything else, so a link cannot put its own text on the page", () => {
		expect(parseConnectionResult({})).toBeNull();
		expect(parseConnectionResult({ connected: "icloud" })).toBeNull();
		expect(parseConnectionResult({ error: "Call 0900-12345" })).toBeNull();
		expect(parseConnectionResult({ error: ["expired", "failed"] })).toBeNull();
	});
});
