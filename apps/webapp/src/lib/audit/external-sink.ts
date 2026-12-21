import { env } from "@/env";
import type { AuditLogEntry } from "@/lib/audit-logger";
import { createLogger } from "@/lib/logger";

const logger = createLogger("ExternalAuditSink");

/** The external audit service a committed entry is handed to. */
export interface ExternalAuditSink {
	send(entry: AuditLogEntry): Promise<void>;
}

export interface ExternalAuditConfig {
	service: "datadog" | "splunk" | "webhook" | "none";
	endpoint?: string;
	apiKey?: string;
}

function configFromEnvironment(): ExternalAuditConfig {
	return {
		service: (env.AUDIT_SERVICE as ExternalAuditConfig["service"]) || "none",
		endpoint: env.AUDIT_ENDPOINT,
		apiKey: env.AUDIT_API_KEY,
	};
}

/**
 * Posts each entry to Datadog, Splunk or a webhook. A response other than 2xx is a failure. A
 * failure is logged with its status and the action only: an error or a response body may repeat
 * the entry.
 */
export function httpAuditSink(
	config: () => ExternalAuditConfig = configFromEnvironment,
	// Looked up per request, so instrumentation that replaces the global applies.
	request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (input, init) =>
		fetch(input, init),
): ExternalAuditSink {
	return {
		async send(entry) {
			const { service, endpoint, apiKey } = config();
			if (service === "none" || !endpoint) return;
			let status: number | null = null;
			try {
				const headers: Record<string, string> = { "Content-Type": "application/json" };
				if (service === "datadog" && apiKey) headers["DD-API-KEY"] = apiKey;
				if (service === "splunk" && apiKey) headers.Authorization = `Splunk ${apiKey}`;
				const response = await request(endpoint, {
					method: "POST",
					headers,
					body: JSON.stringify({
						timestamp: entry.timestamp.toISOString(),
						action: entry.action,
						actor: { userId: entry.actorId, email: entry.actorEmail },
						target: { type: entry.targetType, id: entry.targetId },
						organizationId: entry.organizationId,
						metadata: entry.metadata,
						changes: entry.changes,
						context: { ipAddress: entry.ipAddress, userAgent: entry.userAgent },
					}),
				});
				if (response.ok) return;
				status = response.status;
			} catch {
				// Logged below, without the error.
			}
			logger.error(
				{ action: entry.action, status },
				"Failed to send audit log to external service",
			);
		},
	};
}

/** Keeps what it is sent, for tests. */
export function recordingAuditSink(): ExternalAuditSink & { readonly entries: AuditLogEntry[] } {
	const entries: AuditLogEntry[] = [];
	return {
		entries,
		async send(entry) {
			entries.push(entry);
		},
	};
}

let currentSink = httpAuditSink();

/** Replaces the sink, for tests; returns how to put the previous one back. */
export function setExternalAuditSink(sink: ExternalAuditSink): () => void {
	const previous = currentSink;
	currentSink = sink;
	return () => {
		currentSink = previous;
	};
}

/** Hands an entry to the sink without waiting for it. Never throws. */
export function sendToExternalAuditSink(entry: AuditLogEntry): void {
	const failed = () =>
		logger.error({ action: entry.action }, "Failed to send audit log to external service");
	try {
		currentSink.send(entry).catch(failed);
	} catch {
		failed();
	}
}
