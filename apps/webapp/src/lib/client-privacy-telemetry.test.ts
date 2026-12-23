import { SpanKind } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it, vi } from "vitest";
import { ClientPrivacySpanProcessor } from "./client-privacy-telemetry";

function exportedAttributes(kind: SpanKind, attributes: ReadableSpan["attributes"]) {
	const onEnd = vi.fn<SpanProcessor["onEnd"]>();
	new ClientPrivacySpanProcessor({ onEnd } as unknown as SpanProcessor).onEnd({
		kind,
		attributes,
	} as ReadableSpan);
	return onEnd.mock.calls[0]?.[0].attributes;
}

describe("ClientPrivacySpanProcessor (#2353)", () => {
	it("removes the client from a server span with the old attribute names", () => {
		expect(
			exportedAttributes(SpanKind.SERVER, {
				"http.method": "GET",
				"http.target": "/dashboard",
				"http.route": "/dashboard",
				"http.status_code": 500,
				"http.client_ip": "203.0.113.42",
				"http.user_agent": "browser",
				"net.host.name": "app.example.com",
				"net.peer.ip": "203.0.113.42",
				"net.peer.port": 4711,
				"net.sock.peer.addr": "203.0.113.42",
				"http.request.header.x_forwarded_for": ["203.0.113.42"],
			}),
		).toEqual({
			"http.method": "GET",
			"http.target": "/dashboard",
			"http.route": "/dashboard",
			"http.status_code": 500,
			"net.host.name": "app.example.com",
		});
	});

	it("removes captured headers that hold the client's address or user agent", () => {
		expect(
			exportedAttributes(SpanKind.SERVER, {
				"http.request.header.x-forwarded-for": ["2001:db8::42"],
				"http.request.header.forwarded": ["for=203.0.113.42"],
				"http.request.header.x-real-ip": ["203.0.113.42"],
				"http.request.header.user-agent": ["browser"],
				"http.request.header.accept": ["text/html"],
			}),
		).toEqual({ "http.request.header.accept": ["text/html"] });
	});

	it("keeps the address of our own target on an outgoing request", () => {
		const target = { "server.address": "db.internal", "network.peer.address": "10.0.0.5" };
		expect(exportedAttributes(SpanKind.CLIENT, target)).toEqual(target);
	});
});
