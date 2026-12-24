/**
 * Redis contract for removing the repeatable entries that BullMQ 5 left behind (#2393). Opt-in, like
 * `legacy-escalation-schedulers.redis.test.ts`: point LEGACY_ESCALATION_REDIS_TEST_URL at a disposable
 * loopback Redis/Valkey, e.g.
 *
 *   docker run -d --rm --name z8-cron-valkey -p 127.0.0.1:6399:6379 valkey/valkey:8
 *   LEGACY_ESCALATION_REDIS_TEST_URL=redis://127.0.0.1:6399 \
 *     bun run --filter webapp test superseded-schedulers.redis
 *
 * Every test uses its own queue name and obliterates it afterwards.
 */
import { createHash, randomUUID } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileCronSchedules, retireLegacyEscalationSchedulers } from "./reconciliation";
import type { CronJobName } from "./registry";

const mockEnv = vi.hoisted(() => ({
	RETIRE_LEGACY_ESCALATION_SCHEDULERS: undefined as "true" | "false" | undefined,
}));
vi.mock("@/env", () => ({ env: mockEnv }));

const redisUrl = process.env.LEGACY_ESCALATION_REDIS_TEST_URL;
if (redisUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(redisUrl).hostname)) {
	throw new Error("LEGACY_ESCALATION_REDIS_TEST_URL must use a loopback host");
}

const YEARLY = "0 0 1 1 *";
const EVERY_SECOND = "* * * * * *";

function schedules(patterns: Partial<Record<CronJobName, string>>) {
	return Object.fromEntries(
		Object.entries(patterns).map(([jobName, pattern]) => [jobName, { pattern }]),
	) as Record<CronJobName, { pattern: string }>;
}

