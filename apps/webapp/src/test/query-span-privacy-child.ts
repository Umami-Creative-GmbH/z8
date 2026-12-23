/**
 * Child process of `instrumentation.query-privacy.test.ts`: the real server instrumentation, with
 * spans that record failed queries and an uncaught one printed as Next prints it.
 */
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { postgresFailure } from "./postgres-failure";
import { registerTelemetry } from "./register-telemetry";

async function run() {
	await registerTelemetry();
	const { TEST_CLIENT_IP = "", TEST_NOTE = "" } = process.env;

	const rejected = postgresFailure(`invalid input syntax for type inet: "${TEST_CLIENT_IP}"`, {
		code: "22P02",
		where: `unnamed portal parameter $1 = '${TEST_CLIENT_IP}'`,
	});
	const violation = postgresFailure('null value in column "token" violates not-null constraint', {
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
	// The pg instrumentation names the SQLSTATE in the event only, and sets the raw message.
	const instrumented = tracer.startSpan("instrumented");
	instrumented.recordException("PostgreSQL error of type 'error' occurred (code: 22007)");
	instrumented.addEvent("other", { note: 'Retried "session.insert"' });
	instrumented.setStatus({
		code: SpanStatusCode.ERROR,
		message: `invalid value "${TEST_CLIENT_IP}" for "YYYY"`,
	});
	instrumented.end();
	// An instrumentation may also set the status without recording an exception.
	for (const [name, message] of Object.entries({
		"status-only": rejected.message,
		"status-date": `timestamp out of range: "${TEST_CLIENT_IP}"`,
		"status-double": `"${TEST_CLIENT_IP}" is out of range for type double precision`,
	})) {
		const span = tracer.startSpan(name);
		span.setStatus({ code: SpanStatusCode.ERROR, message });
		span.end();
	}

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
