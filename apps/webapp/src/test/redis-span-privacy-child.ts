/**
 * Child process of `instrumentation.redis-privacy.test.ts`: the real server instrumentation,
 * Redis client and rate limiter.
 */
import { createRequire } from "node:module";
import { trace } from "@opentelemetry/api";
import { registerTelemetry } from "./register-telemetry";

async function run() {
	await registerTelemetry();

	// Required after registration so that the instrumentation can patch ioredis: on Bun its hook
	// sees require, not import.
	createRequire(import.meta.url)("ioredis");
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
