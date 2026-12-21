// @vitest-environment node
import { SpanKind, trace } from "@opentelemetry/api";
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
	getCacheHandler,
	initializeCacheHandlers,
	isBuiltInCacheHandler,
} from "next/dist/server/use-cache/handlers";
import { afterEach, expect, it } from "vitest";
import { FixturePerformanceSpanProcessor } from "./performance-fixture-observer";

let processor: FixturePerformanceSpanProcessor | undefined;
afterEach(async () => {
	await processor?.shutdown();
	trace.disable();
});

// The observer refuses a Next version it was not qualified for, so an unqualified
// upgrade of the installed `next` fails here instead of losing cache evidence silently.
it("observes the installed Next version's native default cache handler", async () => {
	const exporter = new InMemorySpanExporter();
	processor = new FixturePerformanceSpanProcessor(new SimpleSpanProcessor({ exporter }));
	const provider = new TracerProvider({ spanProcessors: [processor] });
	trace.setGlobalTracerProvider(provider);
	initializeCacheHandlers(50 * 1024 * 1024);
	const handler = getCacheHandler("default");
	if (!handler) throw new Error("Installed default handler is unavailable");

	const request = provider
		.getTracer("observer-test")
		.startSpan("request", { kind: SpanKind.SERVER });
	expect(await handler.get("observer-test-key", [])).toBeUndefined();
	await handler.set(
		"observer-test-key",
		Promise.resolve({
			value: new Blob(["cached"]).stream(),
			tags: [],
			stale: 0,
			timestamp: performance.timeOrigin + performance.now(),
			expire: 60,
			revalidate: 60,
		}),
	);
	const hit = await handler.get("observer-test-key", []);
	expect(await new Response(hit?.value).text()).toBe("cached");
	request.end();

	const spans = exporter.getFinishedSpans();
	expect(spans.find((span) => span.name === "request")?.attributes["z8.perf.cache.coverage"]).toBe(
		true,
	);
	expect(
		spans
			.filter((span) => span.name === "fixture.cache.get")
			.map((span) => span.attributes["z8.perf.cache.hit"]),
	).toEqual([false, true]);
	expect(getCacheHandler("default")).toBe(handler);
	expect(isBuiltInCacheHandler("default")).toBe(true);
});
