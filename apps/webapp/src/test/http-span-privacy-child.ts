/**
 * Child process of `instrumentation.http-privacy.test.ts`: the real server instrumentation and an
 * HTTP server on which every request fails. It exits after TEST_REQUESTS requests.
 */
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import { registerTelemetry } from "./register-telemetry";

async function run() {
	await registerTelemetry();

	// Required after registration, as Next does, so that the instrumentation can patch it.
	const http = createRequire(import.meta.url)("node:http") as typeof import("node:http");
	let remaining = Number(process.env.TEST_REQUESTS);
	const server = http.createServer((_request, response) => {
		trace.getActiveSpan()?.recordException(new Error("handler failed"));
		response.statusCode = 500;
		response.setHeader("connection", "close");
		response.end("failed");
		response.on("close", () => {
			remaining -= 1;
			if (remaining > 0) return;
			// The registered handler flushes the exporter and exits. Windows cannot deliver the signal.
			// Deferred, as the instrumentation ends the span in its own "close" listener.
			setImmediate(() => process.emit("SIGTERM"));
		});
	});
	server.listen(0, "127.0.0.1", () => {
		console.log(`LISTENING=${(server.address() as AddressInfo).port};`);
	});
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
