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

/** Pino appends the message and stack of each cause but not its fields, so find the command here. */
function redisCommandOfCause(error: unknown): RedisCommand | undefined {
	const seen = new Set<unknown>();
	let cause = (error as Error).cause;
	while (cause && !seen.has(cause)) {
		const command = redisCommandOf(cause);
		if (command) return command;
		seen.add(cause);
		cause = (cause as Error).cause;
	}
	return undefined;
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
		const causeCommand = redisCommandOfCause(value.raw);
		if (causeCommand) value.command = causeCommand;
	}
	return value;
}

/** What PostgreSQL names of a failure. */
const POSTGRES_IDENTIFIERS = ["code", "constraint", "schema", "table", "column"] as const;

/** Add what PostgreSQL names when its error is a cause, whose fields pino does not log. */
function withPostgresIdentifiers(value: unknown): unknown {
	if (!isSerializedError(value)) return value;
	const seen = new Set<unknown>();
	let error = value.raw as Record<string, unknown> | null | undefined;
	while (error && !seen.has(error)) {
		if (isSqlState(error.code)) {
			for (const key of POSTGRES_IDENTIFIERS) value[key] ??= error[key];
			break;
		}
		seen.add(error);
		error = error.cause as typeof error;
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
