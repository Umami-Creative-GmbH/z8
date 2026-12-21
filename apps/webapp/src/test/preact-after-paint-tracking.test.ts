// @vitest-environment jsdom
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PreactOptions, trackPreactAfterPaint } from "./preact-after-paint-tracking";

function scheduleXPreact() {
	const calendar = createRequire(import.meta.url).resolve("@schedule-x/calendar/package.json");
	const preact = createRequire(calendar)("preact") as {
		options: PreactOptions;
		h(type: unknown): unknown;
		render(vnode: unknown, parent: Element): void;
	};
	const hooks = createRequire(calendar)("preact/hooks") as {
		useEffect(effect: () => void, dependencies: unknown[]): void;
		useState<T>(initial: T): [T, (next: T) => void];
	};
	return { h: preact.h, hooks, preact };
}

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

	it("cancels each wait with the clearTimeout that matches the setTimeout that scheduled it", async () => {
		const options: PreactOptions = {};
		const tracking = trackPreactAfterPaint(options);
		const setTimeoutAtSchedule = vi.spyOn(globalThis, "setTimeout");
		const clearTimeoutAtSchedule = vi.spyOn(globalThis, "clearTimeout");
		try {
			options.requestAnimationFrame?.(() => undefined);
			const handle = setTimeoutAtSchedule.mock.results[0]?.value;
			// A clearTimeout installed later knows nothing of that handle.
			const laterClearTimeout = globalThis.clearTimeout;
			globalThis.clearTimeout = (() => undefined) as typeof clearTimeout;
			try {
				await tracking.drain();
			} finally {
				globalThis.clearTimeout = laterClearTimeout;
			}

			expect(clearTimeoutAtSchedule.mock.calls.map(([timer]) => timer)).toContain(handle);
		} finally {
			setTimeoutAtSchedule.mockRestore();
			clearTimeoutAtSchedule.mockRestore();
		}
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

	it("also runs the effects of renders that earlier effects' state updates caused", async () => {
		const { h, hooks, preact } = scheduleXPreact();
		const tracking = trackPreactAfterPaint(preact.options);
		const seen: number[] = [];
		function Counter() {
			const [count, setCount] = hooks.useState(0);
			hooks.useEffect(() => {
				seen.push(count);
				if (count < 3) setCount(count + 1);
			}, [count]);
			return null;
		}
		preact.render(h(Counter), document.createElement("div"));

		await tracking.drain();

		expect(seen).toEqual([0, 1, 2, 3]);
		expect(tracking.pending()).toBe(0);
	});

	it("gives up on effects that never stop updating, without leaving their flushes queued", async () => {
		const { h, hooks, preact } = scheduleXPreact();
		const tracking = trackPreactAfterPaint(preact.options);
		const container = document.createElement("div");
		function Forever() {
			const [count, setCount] = hooks.useState(0);
			hooks.useEffect(() => setCount(count + 1), [count]);
			return null;
		}
		preact.render(h(Forever), container);

		await expect(tracking.drain()).rejects.toThrow(/still queued after 100 rounds/);
		expect(tracking.pending()).toBe(0);
		preact.render(null, container);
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