describe.skipIf(!redisUrl)("superseded cron scheduler entries (isolated Redis)", () => {
	const url = new URL(redisUrl ?? "redis://127.0.0.1:6379");
	const connection = {
		host: url.hostname,
		port: Number(url.port || 6379),
		maxRetriesPerRequest: null,
	};
	let queue: Queue;
	let redis: Redis;

	beforeEach(() => {
		queue = new Queue(`t2393-superseded-${randomUUID()}`, { connection });
		redis = new Redis(connection);
	});

	afterEach(async () => {
		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = undefined;
		await queue.obliterate({ force: true });
		await queue.close();
		await redis.quit();
	});

	/**
	 * What BullMQ 5.81 stored for `queue.add(name, data, { repeat: { pattern }, jobId: "cron-<name>" })`
	 * once it had iterated: the MD5 key in the `repeat` set, the entry's hash, and its next delayed job.
	 * BullMQ 6 ignores the `repeat` option of `add`, so the entry is written directly.
	 */
	async function addOldRepeatable(name: string, pattern: string) {
		const key = createHash("md5").update(`${name}:cron-${name}:::${pattern}`).digest("hex");
		const next = CronExpressionParser.parse(pattern).next().getTime();
		const data = { type: name, triggeredAt: new Date().toISOString() };
		await redis.hset(queue.toKey(`repeat:${key}`), {
			name,
			pattern,
			ic: "1",
			data: JSON.stringify(data),
		});
		await redis.zadd(queue.toKey("repeat"), next, key);
		const pendingJobId = `repeat:${key}:${next}`;
		await queue.add(name, data, {
			jobId: pendingJobId,
			delay: next - Date.now(),
			priority: 3,
			prevMillis: next,
			repeatJobKey: key,
			repeat: { count: 1, pattern, jobId: `cron-${name}` },
		} as Parameters<Queue["add"]>[2]);
		return { key, pendingJobId };
	}

	async function schedulerKeys() {
		return (await queue.getJobSchedulers()).map((scheduler) => scheduler.key).sort();
	}

	async function delayedJobIds() {
		return (await queue.getDelayed()).map((job) => job.id);
	}

	it("uses the key BullMQ 5.81.3 stored for the same registration", async () => {
		// Recorded from BullMQ 5.81.3 itself.
		expect((await addOldRepeatable("cron:export", YEARLY)).key).toBe(
			"6bef34537df5588225398dc60e3bbdaf",
		);
	});

	it("removes the old entry with its pending job and leaves unknown names alone", async () => {
		const old = await addOldRepeatable("cron:export", YEARLY);
		// The old entry of a schedule that has changed since.
		const oldPattern = await addOldRepeatable("cron:export", "0 0 2 1 *");
		const unknown = await addOldRepeatable("cron:no-longer-in-the-registry", YEARLY);
		await queue.upsertJobScheduler("custom", { pattern: YEARLY }, { name: "custom-report" });
		expect(await delayedJobIds()).toEqual(
			expect.arrayContaining([old.pendingJobId, oldPattern.pendingJobId]),
		);

		const result = await reconcileCronSchedules({
			queue,
			schedules: schedules({ "cron:export": YEARLY }),
		});

		expect(result.reconciled).toEqual([{ jobName: "cron:export" }]);
		expect(await schedulerKeys()).toEqual(["cron-cron:export", "custom", unknown.key].sort());
		const pending = await delayedJobIds();
		expect(pending).toHaveLength(3);
		expect(pending).toContain(unknown.pendingJobId);
		expect(pending).not.toContain(old.pendingJobId);
		expect(pending).not.toContain(oldPattern.pendingJobId);
	});

	it("stops the double run while a worker keeps processing", async () => {
		const old = await addOldRepeatable("cron:export", EVERY_SECOND);
		let fired: string[] = [];
		const worker = new Worker(
			queue.name,
			async (job) => {
				fired.push(job.repeatJobKey ?? "none");
			},
			{ connection },
		);
		const firedBy = (key: string) => fired.filter((firedKey) => firedKey === key).length;
		try {
			// BullMQ 6 keeps the old entry going: it fires and schedules its next run.
			await vi.waitFor(() => expect(firedBy(old.key)).toBeGreaterThanOrEqual(2), 8_000);

			await reconcileCronSchedules({
				queue,
				schedules: schedules({ "cron:export": EVERY_SECOND }),
			});
			// A run that was already due may still finish; after that only the scheduler fires.
			await vi.waitFor(() => expect(firedBy("cron-cron:export")).toBeGreaterThanOrEqual(1), 8_000);
			fired = [];
			await vi.waitFor(() => expect(firedBy("cron-cron:export")).toBeGreaterThanOrEqual(3), 8_000);
			expect(firedBy(old.key)).toBe(0);
			expect(await schedulerKeys()).toEqual(["cron-cron:export"]);
		} finally {
			await worker.close();
		}
	}, 30_000);

	it("keeps the old entry and its pending job when the new scheduler cannot be installed", async () => {
		const old = await addOldRepeatable("cron:export", YEARLY);

		const result = await reconcileCronSchedules({
			queue,
			schedules: schedules({ "cron:export": "not a cron pattern" }),
		});

		expect(result.failed).toEqual([{ jobName: "cron:export", error: expect.any(String) }]);
		expect(await schedulerKeys()).toEqual([old.key]);
		expect(await delayedJobIds()).toEqual([old.pendingJobId]);
	});

	it("removes the old entry of a retired escalation job without registering schedules", async () => {
		await addOldRepeatable("cron:slack-escalation", YEARLY);
		const other = await addOldRepeatable("cron:export", YEARLY);

		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = "true";
		await retireLegacyEscalationSchedulers(queue);

		// `cron:export` has no new scheduler here, so its old entry is still its only schedule.
		expect(await schedulerKeys()).toEqual([other.key]);
		expect(await delayedJobIds()).toEqual([other.pendingJobId]);
	});

	it("is harmless on two workers at once and when repeated", async () => {
		await addOldRepeatable("cron:export", YEARLY);
		await addOldRepeatable("cron:vacation", YEARLY);
		const secondQueue = new Queue(queue.name, { connection });
		const effective = schedules({ "cron:export": YEARLY, "cron:vacation": YEARLY });
		try {
			const results = await Promise.all(
				[queue, secondQueue].map((workerQueue) =>
					reconcileCronSchedules({ queue: workerQueue, schedules: effective }),
				),
			);
			results.push(await reconcileCronSchedules({ queue, schedules: effective }));

			expect(results.flatMap(({ failed }) => failed)).toEqual([]);
			expect(await schedulerKeys()).toEqual(["cron-cron:export", "cron-cron:vacation"]);
			expect(await delayedJobIds()).toHaveLength(2);
		} finally {
			await secondQueue.close();
		}
	});

	describe("next to a scheduler whose own run is overdue (#2410)", () => {
		const slot = Date.parse("2027-01-01T00:00:00Z");
		const ownRun = `repeat:cron-cron:export:${slot}`;
		const effective = schedules({ "cron:export": YEARLY });

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ["Date"], now: slot - 60_000 });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("removes the old entry and keeps the overdue run", async () => {
			await reconcileCronSchedules({ queue, schedules: effective });
			await addOldRepeatable("cron:export", YEARLY);
			vi.setSystemTime(slot + 60_000);

			await reconcileCronSchedules({ queue, schedules: effective });

			expect(await schedulerKeys()).toEqual(["cron-cron:export"]);
			expect(await delayedJobIds()).toEqual([ownRun]);
		});

		it("does not run the job twice when a stopped worker had both runs waiting", async () => {
			await reconcileCronSchedules({ queue, schedules: effective });
			const old = await addOldRepeatable("cron:export", YEARLY);
			vi.setSystemTime(slot + 60_000);
			for (const jobId of [ownRun, old.pendingJobId]) await (await queue.getJob(jobId))?.promote();

			await reconcileCronSchedules({ queue, schedules: effective });

			expect(await schedulerKeys()).toEqual(["cron-cron:export"]);
			expect((await queue.getPrioritized()).map((job) => job.id)).toEqual([ownRun]);
		});
	});
});
