import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	env: {
		APP_URL: "https://z8.example.test" as string | undefined,
	},
	getDomainConfig: vi.fn(),
}));
vi.mock("@/env", () => ({ env: mocks.env }));
vi.mock("./domain-service", () => ({ getDomainConfig: mocks.getDomainConfig }));
vi.mock("./platform-domain", () => ({ resolvePlatformOrganization: async () => null }));

import { isSameOriginRequest } from "./same-origin";

/** A browser upload as Next sees it behind the reverse proxy: its URL is the listening address. */
function upload(origin: string | null, host = "z8.example.test") {
	return new Request("http://localhost:3000/api/organization/equipment/photos/x", {
		method: "POST",
		headers: { host, ...(origin === null ? {} : { origin }) },
	});
}

describe("same-origin browser writes", () => {
	beforeEach(() => {
		mocks.getDomainConfig.mockReset().mockResolvedValue(null);
	});

	it("accepts the public origin although Next listens on another address", async () => {
		await expect(isSameOriginRequest(upload("https://z8.example.test"))).resolves.toBe(true);
	});

	it("accepts an organization's verified custom domain", async () => {
		mocks.getDomainConfig.mockResolvedValue({ domain: "zeit.customer.test" });
		await expect(
			isSameOriginRequest(upload("https://zeit.customer.test", "zeit.customer.test")),
		).resolves.toBe(true);
	});

	it.each([
		["another site", "https://attacker.test"],
		["the listening address", "http://localhost:3000"],
		["a missing origin", null],
	])("refuses %s", async (_name, origin) => {
		await expect(isSameOriginRequest(upload(origin))).resolves.toBe(false);
	});

	it("refuses a request routed to an unknown host", async () => {
		await expect(isSameOriginRequest(upload("https://unknown.test", "unknown.test"))).resolves.toBe(
			false,
		);
	});
});
