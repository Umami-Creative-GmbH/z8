import { afterEach, describe, expect, it } from "vitest";
import { closeServers, runInstrumentedChild, startCollector } from "@/test/instrumented-child";

const USER_AGENT = "client-user-agent-canary";
/** Request headers a proxy may set, and what each must not leave behind. */
const REQUESTS: { path: string; headers: Record<string, string>; addresses: string[] }[] = [
	{
		path: "/single",
		headers: { "x-forwarded-for": "203.0.113.42" },
		addresses: ["203.0.113.42"],
	},
	{
		path: "/list",
		headers: { "x-forwarded-for": "198.51.100.7, 203.0.113.42" },
		addresses: ["198.51.100.7", "203.0.113.42"],
	},
	{
		path: "/ipv6",
		headers: { "x-forwarded-for": "2001:db8::42" },
		addresses: ["2001:db8::42"],
	},
	{
		path: "/forwarded",
		headers: { forwarded: 'for="[2001:db8::43]:4711";proto=https' },
		addresses: ["2001:db8::43"],
	},
];

/** A setup link, whose code is a credential: its span is dropped, not cleaned. */
const SETUP_PATH = "/en/setup?code=setup-code-canary";

/** Send each request to an instrumented server that fails it, and return the server's output. */
async function runFailingRequests(collectorUrl?: string): Promise<string> {
	let responses: Promise<number[]> | undefined;
	const { exitCode, output } = await runInstrumentedChild("http-span-privacy-child.ts", {
		collectorUrl,
		env: { TEST_REQUESTS: String(REQUESTS.length + 1) },
		onOutput(printed) {
			const port = /LISTENING=(\d+);/.exec(printed)?.[1];
			if (!port || responses) return;
			responses = Promise.all(
				[...REQUESTS, { path: SETUP_PATH, headers: {} }].map(async ({ path, headers }) => {
					const response = await fetch(`http://127.0.0.1:${port}${path}`, {
						headers: { ...headers, "user-agent": USER_AGENT },
					});
					await response.text();
					return response.status;
				}),
			);
		},
	});
	expect(exitCode, output).toBe(0);
	expect(await responses).toEqual([...REQUESTS.map(() => 500), 500]);
	return output;
}

function expectNoClientData(received: string) {
	for (const data of [
		...REQUESTS.flatMap(({ addresses }) => addresses),
		USER_AGENT,
		"/en/setup",
		"setup-code-canary",
		"client.address",
		"network.peer.",
		"user_agent.",
	]) {
		expect(received).not.toContain(data);
	}
}

describe("HTTP span privacy (#2353)", () => {
	afterEach(closeServers);

	it("prints a failed request to the console without the client's address or user agent", async () => {
		const output = await runFailingRequests();

		for (const { path } of REQUESTS) expect(output).toContain(`"url.path": "${path}"`);
		expect(output).toContain('"http.request.method": "GET"');
		expect(output).toContain('"http.response.status_code": 500');
		expect(output).toContain('"error.type": "500"');
		expect(output).toContain('"exception.message": "handler failed"');
		expectNoClientData(output);
	}, 60_000);

	it("exports a failed request over OTLP without the client's address or user agent", async () => {
		const collector = await startCollector();
		const output = await runFailingRequests(collector.url);

		const spans = collector.spansOf("http");
		const attributes = spans.map((span) =>
			Object.fromEntries(
				span.attributes.map(({ key, value }) => [key, value.stringValue ?? value.intValue]),
			),
		);
		expect(attributes).toEqual(
			expect.arrayContaining(
				REQUESTS.map(({ path }) =>
					expect.objectContaining({
						"http.request.method": "GET",
						"url.path": path,
						"http.response.status_code": 500,
						"error.type": "500",
					}),
				),
			),
		);
		for (const span of spans) expect(JSON.stringify(span.events)).toContain("handler failed");
		expectNoClientData(collector.text());
		expectNoClientData(output);
	}, 60_000);
});
