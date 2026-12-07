import { describe, expect, test } from "vitest";
import { getAuditContextFromRequest, maskIpAddress, parseUserAgent } from "./audit-context";

describe("Audit Context Middleware", () => {
	// These tests are for the pure functions that don't need mocking

	test("parseUserAgent should detect Chrome browser", async () => {
		const result = parseUserAgent(
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
		);

		expect(result.browser).toBe("Chrome");
		expect(result.os).toBe("Windows");
		expect(result.device).toBe("Desktop");
	});

	test("parseUserAgent should detect Firefox browser", async () => {
		const result = parseUserAgent(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0",
		);

		expect(result.browser).toBe("Firefox");
		expect(result.os).toBe("macOS");
		expect(result.device).toBe("Desktop");
	});

	test("parseUserAgent should detect Safari browser", async () => {
		const result = parseUserAgent(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
		);

		expect(result.browser).toBe("Safari");
		expect(result.os).toBe("macOS");
	});

	test("parseUserAgent should detect mobile devices", async () => {
		const result = parseUserAgent(
			"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
		);

		expect(result.os).toBe("iOS");
		expect(result.device).toBe("Mobile");
	});

	test("parseUserAgent should handle undefined input", async () => {
		const result = parseUserAgent(undefined);

		expect(result.browser).toBeUndefined();
		expect(result.os).toBeUndefined();
		expect(result.device).toBeUndefined();
	});

	test("maskIpAddress should mask IPv4 addresses", async () => {
		expect(maskIpAddress("192.168.1.100")).toBe("192.168.xxx.xxx");
		expect(maskIpAddress("10.0.0.1")).toBe("10.0.xxx.xxx");
	});

	test("maskIpAddress should mask IPv6 addresses", async () => {
		const result = maskIpAddress("2001:0db8:85a3:0000:0000:8a2e:0370:7334");
		expect(result).toContain("xxxx");
	});

	test("maskIpAddress should handle undefined input", async () => {
		expect(maskIpAddress(undefined)).toBeUndefined();
	});

	test("getAuditContextFromRequest should extract headers", async () => {
		const mockRequest = new Request("https://example.com", {
			headers: {
				"x-forwarded-for": "1.2.3.4, 5.6.7.8",
				"user-agent": "Test Browser/1.0",
			},
		});

		const context = getAuditContextFromRequest(mockRequest);

		expect(context.ipAddress).toBe("1.2.3.4");
		expect(context.userAgent).toBe("Test Browser/1.0");
	});

	test("getAuditContextFromRequest should handle x-real-ip header", async () => {
		const mockRequest = new Request("https://example.com", {
			headers: {
				"x-real-ip": "10.20.30.40",
			},
		});

		const context = getAuditContextFromRequest(mockRequest);

		expect(context.ipAddress).toBe("10.20.30.40");
	});

	test("getAuditContextFromRequest should handle cf-connecting-ip header (Cloudflare)", async () => {
		const mockRequest = new Request("https://example.com", {
			headers: {
				"cf-connecting-ip": "203.0.113.50",
			},
		});

		const context = getAuditContextFromRequest(mockRequest);

		expect(context.ipAddress).toBe("203.0.113.50");
	});
});
