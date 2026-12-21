import { afterEach, describe, expect, it, vi } from "vitest";
import { type ReactScheduler, trackReactScheduler } from "./react-scheduler-tracking";

type Callback = Parameters<ReactScheduler["unstable_scheduleCallback"]>[1];

/** A stand-in for React's scheduler: runs each task in its own real macrotask. */
function fakeScheduler(): ReactScheduler {
	const realSetImmediate = globalThis.setImmediate;
	const cancelled = new Set<object>();
	return {
		unstable_scheduleCallback(_priority, callback) {
			const task = {};
			const run = (next: Callback) =>
				realSetImmediate(() => {
					if (cancelled.has(task)) return;
					const continuation = next(false);
					if (typeof continuation === "function") run(continuation);
				});
			run(callback);
			return task;
		},
		unstable_cancelCallback(task) {
			cancelled.add(task);
		},
	};
}

describe("trackReactScheduler", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("installs once per scheduler, however often a file's setup runs in the same worker", () => {
		const scheduler = fakeScheduler();
		const first = trackReactScheduler(scheduler);
		const wrapped = scheduler.unstable_scheduleCallback;

		const second = trackReactScheduler(scheduler);

		expect(second).toBe(first);
		expect(scheduler.unstable_scheduleCallback).toBe(wrapped);
	});

	it("waits for queued work and its continuations to finish", async () => {
		const scheduler = fakeScheduler();
		const tracking = trackReactScheduler(scheduler);
		const ran: string[] = [];
		scheduler.unstable_scheduleCallback(3, () => {
			ran.push("first slice");
			return () => {
				ran.push("continuation");
			};
		});
		const cancelledTask = scheduler.unstable_scheduleCallback(3, () => {
			ran.push("cancelled");
		});
		scheduler.unstable_cancelCallback(cancelledTask);

		expect(tracking.pending()).toBe(1);
		await tracking.drain();

		expect(ran).toEqual(["first slice", "continuation"]);
		expect(tracking.pending()).toBe(0);
	});

	it("drains on real timers when a test left fake timers on", async () => {
		const scheduler = fakeScheduler();
		const tracking = trackReactScheduler(scheduler);
		let finished = false;
		scheduler.unstable_scheduleCallback(3, () => {
			finished = true;
		});
		vi.useFakeTimers();

		await tracking.drain();

		expect(finished).toBe(true);
	});

	it("fails loudly, naming what is left, when work never runs dry", async () => {
		const scheduler = fakeScheduler();
		const tracking = trackReactScheduler(scheduler, { turns: 20 });
		const keepRendering: Callback = () => keepRendering;
		const task = scheduler.unstable_scheduleCallback(3, keepRendering);
		try {
			await expect(tracking.drain()).rejects.toThrow(
				/1 React scheduler task\(s\) still queued after 20 turns[\s\S]*priority 3: keepRendering/,
			);
		} finally {
			scheduler.unstable_cancelCallback(task);
		}
	});

	it("names where leftover work was scheduled when asked to capture stacks", async () => {
		const scheduler = fakeScheduler();
		const tracking = trackReactScheduler(scheduler, { turns: 5, captureStacks: true });
		const keepRendering: Callback = () => keepRendering;
		const scheduleFromTest = () => scheduler.unstable_scheduleCallback(3, keepRendering);
		const task = scheduleFromTest();
		try {
			await expect(tracking.drain()).rejects.toThrow(
				/scheduled at[\s\S]*react-scheduler-tracking\.test\.ts:\d+/,
			);
		} finally {
			scheduler.unstable_cancelCallback(task);
		}
	});
});
