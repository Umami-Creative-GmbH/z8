/**
 * Redis contract for keeping a cron run that came due while no worker was running (#2410). Opt-in,
 * like `superseded-schedulers.redis.test.ts`: point LEGACY_ESCALATION_REDIS_TEST_URL at a disposable
 * loopback Redis/Valkey, e.g.
 *
 *   docker run -d --rm --name z8-cron-valkey -p 127.0.0.1:6399:6379 valkey/valkey:8
 *   LEGACY_ESCALATION_REDIS_TEST_URL=redis://127.0.0.1:6399 \
 *     bun run --filter webapp test overdue-schedulers.redis
 *
 * Every test uses its own queue name and obliterates it afterwards. Only `Date` is faked: BullMQ
 * itself installs the scheduler shortly before a slot, and the clock then moves past that slot. The
 * tests for damaged or half-finished states then edit BullMQ's keys directly.
 */
import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileCronSchedules } from "./reconciliation";
import type { CronJobName } from "./registry";

vi.mock("@/env", () => ({ env: {} }));

const redisUrl = process.env.LEGACY_ESCALATION_REDIS_TEST_URL;
if (redisUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(redisUrl).hostname)) {
	throw new Error("LEGACY_ESCALATION_REDIS_TEST_URL must use a loopback host");
}

const KEY = "cron-cron:vacation";
const YEARLY = "0 0 1 1 *";
const BEFORE_THE_SLOT = Date.parse("2026-12-31T23:59:00Z");
const SLOT = Date.parse("2027-01-01T00:00:00Z");
const AFTER_THE_SLOT = Date.parse("2027-01-01T00:20:00Z");
const NEXT_SLOT = Date.parse("2028-01-01T00:00:00Z");
const runId = (slot: number) => `repeat:${KEY}:${slot}`;

