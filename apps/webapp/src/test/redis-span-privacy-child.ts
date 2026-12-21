/**
 * Child process of `instrumentation.redis-privacy.test.ts`: the real server instrumentation,
 * Redis client and rate limiter. It runs on Node because OpenTelemetry patches `ioredis`
 * through Node's module loader, which Vitest's module runner bypasses.
 */
import { trace } from "@opentelemetry/api";

async function run() {
	// The build phase starts telemetry but skips storage, health checks and setup.
	process.env.NEXT_PHASE = "phase-production-build";
	// Named in full because tsx reads "instrumentation.node" as a native addon.
	const { registerNodeRuntime } = (await import(
		new URL("../instrumentation.node.ts", import.meta.url).href
	)) as typeof import("@/instrumentation.node");
	await registerNodeRuntime();
	delete process.env.NEXT_PHASE;

	// Imported after registration so that the instrumentation can patch ioredis.
	const { checkRateLimit } = await import("@/lib/rate-limit");
	const { redis } = await import("@/lib/redis");
	// Not process arguments: OpenTelemetry records those as resource attributes.
	const { TEST_CLIENT_IP = "", TEST_SESSION_KEY = "", TEST_SESSION_VALUE = "" } = process.env;

	const result = await trace.getTracer("test").startActiveSpan("request", async (span) => {
		const outcome = await checkRateLimit(TEST_CLIENT_IP, "auth");
		await redis.set(TEST_SESSION_KEY, TEST_SESSION_VALUE);
		span.end();
		return outcome;
	});
	console.log(`RATE_LIMIT_REMAINING=${result.remaining}`);

	redis.disconnect();
	// The registered handler flushes the exporter and exits. Windows cannot deliver the signal.
	process.emit("SIGTERM");
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
