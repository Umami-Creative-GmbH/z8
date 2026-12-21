// @vitest-environment jsdom
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PreactOptions, trackPreactAfterPaint } from "./preact-after-paint-tracking";

describe("trackPreactAfterPaint", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("installs once per Preact instance, however often a file's setup runs in the same worker", () => {
		const options: PreactOptions = {};
		const first = trackPreactAfterPaint(options);
		const installed = options.requestAnimationFrame;

		expect(trackPreactAfterPaint(options)).toBe(first);
		expect(options.requestAnimationFrame).toBe(installed);
	});

	it("waits until the effects Preact deferred to after the next frame have run", async () => {
		const options: PreactOptions = {};
		const tracking = trackPreactAfterPaint(options);
		let flushed = false;
		options.requestAnimationFrame?.(() => {
			flushed = true;
		});

		expect(tracking.pending()).toBe(1);
		await tracking.drain();

		expect(flushed).toBe(true);
		expect(tracking.pending()).toBe(0);
	});

	it("drains on real timers when a test left fake timers on", async () => {
		const options: PreactOptions = {};
		const tracking = trackPreactAfterPaint(options);
		let flushed = false;
		options.requestAnimationFrame?.(() => {
			flushed = true;
		});
		vi.useFakeTimers();

		await tracking.drain();

		expect(flushed).toBe(true);
	});

	it("tracks the Preact that Schedule-X renders with", async () => {
		const calendar = createRequire(import.meta.url).resolve("@schedule-x/calendar/package.json");
		const preact = createRequire(calendar)("preact") as { options: PreactOptions };
		const hooks = createRequire(calendar)("preact/hooks") as {
			useEffect(effect: () => void, dependencies: unknown[]): void;
		};
		const tracking = trackPreactAfterPaint(preact.options);
		let effectRan = false;
		function Probe() {
			hooks.useEffect(() => {
				effectRan = true;
			}, []);
			return null;
		}
		const container = document.createElement("div");
		(preact as unknown as { render(vnode: unknown, parent: Element): void; h(type: unknown): unknown }).render(
			(preact as unknown as { h(type: unknown): unknown }).h(Probe),
			container,
		);

		expect(tracking.pending()).toBe(1);
		await tracking.drain();

		expect(effectRan).toBe(true);
	});
});
