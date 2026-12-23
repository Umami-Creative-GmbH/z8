import type { ReadableSpan } from "@opentelemetry/sdk-trace";

/** An ended span as an exporter should read it: with other attributes, without mutating the span. */
export function withSpanAttributes(
	span: ReadableSpan,
	attributes: ReadableSpan["attributes"],
): ReadableSpan {
	return new Proxy(span, {
		get(target, property) {
			if (property === "attributes") return attributes;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
