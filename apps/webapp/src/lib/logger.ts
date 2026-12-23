import { trace } from "@opentelemetry/api";
import pino from "pino";
import { env } from "@/env";
import { isSqlState, withoutBoundValues } from "./query-error-privacy";

const isDev = env.NODE_ENV === "development";
const hasRemoteOtel = Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT);

const transport = isDev
	? {
			// Let Pino resolve the package at runtime. Turbopack emits a module ID for require.resolve.
			target: "pino-pretty",
			options: {
				colorize: true,
				translateTime: "HH:MM:ss Z",
				ignore: "pid,hostname",
			},
		}
	: hasRemoteOtel
		? {
				// The image includes this worker and its dependencies for Pino to load by name.
				target: "pino-opentelemetry-transport",
			}
		: undefined;

type RedisCommand = { name: string };
type SerializedError = Record<string, unknown> & { raw: unknown };

const serializedErrorPrototype = Object.getPrototypeOf(pino.stdSerializers.err(new Error()));

function isSerializedError(value: unknown): value is SerializedError {
	return serializedErrorPrototype.isPrototypeOf(value);
}

/** The command ioredis attaches to its errors, without the arguments: they hold keys and values. */
function redisCommandOf(error: unknown): RedisCommand | undefined {
	const command = (error as { command?: { name?: unknown; args?: unknown } } | null)?.command;
	return typeof command?.name === "string" && Array.isArray(command.args)
		? { name: command.name }
		: undefined;
}

/**
 * An error, then its causes. Pino appends the message and stack of each cause but not its fields,
 * so what a log line should name of a cause is looked up here.
 */
function* withCauses(error: unknown): Generator<Record<string, unknown>> {
	const seen = new Set<unknown>();
	for (
		let current = error as Record<string, unknown> | null | undefined;
		current && !seen.has(current);
		current = current.cause as typeof current
	) {
		seen.add(current);
		yield current;
	}
}

/** Changes only pino's copies of the errors, never the errors themselves. */
function withoutRedisArguments(value: unknown): unknown {
	const command = redisCommandOf(value);
	if (!isSerializedError(value)) {
		// Pino copies a list of errors as it is, such as `previousErrors` of a failed transaction.
		return command ? { ...(value as object), command } : value;
	}

	for (const [key, field] of Object.entries(value)) {
		value[key] = Array.isArray(field)
			? field.map(withoutRedisArguments)
			: withoutRedisArguments(field);
	}
	if (command) value.command = command;
	else if (value.command === undefined) {
		const causeCommand = [...withCauses(value.raw)].map(redisCommandOf).find(Boolean);
		if (causeCommand) value.command = causeCommand;
	}
	return value;
}

/** What PostgreSQL names of a failure. */
const POSTGRES_IDENTIFIERS = ["code", "constraint", "schema", "table", "column"] as const;

/** Add what PostgreSQL names when its error is a cause. */
function withPostgresIdentifiers(value: unknown): unknown {
	if (!isSerializedError(value)) return value;
	const postgresError = [...withCauses(value.raw)].find(({ code }) => isSqlState(code));
	if (postgresError) {
		for (const key of POSTGRES_IDENTIFIERS) value[key] ??= postgresError[key];
	}
	return value;
}

function serializeError(error: Error): unknown {
	const serialized = pino.stdSerializers.err(withoutBoundValues(error));
	return withPostgresIdentifiers(withoutRedisArguments(serialized));
}

export const logger = pino({
	level: env.LOG_LEVEL || (isDev ? "debug" : "info"),
	transport,
	// Pino serializes errors only under `err`; this codebase logs them as `{ error }`,
	// whose Error properties are not enumerable and would otherwise log as `{}`.
	// `err` is replaced too, so that neither key logs the arguments of a failed Redis command or query.
	serializers: { err: serializeError, error: serializeError },
	hooks: {
		// Pino takes a missing message from the raw error, and other keys pass no serializer.
		logMethod(args, method) {
			method.apply(this, args.map(withoutBoundValues) as typeof args);
		},
	},
	mixin() {
		const span = trace.getActiveSpan();
		if (!span) return {};

		const spanContext = span.spanContext();
		return {
			trace_id: spanContext.traceId,
			span_id: spanContext.spanId,
		};
	},
});

export function createLogger(component: string) {
	return logger.child({ component });
}
