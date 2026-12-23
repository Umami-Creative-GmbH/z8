import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import {
	isSqlState,
	messageWithoutBoundValues,
	stackWithoutBoundValues,
} from "./query-error-privacy";
import { withSpanFields } from "./span-fields";

type SpanEvent = ReadableSpan["events"][number];

/** The SQLSTATE of a span's failure: an exception's type is its code when it has one. */
function sqlStateOf(span: ReadableSpan): unknown {
	return [
		span.attributes["error.type"],
		...span.events.map(({ attributes }) => attributes?.["exception.type"]),
	].find(isSqlState);
}

function eventWithoutBoundValues(event: SpanEvent, sqlState: unknown): SpanEvent {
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
		const sqlState = sqlStateOf(span);
		this.delegate.onEnd(
			withSpanFields(span, {
				events: events.map((event) => eventWithoutBoundValues(event, sqlState)),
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
