import { onTestFinished, vi } from "vitest";

/**
 * Formats native dates without an explicit zone as a browser in `timeZone` would, for the current test.
 * Setting `process.env.TZ` in a test has no effect in Bun's worker threads, and `setTimeZone` of
 * `bun:jsc` would change the zone of the tests running beside it.
 */
export function setRuntimeTimeZone(timeZone: string): void {
	const methods = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const;
	const spies = methods.map((method) => {
		const original = Date.prototype[method];
		return vi.spyOn(Date.prototype, method).mockImplementation(function (
			this: Date,
			locales?: Intl.LocalesArgument,
			options?: Intl.DateTimeFormatOptions,
		) {
			return original.call(this, locales, { timeZone, ...options });
		});
	});
	onTestFinished(() => {
		for (const spy of spies) spy.mockRestore();
	});
}
