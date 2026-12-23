import { type Context, SpanKind } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { withSpanAttributes } from "./span-attributes";

/**
 * Attributes that describe the client of a request, by their old and their stable HTTP semantic
 * convention names: its address, its user agent and the headers that hold either. Older
 * instrumentations write `_` for `-` in header names.
 */
const CLIENT_ATTRIBUTE =
	/^(?:client\.(?:address|port)|http\.client_ip|user_agent\..+|http\.user_agent|http\.request\.header\.(?:forwarded|x[-_]forwarded[-_]for|x[-_]real[-_]ip|x[-_]client[-_]ip|cf[-_]connecting[-_]ip|user[-_]agent))$/;

/** The other end of the connection: our client or proxy on a server span, else our own target. */
const PEER_ATTRIBUTE = /^(?:network\.peer|net\.peer|net\.sock\.peer)\..+$/;

/** Removes client addresses and user agents from spans before an exporter receives them (#2353). */
export class ClientPrivacySpanProcessor implements SpanProcessor {
	constructor(private readonly delegate: SpanProcessor) {}

	onStart(span: Parameters<SpanProcessor["onStart"]>[0], parentContext: Context): void {
		this.delegate.onStart(span, parentContext);
	}

	onEnd(span: ReadableSpan): void {
		const attributes = Object.entries(span.attributes);
		const kept = attributes.filter(
			([name]) =>
				!CLIENT_ATTRIBUTE.test(name) &&
				!(span.kind === SpanKind.SERVER && PEER_ATTRIBUTE.test(name)),
		);
		this.delegate.onEnd(
			kept.length === attributes.length ? span : withSpanAttributes(span, Object.fromEntries(kept)),
		);
	}

	shutdown(): Promise<void> {
		return this.delegate.shutdown();
	}

	forceFlush(): Promise<void> {
		return this.delegate.forceFlush();
	}
}
