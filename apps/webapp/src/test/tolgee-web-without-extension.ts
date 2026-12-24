type TolgeeWeb = typeof import("@tolgee/web");

/**
 * Mock factory for "@tolgee/web" in jsdom tests that mount the real provider. The web `Tolgee`
 * factory adds a browser-extension handshake whose retry timers `stop()` does not cancel; one
 * that fires after jsdom is gone fails the whole run with "window is not defined" (#2430).
 * The core factory is the same SDK without that plugin.
 */
export async function tolgeeWebWithoutExtension(
	importOriginal: <T>() => Promise<T>,
): Promise<TolgeeWeb> {
	const actual = await importOriginal<TolgeeWeb>();
	return { ...actual, Tolgee: actual.TolgeeCore };
}
