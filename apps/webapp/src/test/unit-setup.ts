import { createRequire } from "node:module";
import { afterAll, afterEach, vi } from "vitest";
import { assertNoUnitProjectDatabaseRefusals } from "@/db/unit-project-guard";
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

// React keeps work it scheduled outside act() running in setImmediate slices. If a file
// ends with such work queued, Vitest tears jsdom down first and the next slice throws
// "window is not defined" as an unhandled error (seen on Bun, whose slices land later;
// reproducible on Node too). The scheduler react-dom loads has no public "is anything
// queued" query, so this setup, which runs before any test imports react-dom, counts
// the tasks it is handed and lets them run dry before teardown.
type SchedulerCallback = (didTimeout: boolean) => SchedulerCallback | null | undefined | void;
const scheduler = createRequire(
	createRequire(import.meta.url).resolve("react-dom/package.json"),
)("scheduler") as {
	unstable_scheduleCallback(priority: number, callback: SchedulerCallback, options?: unknown): object;
	unstable_cancelCallback(task: object): void;
};
const queuedReactTasks = new Set<object>();
const scheduleCallback = scheduler.unstable_scheduleCallback;
const cancelCallback = scheduler.unstable_cancelCallback;
scheduler.unstable_scheduleCallback = (priority, callback, options) => {
	const track = (run: SchedulerCallback): SchedulerCallback => (didTimeout) => {
		let continuation: ReturnType<SchedulerCallback>;
		try {
			continuation = run(didTimeout);
		} catch (error) {
			queuedReactTasks.delete(task);
			throw error;
		}
		if (typeof continuation === "function") return track(continuation);
		queuedReactTasks.delete(task);
		return continuation;
	};
	const task = scheduleCallback(priority, track(callback), options);
	queuedReactTasks.add(task);
	return task;
};
scheduler.unstable_cancelCallback = (task) => {
	queuedReactTasks.delete(task);
	cancelCallback(task);
};
afterAll(async () => {
	for (let turn = 0; turn < 500 && queuedReactTasks.size > 0; turn++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
});

// The unit project's setupFiles. A refused PostgreSQL connection fails the test
// that caused it, even when the code under test caught and swallowed the error.
afterEach(assertNoUnitProjectDatabaseRefusals);
afterAll(assertNoUnitProjectDatabaseRefusals);
