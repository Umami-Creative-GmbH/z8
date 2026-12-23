import { type Context, SpanKind } from "@opentelemetry/api";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { withSpanFields } from "./span-fields";

/** The client's address by its old and its stable HTTP semantic convention names. */
const CLIENT_ADDRESS_ATTRIBUTES = new Set(["client.address", "client.port", "http.client_ip"]);

/** Request headers that name the client, including those `audit-context.ts` reads its address from. */
const CLIENT_HEADERS = new Set([
	"forwarded",
	"x-forwarded-for",
	"x-real-ip",
	"x-client-ip",
	"cf-connecting-ip",
	"user-agent",
]);
const HEADER_PREFIX = "http.request.header.";

function describesClient(name: string): boolean {
	if (name.startsWith(HEADER_PREFIX)) {
		// Older instrumentations write `_` for `-` in header names.
		return CLIENT_HEADERS.has(name.slice(HEADER_PREFIX.length).replaceAll("_", "-"));
	}
	return (
		CLIENT_ADDRESS_ATTRIBUTES.has(name) ||
		name === "http.user_agent" ||
		name.startsWith("user_agent.")
	);
}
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
				!describesClient(name) && !(span.kind === SpanKind.SERVER && PEER_ATTRIBUTE.test(name)),
		);
		this.delegate.onEnd(
			kept.length === attributes.length
				? span
				: withSpanFields(span, { attributes: Object.fromEntries(kept) }),
		);
	}

	shutdown(): Promise<void> {
		return this.delegate.shutdown();
	}

	forceFlush(): Promise<void> {
		return this.delegate.forceFlush();
	}
}
