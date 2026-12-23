import { SpanStatusCode, trace } from "@opentelemetry/api";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import {
	BatchSpanProcessor,
	ConsoleSpanExporter,
} from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { ClientPrivacySpanProcessor } from "@/lib/client-privacy-telemetry";
import { installConsoleQueryPrivacy } from "@/lib/console-query-privacy";
import { isolateFixtureExporter } from "@/lib/performance-fixture-export-scope";
import {
	FixtureNativeCoverage,
	installFixtureDriverCounter,
	startFixtureNativeControl,
} from "@/lib/performance-fixture-native-coverage";
import {
	eventLoopProbeIntervalMs,
	FixturePerformanceSpanProcessor,
	fixtureObserverVersion,
	observeFixturePgResponse,
} from "@/lib/performance-fixture-observer";
import { QueryErrorPrivacySpanProcessor } from "@/lib/query-error-telemetry";
import { SetupPrivacySpanProcessor } from "@/lib/setup/telemetry";

// Node.js-only startup. `instrumentation.ts` imports this module only when
// NEXT_RUNTIME is "nodejs", so the Edge instrumentation bundle never traces the
// OpenTelemetry Node SDK or its auto-instrumentations (e.g. the nestjs one,
// whose dynamic `@nestjs/core` requires cannot be resolved there).

// Custom span processor that only logs exception spans to console
class ExceptionOnlySpanProcessor implements SpanProcessor {
	private exporter: ConsoleSpanExporter;

	constructor() {
		this.exporter = new ConsoleSpanExporter();
	}

	onStart(): void {
		// No-op
	}

	onEnd(span: ReadableSpan): void {
		// Only export spans with errors or exception events
		const hasError = span.status.code === SpanStatusCode.ERROR;
		const hasExceptionEvent = span.events.some(
			(event) => event.name === "exception",
		);

		if (hasError || hasExceptionEvent) {
			this.exporter.export([span], () => {});
		}
	}

	shutdown(): Promise<void> {
		return this.exporter.shutdown();
	}

	forceFlush(): Promise<void> {
		return this.exporter.forceFlush();
	}
}

export async function registerNodeRuntime() {
	// Standalone deployments do not execute next.config.ts at runtime.
	process.env.TZ ||= "UTC";
	installConsoleQueryPrivacy();

	const isBuildTime =
		process.env.NEXT_PHASE === "phase-production-build" ||
		process.env.npm_lifecycle_event === "build";
	const isDev = process.env.NODE_ENV === "development";
	const hasRemoteOtel = !!process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	let localCollector = false;
	try {
		const endpoint = new URL(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "");
		localCollector =
			endpoint.protocol === "http:" &&
			["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
	} catch {
		/* no fixture collector */
	}
	const fixtureObserver =
		process.env.Z8_PERFORMANCE_OBSERVER === "1" &&
		localCollector &&
		!isBuildTime;

	const resource = resourceFromAttributes({
		[ATTR_SERVICE_NAME]: "z8-webapp",
		environment: process.env.NODE_ENV || "development",
		...(fixtureObserver
			? {
					"z8.perf.observer.version": fixtureObserverVersion,
					"z8.perf.event_loop.interval_ms": eventLoopProbeIntervalMs,
				}
			: {}),
	});
	const nativeCoverage =
		fixtureObserver && process.env.Z8_PERFORMANCE_OBSERVER_CONTROL_FILE
			? new FixtureNativeCoverage()
			: undefined;
	const fixtureProcessors: FixturePerformanceSpanProcessor[] = [];

	// Determine span processors based on environment and configuration
	const spanProcessors =
		isDev || !hasRemoteOtel
			? [new ExceptionOnlySpanProcessor()]
			: [
					new BatchSpanProcessor({
						exporter: fixtureObserver
							? isolateFixtureExporter(
									new OTLPTraceExporter({
										url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
									}),
								)
							: new OTLPTraceExporter({
									url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
								}),
						...(fixtureObserver
							? {
									maxQueueSize: 20000,
									maxExportBatchSize: 128,
									scheduledDelayMillis: 500,
									exportTimeoutMillis: 10000,
								}
							: {}),
					}),
				];

	const sdk = new NodeSDK({
		resource,
		spanProcessors: spanProcessors
			.map((processor) => new ClientPrivacySpanProcessor(processor))
			.map((processor) => new QueryErrorPrivacySpanProcessor(processor))
			.map((processor) => new SetupPrivacySpanProcessor(processor))
			.map((processor) =>
				fixtureObserver
					? (() => {
							const observed = new FixturePerformanceSpanProcessor(
								processor,
								nativeCoverage,
							);
							fixtureProcessors.push(observed);
							return observed;
						})()
					: processor,
			),
		instrumentations: [
			getNodeAutoInstrumentations({
				"@opentelemetry/instrumentation-fs": { enabled: false },
				// Redis keys and arguments hold client IPs, identifiers and credentials (#2347).
				"@opentelemetry/instrumentation-ioredis": {
					dbStatementSerializer: (commandName) => commandName,
				},
				...(fixtureObserver
					? {
							...(nativeCoverage
								? {
										"@opentelemetry/instrumentation-http": {
											requestHook: (span, request) =>
												nativeCoverage.observeIncoming(span, request),
										},
									}
								: {}),
							"@opentelemetry/instrumentation-pg": {
								enhancedDatabaseReporting: false,
								ignoreConnectSpans: false,
								responseHook: observeFixturePgResponse,
							},
						}
					: {}),
			}),
		],
	});

	sdk.start();
	if (nativeCoverage && process.env.Z8_PERFORMANCE_OBSERVER_CONTROL_FILE) {
		const pg = await import("pg");
		const connection =
			Reflect.get(pg, "Connection") ?? Reflect.get(pg, "default")?.Connection;
		if (typeof connection !== "function")
			throw new Error("Native wire counter unavailable");
		installFixtureDriverCounter(
			connection,
			nativeCoverage,
			() => trace.getActiveSpan()?.spanContext().traceId,
		);
		await startFixtureNativeControl(
			nativeCoverage,
			() =>
				Promise.all(
					fixtureProcessors.map((processor) => processor.forceFlush()),
				).then(() => {}),
			process.env.Z8_PERFORMANCE_OBSERVER_CONTROL_FILE,
		);
	}

	if (!isBuildTime) {
		// Initialize S3 storage only for a running server, never while compiling the app.
		const { initializeStorage } = await import("@/lib/storage/storage-init");
		const storageResult = await initializeStorage();

		if (!storageResult.success) {
			console.error(
				"[FATAL] S3 storage initialization failed:",
				storageResult.error?.message,
			);
			if (storageResult.error?.remedy) {
				console.error("[HINT]", storageResult.error.remedy);
			}
			if (process.env.NODE_ENV === "production") {
				process.exit(1);
			}
		}

		// Run startup health checks after OpenTelemetry and storage are initialized
		const { runStartupChecks } = await import("@/lib/health");
		const healthy = await runStartupChecks();

		if (!healthy) {
			console.error(
				"[FATAL] Critical startup checks failed - database or storage unavailable",
			);
			if (process.env.NODE_ENV === "production") {
				process.exit(1);
			}
		}

		// Bootstrap credentials are generated only by real server startup, never a request/build.
		const { initializeSetupOnStartup } = await import("@/lib/setup/startup");
		try {
			await initializeSetupOnStartup();
		} catch {
			console.error(
				"[Setup] Startup authorization unavailable. Check database/Redis connectivity and restart the server.",
			);
		}
	}

	process.on("SIGTERM", () => {
		sdk.shutdown().finally(() => process.exit(0));
	});
}
