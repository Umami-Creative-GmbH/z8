type SchedulerCallback = (didTimeout: boolean) => SchedulerCallback | null | undefined | void;

/** The part of React's `scheduler` package react-dom schedules its work through. */
export interface ReactScheduler {
	unstable_scheduleCallback(priority: number, callback: SchedulerCallback, options?: unknown): object;
	unstable_cancelCallback(task: object): void;
}

export interface ReactSchedulerTracking {
	/** Tasks handed to the scheduler that have neither finished nor been cancelled. */
	pending(): number;
	/** Lets queued work run dry on real timers; rejects, naming what is left, if it never does. */
	drain(): Promise<void>;
}

const TRACKING = Symbol.for("z8.reactSchedulerTracking");
const DEFAULT_TURNS = 1_000;

/**
 * Counts the tasks react-dom hands React's scheduler, so a test file can let them finish
 * before its environment is torn down. The scheduler is a CommonJS singleton that outlives
 * a file's setup when a worker runs several files, so tracking is installed once per
 * scheduler and every later call returns that same tracking instead of wrapping again.
 */
export function trackReactScheduler(
	scheduler: ReactScheduler,
	{ turns = DEFAULT_TURNS }: { turns?: number } = {},
): ReactSchedulerTracking {
	const installed = (scheduler as ReactScheduler & { [TRACKING]?: ReactSchedulerTracking })[TRACKING];
	if (installed) return installed;

	// Captured now, while timers are real: a file may end with fake timers still on.
	const realSetTimeout = globalThis.setTimeout;
	const queued = new Set<object>();
	const scheduleCallback = scheduler.unstable_scheduleCallback.bind(scheduler);
	const cancelCallback = scheduler.unstable_cancelCallback.bind(scheduler);

	scheduler.unstable_scheduleCallback = (priority, callback, options) => {
		const track =
			(run: SchedulerCallback): SchedulerCallback =>
			(didTimeout) => {
				let continuation: ReturnType<SchedulerCallback>;
				try {
					continuation = run(didTimeout);
				} catch (error) {
					queued.delete(task);
					throw error;
				}
				if (typeof continuation === "function") return track(continuation);
				queued.delete(task);
				return continuation;
			};
		const task = scheduleCallback(priority, track(callback), options);
		queued.add(task);
		return task;
	};
	scheduler.unstable_cancelCallback = (task) => {
		queued.delete(task);
		cancelCallback(task);
	};

	const tracking: ReactSchedulerTracking = {
		pending: () => queued.size,
		async drain() {
			for (let turn = 0; turn < turns && queued.size > 0; turn++) {
				await new Promise((resolve) => realSetTimeout(resolve, 0));
			}
			if (queued.size > 0) {
				throw new Error(
					`${queued.size} React scheduler task(s) still queued after ${turns} turns: a component ` +
						"keeps scheduling work after its test ended (an endless update loop, or a timer or " +
						"subscription left running). Unmount it or stop that source before the file ends.",
				);
			}
		},
	};
	Object.defineProperty(scheduler, TRACKING, { value: tracking });
	return tracking;
}
