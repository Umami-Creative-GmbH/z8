/** The documented Preact option its hooks defer effects through ("after the next paint"). */
export interface PreactOptions {
	requestAnimationFrame?: (flush: () => void) => void;
}

export interface PreactAfterPaintTracking {
	/** Deferred effect flushes that have not run yet. */
	pending(): number;
	/**
	 * Runs every deferred flush now (as Preact's own `act` does), including those of renders
	 * the flushed effects' state updates cause; rejects, cancelling what is left, if they never stop.
	 */
	drain(): Promise<void>;
}

interface DeferredFlush {
	flush(): void;
	cancel(): void;
}

const TRACKING = Symbol.for("z8.preactAfterPaintTracking");
// Preact pairs requestAnimationFrame with this timeout in case no frame comes (hooks/src/index.js).
const RAF_TIMEOUT_MS = 35;
const MAX_DRAIN_ROUNDS = 100;

/**
 * Tracks the effects Preact's hooks defer until after the next frame, so a jsdom test file
 * can run them before its environment is torn down; otherwise one that fires afterwards
 * throws "window is not defined" (seen through Schedule-X's calendar). Scheduling keeps
 * Preact's own timing, the next animation frame raced against a 35 ms timeout. Installed
 * once per Preact instance; later calls return the same tracking.
 */
export function trackPreactAfterPaint(options: PreactOptions): PreactAfterPaintTracking {
	const installed = (options as PreactOptions & { [TRACKING]?: PreactAfterPaintTracking })[
		TRACKING
	];
	if (installed) return installed;

	// Captured now, while timers are real: a file may end with fake timers still on.
	const realSetTimeout = globalThis.setTimeout;
	const pending = new Set<DeferredFlush>();
	// Each install is a new function: Preact asks for a frame again when it sees a new one.
	const install = () => {
		options.requestAnimationFrame = (flush) => {
			// Preact's own timing uses the timers current when it schedules; cancel with their pair.
			const requestFrame = globalThis.requestAnimationFrame;
			const cancelFrame = globalThis.cancelAnimationFrame;
			const schedule = globalThis.setTimeout;
			const unschedule = globalThis.clearTimeout;
			let frame: number | undefined;
			let settle: ReturnType<typeof setTimeout> | undefined;
			const stopWaiting = () => {
				unschedule(timeout);
				if (settle !== undefined) unschedule(settle);
				if (frame !== undefined) cancelFrame?.(frame);
			};
			const deferred: DeferredFlush = {
				flush: () => {
					if (!pending.delete(deferred)) return;
					stopWaiting();
					flush();
				},
				cancel: () => {
					pending.delete(deferred);
					stopWaiting();
				},
			};
			pending.add(deferred);
			const done = () => {
				if (!pending.has(deferred)) return;
				unschedule(timeout);
				if (frame !== undefined) cancelFrame?.(frame);
				settle = schedule(deferred.flush);
			};
			const timeout = schedule(done, RAF_TIMEOUT_MS);
			if (typeof requestFrame === "function") frame = requestFrame(done);
		};
	};
	install();

	const tracking: PreactAfterPaintTracking = {
		pending: () => pending.size,
		async drain() {
			// Flushed effects can set state; Preact renders that in a microtask and only then
			// defers the new effects, so yield a real macrotask before looking again.
			for (let round = 0; round < MAX_DRAIN_ROUNDS; round++) {
				// Snapshot: running a flush can defer the next one.
				for (const deferred of Array.from(pending)) deferred.flush();
				await new Promise((resolve) => realSetTimeout(resolve, 0));
				if (pending.size === 0) return;
			}
			const left = pending.size;
			for (const deferred of Array.from(pending)) deferred.cancel();
			// Preact still holds the cancelled effects and only asks for another frame when its
			// queue was empty or the frame function changed; a new one keeps it scheduling.
			install();
			throw new Error(
				`${left} Preact after-paint flush(es) still queued after ${MAX_DRAIN_ROUNDS} rounds: ` +
					"an effect keeps scheduling another render. Stop it before the file ends.",
			);
		},
	};
	Object.defineProperty(options, TRACKING, { value: tracking });
	return tracking;
}
