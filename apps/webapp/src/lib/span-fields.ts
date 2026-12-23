import type { ReadableSpan } from "@opentelemetry/sdk-trace";

/** An ended span as an exporter should read it: with other fields, without mutating the span. */
export function withSpanFields(
	span: ReadableSpan,
	fields: Partial<Pick<ReadableSpan, "attributes" | "events" | "status">>,
): ReadableSpan {
	return new Proxy(span, {
		get(target, property) {
			if (Object.hasOwn(fields, property)) return fields[property as keyof typeof fields];
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
