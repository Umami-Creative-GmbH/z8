/** Where native-source-analysis registers its close when it loads (see that module). */
export const NATIVE_SOURCE_ANALYSIS_CLOSERS = Symbol.for("z8.nativeSourceAnalysis.closers");

/**
 * Closes the TypeScript client of every native-source-analysis instance this worker loaded.
 * Only files that used the analysis loaded it; this never imports it.
 */
export async function closeLoadedNativeSourceAnalysis(): Promise<void> {
	const closers = (globalThis as { [NATIVE_SOURCE_ANALYSIS_CLOSERS]?: Set<() => Promise<void>> })[
		NATIVE_SOURCE_ANALYSIS_CLOSERS
	];
	for (const close of closers ?? []) await close();
}