describe.skipIf(!redisUrl)("overdue cron runs (isolated Redis)", () => {
	const url = new URL(redisUrl ?? "redis://127.0.0.1:6379");
	const connection = {
		host: url.hostname,
		port: Number(url.port || 6379),
		maxRetriesPerRequest: null,
	};
	let queue: Queue;
	let redis: Redis;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"], now: BEFORE_THE_SLOT });
		queue = new Queue(`t2410-overdue-${randomUUID()}`, { connection });
		redis = new Redis(connection);
	});

	afterEach(async () => {
		vi.useRealTimers();
		await queue.obliterate({ force: true });
		await queue.close();
		await redis.quit();
	});

	function reconcile(pattern = YEARLY, workerQueue = queue) {
		return reconcileCronSchedules({
			queue: workerQueue,
			schedules: { "cron:vacation": { pattern } } as Record<CronJobName, { pattern: string }>,
		});
	}

	function startWorker(processed: Array<string | undefined>) {
		return new Worker(
			queue.name,
			async (job) => {
				processed.push(job.id);
			},
			{ connection },
		);
	}

	async function pendingRunIds() {
		const jobs = await queue.getJobs(["delayed", "prioritized", "waiting"]);
		return jobs.map((job) => job.id);
	}

	it("processes a run that came due while no worker was running once and schedules the next", async () => {
		await reconcile();
		expect(await pendingRunIds()).toEqual([runId(SLOT)]);
		vi.setSystemTime(AFTER_THE_SLOT);

		const result = await reconcile();

		expect(result).toEqual({
			reconciled: [{ jobName: "cron:vacation" }],
			retired: [],
			failed: [],
		});
		const processed: Array<string | undefined> = [];
		const worker = startWorker(processed);
		try {
			await vi.waitFor(async () => expect(await queue.getCompletedCount()).toBe(1), 8_000);
			expect(processed).toEqual([runId(SLOT)]);
			expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
			expect((await queue.getJobScheduler(KEY))?.next).toBe(NEXT_SLOT);
		} finally {
			await worker.close();
		}
	});

	it("keeps a due run that a stopped worker had already moved out of the delayed set", async () => {
		await reconcile();
		vi.setSystemTime(AFTER_THE_SLOT);
		await (await queue.getJob(runId(SLOT)))?.promote();
		expect(await queue.getJobState(runId(SLOT))).toBe("prioritized");

		await reconcile();

		expect(await pendingRunIds()).toEqual([runId(SLOT)]);
	});

	it("installs the next run when the overdue run is gone, so the scheduler is never stuck", async () => {
		await reconcile();
		await redis.zrem(queue.toKey("delayed"), runId(SLOT));
		await redis.del(queue.toKey(runId(SLOT)));
		vi.setSystemTime(AFTER_THE_SLOT);

		await reconcile();

		expect((await queue.getJobScheduler(KEY))?.next).toBe(NEXT_SLOT);
		expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
	});

	it("installs the next run when the overdue run is stored but not queued any more", async () => {
		await reconcile();
		await redis.zrem(queue.toKey("delayed"), runId(SLOT));
		vi.setSystemTime(AFTER_THE_SLOT);

		await reconcile();

		expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
	});

	it("installs the next run when the overdue run is queued but its data is gone", async () => {
		await reconcile();
		await redis.del(queue.toKey(runId(SLOT)));
		vi.setSystemTime(AFTER_THE_SLOT);

		await reconcile();

		expect((await queue.getJobScheduler(KEY))?.next).toBe(NEXT_SLOT);
		expect(await queue.getJobState(runId(NEXT_SLOT))).toBe("delayed");
	});

	it("installs a changed pattern even if the old run is overdue", async () => {
		await reconcile();
		vi.setSystemTime(AFTER_THE_SLOT);

		await reconcile("0 0 1 2 *");

		const february = Date.parse("2027-02-01T00:00:00Z");
		expect(await queue.getJobScheduler(KEY)).toMatchObject({
			pattern: "0 0 1 2 *",
			next: february,
		});
		expect(await pendingRunIds()).toEqual([runId(february)]);
	});

	it("installs the schedule when the overdue one has the same pattern in another time zone", async () => {
		await queue.upsertJobScheduler(
			KEY,
			{ pattern: "59 23 31 12 *", tz: "Etc/GMT-1" },
			{ name: "cron:vacation" },
		);
		// 23:59 at UTC+1 has already passed, so move the clock past next year's slot.
		const next = (await queue.getJobScheduler(KEY))?.next ?? Number.NaN;
		vi.setSystemTime(next + 60_000);

		await reconcile("59 23 31 12 *");

		const scheduler = await queue.getJobScheduler(KEY);
		expect(scheduler?.tz).toBeUndefined();
		expect(scheduler?.next).toBe(next + 60 * 60_000);
	});

	it("keeps a run that comes due between reading the scheduler and installing it", async () => {
		await reconcile();
		vi.setSystemTime(SLOT - 1);
		const upsert = queue.upsertJobScheduler.bind(queue);
		vi.spyOn(queue, "upsertJobScheduler").mockImplementation((...args) => {
			vi.setSystemTime(SLOT + 1);
			return upsert(...args);
		});

		await reconcile();

		expect(await pendingRunIds()).toEqual([runId(SLOT)]);
	});

	it("installs a scheduler that is not due again, as before", async () => {
		await reconcile();
		const upsert = vi.spyOn(queue, "upsertJobScheduler");

		await reconcile();

		expect(upsert).toHaveBeenCalledTimes(1);
		expect(await pendingRunIds()).toEqual([runId(SLOT)]);
	});

	it("processes the overdue run once when two workers start at once", async () => {
		await reconcile();
		vi.setSystemTime(AFTER_THE_SLOT);
		const secondQueue = new Queue(queue.name, { connection });
		const processed: Array<string | undefined> = [];
		const workers: Worker[] = [];
		try {
			await Promise.all(
				[queue, secondQueue].map(async (workerQueue) => {
					expect((await reconcile(YEARLY, workerQueue)).failed).toEqual([]);
					workers.push(startWorker(processed));
				}),
			);
			await vi.waitFor(async () => expect(await queue.getCompletedCount()).toBe(1), 8_000);
			expect(processed).toEqual([runId(SLOT)]);
			expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
		} finally {
			await Promise.all(workers.map((worker) => worker.close()));
			await secondQueue.close();
		}
	});

	it("neither loses nor repeats the run while an old worker is still processing it", async () => {
		await reconcile();
		vi.setSystemTime(AFTER_THE_SLOT);
		const processed: Array<string | undefined> = [];
		let finish = () => {};
		const oldWorker = new Worker(
			queue.name,
			async (job) => {
				processed.push(job.id);
				await new Promise<void>((resolve) => {
					finish = resolve;
				});
			},
			{ connection },
		);
		let newWorker: Worker | undefined;
		try {
			await vi.waitFor(() => expect(processed).toHaveLength(1), 8_000);
			// The old worker has the run but has not scheduled the next one yet.
			await redis.zadd(queue.toKey("repeat"), SLOT, KEY);
			await redis.zrem(queue.toKey("delayed"), runId(NEXT_SLOT));
			await redis.del(queue.toKey(runId(NEXT_SLOT)));

			expect((await reconcile()).failed).toEqual([]);
			newWorker = startWorker(processed);
			expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
			finish();

			await vi.waitFor(async () => expect(await queue.getCompletedCount()).toBe(1), 8_000);
			expect(processed).toEqual([runId(SLOT)]);
			expect(await pendingRunIds()).toEqual([runId(NEXT_SLOT)]);
		} finally {
			finish();
			await oldWorker.close();
			await newWorker?.close();
		}
	});
});
