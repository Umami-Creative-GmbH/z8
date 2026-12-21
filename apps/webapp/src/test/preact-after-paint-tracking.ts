/** The documented Preact option its hooks defer effects through ("after the next paint"). */
export interface PreactOptions {
	requestAnimationFrame?: (flush: () => void) => void;
}

export interface PreactAfterPaintTracking {
	/** Deferred effect flushes that have not run yet. */
	pending(): number;
	/** Runs every deferred flush now (as Preact's own `act` does); rejects if they never stop. */
	drain(): Promise<void>;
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
	const installed = (options as PreactOptions & { [TRACKING]?: PreactAfterPaintTracking })[TRACKING];
	if (installed) return installed;

	const pending = new Set<() => void>();
	options.requestAnimationFrame = (flush) => {
		const entry = () => flush();
		pending.add(entry);
		const run = () => {
			if (pending.delete(entry)) entry();
		};
		const requestFrame = globalThis.requestAnimationFrame;
		const cancelFrame = globalThis.cancelAnimationFrame;
		let frame: number | undefined;
		const done = () => {
			if (!pending.has(entry)) return;
			clearTimeout(timeout);
			if (frame !== undefined) cancelFrame?.(frame);
			setTimeout(run);
		};
		const timeout = setTimeout(done, RAF_TIMEOUT_MS);
		if (typeof requestFrame === "function") frame = requestFrame(done);
	};

	const tracking: PreactAfterPaintTracking = {
		pending: () => pending.size,
		async drain() {
			for (let round = 0; round < MAX_DRAIN_ROUNDS && pending.size > 0; round++) {
				// Snapshot: running a flush can defer the next one.
				for (const entry of Array.from(pending)) {
					if (pending.delete(entry)) entry();
				}
			}
			if (pending.size > 0) {
				throw new Error(
					`${pending.size} Preact after-paint flush(es) still queued after ${MAX_DRAIN_ROUNDS} rounds: ` +
						"an effect keeps scheduling another render. Stop it before the file ends.",
				);
			}
		},
	};
	Object.defineProperty(options, TRACKING, { value: tracking });
	return tracking;
}
