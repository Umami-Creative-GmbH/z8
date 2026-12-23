/** The start of a child process of `instrumented-child.ts`: the real server telemetry only. */
export async function registerTelemetry(): Promise<void> {
	// The build phase starts telemetry but skips storage, health checks and setup.
	process.env.NEXT_PHASE = "phase-production-build";
	// Named in full because tsx reads "instrumentation.node" as a native addon.
	const { registerNodeRuntime } = (await import(
		new URL("../instrumentation.node.ts", import.meta.url).href
	)) as typeof import("@/instrumentation.node");
	await registerNodeRuntime();
	delete process.env.NEXT_PHASE;
}
