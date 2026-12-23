/**
 * Child process of `instrumentation.query-privacy.test.ts`: the real server instrumentation, with
 * spans that record failed queries and an uncaught one printed as Next prints it.
 */
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { registerTelemetry } from "./register-telemetry";

function postgresError(message: string, fields: Record<string, string>): Error {
	const error = Object.assign(new Error(message), { severity: "ERROR", ...fields });
	error.name = "error";
	return error;
}

async function run() {
	await registerTelemetry();
	const { TEST_CLIENT_IP = "", TEST_NOTE = "" } = process.env;

	const rejected = postgresError(`invalid input syntax for type inet: "${TEST_CLIENT_IP}"`, {
		code: "22P02",
		where: `unnamed portal parameter $1 = '${TEST_CLIENT_IP}'`,
	});
	const violation = postgresError('null value in column "token" violates not-null constraint', {
		code: "23502",
		table: "session",
		detail: `Failing row contains (${TEST_CLIENT_IP}, ${TEST_NOTE}).`,
	});
	const query = new DrizzleQueryError(
		'insert into "session" ("ip_address", "note") values ($1, $2)',
		[TEST_CLIENT_IP, TEST_NOTE],
		violation,
	);

	const tracer = trace.getTracer("@opentelemetry/instrumentation-test");
	for (const [name, error] of Object.entries({ rejected, violation, query })) {
		const span = tracer.startSpan(name);
		span.recordException(error);
		span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
		span.end();
	}
	// Instrumentations may set the status without recording an exception.
	const statusOnly = tracer.startSpan("status-only");
	statusOnly.setStatus({ code: SpanStatusCode.ERROR, message: rejected.message });
	statusOnly.end();

	const uncaught = new Error("Pairing failed", { cause: query });
	console.error("UNCAUGHT", uncaught);
	if (uncaught.cause !== query || !query.message.includes(TEST_CLIENT_IP)) {
		throw new Error("The error itself was changed");
	}

	// The registered handler flushes the exporter and exits. Windows cannot deliver the signal.
	process.emit("SIGTERM");
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
