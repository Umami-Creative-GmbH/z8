/** Where native-source-analysis and the audit write scan register their abandon when they load. */
export const NATIVE_SOURCE_ANALYSIS_ABANDONERS = Symbol.for("z8.nativeSourceAnalysis.abandoners");

/**
 * Abandons every TypeScript client this worker's native-source-analysis users opened: pending
 * work rejects at once and each tsgo process is ended, without waiting on TypeScript. Only files
 * that used the analysis loaded it; this never imports it.
 */
export function abandonLoadedNativeSourceAnalysis(): void {
	const abandoners = (globalThis as { [NATIVE_SOURCE_ANALYSIS_ABANDONERS]?: Set<() => void> })[
		NATIVE_SOURCE_ANALYSIS_ABANDONERS
	];
	for (const abandon of abandoners ?? []) abandon();
}
