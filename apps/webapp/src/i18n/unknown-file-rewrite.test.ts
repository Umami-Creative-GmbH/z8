import {
	getRewrittenUrl,
	unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

async function rewrittenPath(path: string): Promise<string | null> {
	const response = await unstable_getResponseFromNextConfig({
		url: `https://app.example.com${path}`,
		nextConfig,
	});
	const rewritten = getRewrittenUrl(response);
	return rewritten ? new URL(rewritten).pathname : null;
}

describe("unknown file rewrite (#2394)", () => {
	it.each([
		"/foo.txt",
		"/foo.php",
		"/foo.txt/",
		"/.env",
		"/foo.bar/baz",
		"/foo.php/sign-in",
		"/a.b/settings/teams",
	])("sends %s to a path without a route when no file answers it", async (path) => {
		expect(await rewrittenPath(path)).toBe("/en/_unknown-file");
	});

	it.each([
		"/",
		"/en",
		"/gsw/sign-in",
		"/team",
		"/en/foo.php",
		"/de/share/token.with.dots",
		"/share/token.with.dots",
		"/api/v1/openapi.json",
		"/_next/static/chunks/main.js",
	])("leaves %s alone", async (path) => {
		expect(await rewrittenPath(path)).toBeNull();
	});

	it("keeps proxying PostHog files", async () => {
		expect(await rewrittenPath("/ingest/static/array.js")).toBe("/static/array.js");
	});
});
