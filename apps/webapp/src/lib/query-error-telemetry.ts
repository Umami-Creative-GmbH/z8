import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import {
	isSqlState,
	messageWithoutBoundValues,
	stackWithoutBoundValues,
} from "./query-error-privacy";
import { withSpanFields } from "./span-fields";

type SpanEvent = ReadableSpan["events"][number];

/**
 * The SQLSTATE an exception event names: as its type, which is the error's code when it has one,
 * or in the text that the pg instrumentation records instead of the error.
 */
function sqlStateOf({ attributes }: SpanEvent): string | undefined {
	const message = attributes?.["exception.message"];
	const named = typeof message === "string" ? /\(code: (\w+)\)$/.exec(message)?.[1] : undefined;
	return [attributes?.["exception.type"], named].find(isSqlState);
}

function eventWithoutBoundValues(event: SpanEvent): SpanEvent {
	const sqlState = sqlStateOf(event);
	const message = event.attributes?.["exception.message"];
	const attributes = Object.entries(event.attributes ?? {}).map(([name, value]) => {
		if (typeof value !== "string") return [name, value];
		if (name === "exception.stacktrace") {
			const repeated = typeof message === "string" ? message : "";
			return [name, stackWithoutBoundValues(value, repeated, sqlState)];
		}
		return [name, messageWithoutBoundValues(value, sqlState)];
	});
	return { ...event, attributes: Object.fromEntries(attributes) };
}

/**
 * Removes the values a failed query bound from exception events and status messages before an
 * exporter receives them (#2355). Spans hold only text, so they get the rule for text.
 */
export class QueryErrorPrivacySpanProcessor implements SpanProcessor {
	constructor(private readonly delegate: SpanProcessor) {}

	onStart(span: Parameters<SpanProcessor["onStart"]>[0], parentContext: Context): void {
		this.delegate.onStart(span, parentContext);
	}

	onEnd(span: ReadableSpan): void {
		const { status, events } = span;
		if (!status.message && events.length === 0) {
			this.delegate.onEnd(span);
			return;
		}
		const sqlState = events.map(sqlStateOf).find(isSqlState);
		this.delegate.onEnd(
			withSpanFields(span, {
				events: events.map(eventWithoutBoundValues),
				status: status.message
					? { ...status, message: messageWithoutBoundValues(status.message, sqlState) }
					: status,
			}),
		);
	}

	shutdown(): Promise<void> {
		return this.delegate.shutdown();
	}

	forceFlush(): Promise<void> {
		return this.delegate.forceFlush();
	}
}
