import { createRequire } from "node:module";
import { afterAll, afterEach, vi } from "vitest";
import { assertNoUnitProjectDatabaseRefusals } from "@/db/unit-project-guard";
import { abandonLoadedNativeSourceAnalysis } from "./native-source-analysis-teardown";
import { type PreactOptions, trackPreactAfterPaint } from "./preact-after-paint-tracking";
import { type ReactScheduler, trackReactScheduler } from "./react-scheduler-tracking";
import { createTestTemporalNow } from "./temporal-test-clock";

const realDate = vi.hoisted(() => Date);

vi.mock("temporal-polyfill", async (importOriginal) => {
	const actual = await importOriginal<typeof import("temporal-polyfill")>();
	const temporal = Object.create(Object.getPrototypeOf(actual.Temporal), {
		...Object.getOwnPropertyDescriptors(actual.Temporal),
		Now: {
			...Object.getOwnPropertyDescriptor(actual.Temporal, "Now"),
			value: createTestTemporalNow(
				actual.Temporal,
				() => vi.isFakeTimers() || Date !== realDate,
			),
		},
	});
	return Object.create(Object.getPrototypeOf(actual), {
		...Object.getOwnPropertyDescriptors(actual),
		Temporal: {
			...Object.getOwnPropertyDescriptor(actual, "Temporal"),
			value: temporal,
		},
	});
});

// Resolve the original before a test's hoisted fake clock can replace global
// Temporal. Only the imported Now view is replaced; constructors stay shared.
await import("temporal-polyfill");

// Bun declares Crypto.prototype methods non-configurable (WebIDL says configurable),
// so vi.spyOn(crypto, "randomUUID") would copy that onto the instance and no restore
// could ever remove it. Own configurable copies make crypto spies restorable on both
// runtimes; on Node the prototype is already configurable and nothing changes.
const cryptoPrototype = Object.getPrototypeOf(globalThis.crypto) as object;
for (const name of Object.getOwnPropertyNames(cryptoPrototype)) {
	const descriptor = Object.getOwnPropertyDescriptor(cryptoPrototype, name);
	if (
		name !== "constructor" &&
		descriptor?.configurable === false &&
		typeof descriptor.value === "function" &&
		!Object.hasOwn(globalThis.crypto, name)
	) {
		Object.defineProperty(globalThis.crypto, name, { ...descriptor, configurable: true });
	}
}

// React keeps work it scheduled outside act() running in setImmediate slices. If a jsdom
// file ends with such work queued, Vitest tears jsdom down first and the next slice throws
// "window is not defined" as an unhandled error (seen on Bun, whose slices land later;
// reproducible on Node too). This setup runs before any test imports react-dom, so it can
// track the tasks react-dom hands its scheduler and let them run dry before teardown.
const reactSchedulerTracking = trackReactScheduler(
	createRequire(createRequire(import.meta.url).resolve("react-dom/package.json"))(
		"scheduler",
	) as ReactScheduler,
);
// Schedule-X renders with Preact, whose hooks defer effects to after the next frame in the
// same way; track that Preact too, before any test renders a calendar.
const appRequire = createRequire(import.meta.url);
const preactAfterPaintTracking = trackPreactAfterPaint(
	(
		createRequire(appRequire.resolve("@schedule-x/calendar/package.json"))("preact") as {
			options: PreactOptions;
		}
	).options,
);
afterAll(async () => {
	if (typeof window === "undefined") return;
	await preactAfterPaintTracking.drain();
	await reactSchedulerTracking.drain();
});

// A file that used native source analysis ends its TypeScript client's tsgo here: a tsgo child
// outlives its worker thread, so left alone it would run until the whole test run exits. This
// abandons rather than closes, so a call a timed-out test left stalled cannot hold teardown.
// Files that never loaded it pay nothing.
afterAll(abandonLoadedNativeSourceAnalysis);

// The unit project's setupFiles. A refused PostgreSQL connection fails the test
// that caused it, even when the code under test caught and swallowed the error.
afterEach(assertNoUnitProjectDatabaseRefusals);
afterAll(assertNoUnitProjectDatabaseRefusals);
