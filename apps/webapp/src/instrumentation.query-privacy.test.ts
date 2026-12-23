import { afterEach, describe, expect, it } from "vitest";
import { closeServers, runInstrumentedChild, startCollector } from "@/test/instrumented-child";

const CLIENT_IP = "203.0.113.42";
const NOTE = "Caring for my sick child\n    at clinic (file:///Dr-Example.js:1:2)";
const QUERY = 'insert into "session" ("ip_address", "note") values ($1, $2)';

async function runFailedQueries(collectorUrl?: string): Promise<string> {
	const { exitCode, output } = await runInstrumentedChild("query-span-privacy-child.ts", {
		collectorUrl,
		env: { TEST_CLIENT_IP: CLIENT_IP, TEST_NOTE: NOTE },
	});
	expect(exitCode, output).toBe(0);
	return output;
}

function expectNoBoundValues(received: string) {
	for (const value of [CLIENT_IP, "sick child", "Dr-Example"]) {
		expect(received).not.toContain(value);
	}
}

describe("failed query privacy (#2355)", () => {
	afterEach(closeServers);

	it("prints failed queries to the console without their bound values", async () => {
		const output = await runFailedQueries();

		for (const name of ["rejected", "violation", "query", "status-only"]) {
			// Bun and Node quote strings differently.
			expect(output).toMatch(new RegExp(`name: ["']${name}["']`));
		}
		expect(output).toContain(QUERY);
		expect(output).toMatch(/["']exception\.type["']: ["']22P02["']/);
		expect(output).toContain("invalid input syntax for type inet");
		expectNoBoundValues(output);
	}, 60_000);

	it("prints an uncaught error with its query, SQLSTATE and frames only", async () => {
		const printed = (await runFailedQueries()).split("UNCAUGHT")[1] ?? "";

		expect(printed).toContain("Pairing failed");
		expect(printed).toContain(`Failed query: ${QUERY}`);
		expect(printed).toContain("23502");
		expect(printed).toContain("query-span-privacy-child.ts");
		expectNoBoundValues(printed);
	}, 60_000);

	it("exports failed queries over OTLP without their bound values", async () => {
		const collector = await startCollector();
		const output = await runFailedQueries(collector.url);

		const spans = Object.fromEntries(
			collector.spansOf("test").map((span) => [span.name, JSON.stringify(span)]),
		);
		expect(spans.query).toContain(JSON.stringify(QUERY).slice(1, -1));
		expect(spans.query).toContain("query-span-privacy-child.ts");
		expect(spans.rejected).toContain("22P02");
		expect(spans.violation).toContain("23502");
		expect(spans["status-only"]).toContain("invalid input syntax for type inet");
		expect(spans.instrumented).toContain("(code: 22007)");
		expect(spans.instrumented).toContain('Retried \\"session.insert\\"');
		expectNoBoundValues(collector.text());
		expectNoBoundValues(output);
	}, 60_000);
});
