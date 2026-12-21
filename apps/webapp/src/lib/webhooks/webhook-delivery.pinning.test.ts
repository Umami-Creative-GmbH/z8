import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Delivery goes through the real undici dispatcher here: only URL validation is
// replaced, so it can vouch for a loopback address under a name no DNS knows.
// Bun swaps the bare `undici` specifier for a built-in stub whose Agent has no
// close() and whose fetch ignores the dispatcher, which drops the address pin.
const validation = vi.hoisted(() => ({ addresses: [] as { address: string; family: 4 | 6 }[] }));

vi.mock("./url-validation", () => ({
	resolveAndValidateUrl: async () => ({ valid: true, addresses: validation.addresses }),
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }),
}));

const { executeWebhookRequest } = await import("./webhook-delivery");

describe("executeWebhookRequest connection pinning", () => {
	let server: Server;
	let port: number;
	const received: { host?: string; body: string }[] = [];

	beforeAll(async () => {
		server = createServer((request, response) => {
			let body = "";
			request.on("data", (chunk: Buffer) => {
				body += chunk.toString("utf8");
			});
			request.on("end", () => {
				received.push({ host: request.headers.host, body });
				response.end("accepted");
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		port = (server.address() as AddressInfo).port;
		validation.addresses = [{ address: "127.0.0.1", family: 4 }];
	});

	afterAll(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it("connects only to the validated address, never resolving the hostname again", async () => {
		const result = await executeWebhookRequest({
			url: `http://webhook.pinned.invalid:${port}/events`,
			payload: {
				id: "event-1",
				type: "password_changed",
				createdAt: "2026-01-01",
				data: {},
			},
			secret: "secret",
			eventType: "password_changed",
			deliveryId: "delivery-1",
		});

		expect(result).toMatchObject({ success: true, httpStatus: 200, responseBody: "accepted" });
		expect(received).toEqual([
			{ host: `webhook.pinned.invalid:${port}`, body: expect.stringContaining('"id":"event-1"') },
		]);
	});
});
