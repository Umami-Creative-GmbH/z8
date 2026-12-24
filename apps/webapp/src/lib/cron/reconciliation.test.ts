import { afterEach, describe, expect, it, vi } from "vitest";
import {
	reconcileCronJobSchedule,
	reconcileCronSchedules,
	retireLegacyEscalationSchedulers,
} from "./reconciliation";

const mockEnv = vi.hoisted(() => ({
	RETIRE_LEGACY_ESCALATION_SCHEDULERS: undefined as "true" | "false" | undefined,
}));

const loggerError = vi.hoisted(() => vi.fn());

vi.mock("@/env", () => ({ env: mockEnv }));
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ info: vi.fn(), error: loggerError }),
}));

function queue(overrides?: {
	upsertRejects?: boolean;
	schedulers?: Array<{ key: string; name: string; pattern: string }>;
	scheduler?: Record<string, unknown>;
	runState?: string;
	run?: Record<string, unknown>;
}) {
	const key = overrides?.scheduler?.key;
	return {
		getJob: vi.fn().mockResolvedValue(overrides?.run ?? (key ? { repeatJobKey: key } : undefined)),
		getJobSchedulers: vi.fn().mockResolvedValue(overrides?.schedulers ?? []),
		getJobScheduler: vi.fn().mockResolvedValue(overrides?.scheduler),
		getJobState: vi.fn().mockResolvedValue(overrides?.runState ?? "unknown"),
		remove: vi.fn().mockResolvedValue(1),
		removeJobScheduler: vi.fn().mockResolvedValue(true),
		upsertJobScheduler: vi.fn(() => {
			if (overrides?.upsertRejects) {
				return Promise.reject(new Error("upsert failed"));
			}
			return Promise.resolve({ id: "cron-cron:export" });
		}),
	};
}

describe("cron schedule reconciliation", () => {
	afterEach(() => {
		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = undefined;
		loggerError.mockClear();
	});

	it("explicitly retires legacy schedulers instead of recreating them during reconciliation", async () => {
		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = "true";
		const fakeQueue = { ...queue(), removeJobScheduler: vi.fn().mockResolvedValue(true) };
		const result = await reconcileCronSchedules({
			queue: fakeQueue as never,
			schedules: {
				"cron:slack-escalation": { pattern: "*/30 * * * *" },
				"cron:telegram-escalation": { pattern: "*/30 * * * *" },
				"cron:discord-escalation": { pattern: "*/30 * * * *" },
				"cron:teams-escalation": { pattern: "*/30 * * * *" },
				"cron:export": { pattern: "0 * * * *" },
			} as never,
		});
		expect(fakeQueue.removeJobScheduler.mock.calls).toEqual([
			["cron-cron:slack-escalation"],
			["cron-cron:telegram-escalation"],
			["cron-cron:discord-escalation"],
			["cron-cron:teams-escalation"],
		]);
		expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			reconciled: [{ jobName: "cron:export" }],
			retired: [
				{ jobName: "cron:slack-escalation" },
				{ jobName: "cron:telegram-escalation" },
				{ jobName: "cron:discord-escalation" },
				{ jobName: "cron:teams-escalation" },
			],
			failed: [],
		});
	});

	it("can retire without registering schedules, accepts already-absent schedulers and surfaces Redis failures", async () => {
		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = "true";
		const fakeQueue = {
			...queue(),
			removeJobScheduler: vi
				.fn()
				.mockResolvedValue(false)
				.mockRejectedValueOnce(new Error("Redis unavailable")),
		};
		const results = await retireLegacyEscalationSchedulers(fakeQueue as never);
		expect(results).toEqual([
			{ jobName: "cron:teams-escalation", result: { success: false, error: "Redis unavailable" } },
			{ jobName: "cron:telegram-escalation", result: { success: true, retired: true } },
			{ jobName: "cron:discord-escalation", result: { success: true, retired: true } },
			{ jobName: "cron:slack-escalation", result: { success: true, retired: true } },
		]);
		expect(fakeQueue.upsertJobScheduler).not.toHaveBeenCalled();
		// Retrying recovers partial retirement without deleting queued jobs.
		expect(
			(await retireLegacyEscalationSchedulers(fakeQueue as never)).every(
				({ result }) => result.success,
			),
		).toBe(true);
	});

	it("upserts the effective schedule for one job", async () => {
		const fakeQueue = queue();

		const result = await reconcileCronJobSchedule({
			queue: fakeQueue as never,
			jobName: "cron:export",
			pattern: "0 * * * *",
		});

		expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledWith(
			"cron-cron:export",
			{ pattern: "0 * * * *" },
			{
				name: "cron:export",
				data: { type: "cron:export", triggeredAt: expect.any(String) },
				opts: {
					attempts: 3,
					priority: 3,
					removeOnComplete: { count: 50, age: 86400 },
					removeOnFail: { count: 100, age: 604800 },
				},
			},
		);
		expect(result).toEqual({ success: true });
	});

	it("reports a failed upsert without throwing", async () => {
		const fakeQueue = queue({ upsertRejects: true });

		const result = await reconcileCronJobSchedule({
			queue: fakeQueue as never,
			jobName: "cron:export",
			pattern: "0 * * * *",
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain("upsert failed");
	});

	it("reports a pattern that never comes due and keeps the old entry (#2393)", async () => {
		const fakeQueue = queue({
			schedulers: [{ key: "old-key", name: "cron:export", pattern: "0 * * * *" }],
		});
		// BullMQ resolves without a job when it installed nothing.
		fakeQueue.upsertJobScheduler.mockResolvedValueOnce(undefined as never);

		const result = await reconcileCronJobSchedule({
			queue: fakeQueue as never,
			jobName: "cron:export",
			pattern: "0 0 30 2 *",
		});

		expect(result.success).toBe(false);
		expect(fakeQueue.removeJobScheduler).not.toHaveBeenCalled();
	});

	it("keeps an installed schedule successful and logs when one old entry cannot be removed (#2393)", async () => {
		const fakeQueue = queue({
			schedulers: [
				{ key: "old-export", name: "cron:export", pattern: "0 * * * *" },
				{ key: "old-vacation", name: "cron:vacation", pattern: "0 0 * * *" },
			],
		});
		fakeQueue.removeJobScheduler.mockImplementation((key: string) =>
			key === "old-export" ? Promise.reject(new Error("Redis unavailable")) : Promise.resolve(true),
		);

		const result = await reconcileCronSchedules({
			queue: fakeQueue as never,
			schedules: {
				"cron:export": { pattern: "0 * * * *" },
				"cron:vacation": { pattern: "0 0 * * *" },
			} as never,
		});

		expect(result).toEqual({
			reconciled: [{ jobName: "cron:export" }, { jobName: "cron:vacation" }],
			retired: [],
			failed: [],
		});
		expect(fakeQueue.removeJobScheduler).toHaveBeenCalledWith("old-vacation");
		expect(loggerError).toHaveBeenCalledWith(
			expect.objectContaining({ jobName: "cron:export", key: "old-export" }),
			expect.any(String),
		);
	});

	it("keeps an installed schedule successful and logs when the entries cannot be read (#2393)", async () => {
		const fakeQueue = queue();
		fakeQueue.getJobSchedulers.mockRejectedValueOnce(new Error("Redis unavailable"));

		const result = await reconcileCronSchedules({
			queue: fakeQueue as never,
			schedules: { "cron:export": { pattern: "0 * * * *" } } as never,
		});

		expect(result).toEqual({
			reconciled: [{ jobName: "cron:export" }],
			retired: [],
			failed: [],
		});
		expect(loggerError).toHaveBeenCalledWith(
			expect.objectContaining({ jobNames: ["cron:export"] }),
			expect.any(String),
		);
	});

	it("does not call a job retired while its old entry still runs (#2393)", async () => {
		mockEnv.RETIRE_LEGACY_ESCALATION_SCHEDULERS = "true";
		const fakeQueue = queue({
			schedulers: [{ key: "old-slack", name: "cron:slack-escalation", pattern: "*/30 * * * *" }],
		});
		fakeQueue.removeJobScheduler.mockImplementation((key: string) =>
			key === "old-slack" ? Promise.reject(new Error("Redis unavailable")) : Promise.resolve(false),
		);

		const results = await retireLegacyEscalationSchedulers(fakeQueue as never);

		expect(results.filter(({ result }) => !result.success)).toEqual([
			{
				jobName: "cron:slack-escalation",
				result: { success: false, error: "Redis unavailable" },
			},
		]);
	});

	it("reconciles all provided schedules", async () => {
		const fakeQueue = queue();

		const result = await reconcileCronSchedules({
			queue: fakeQueue as never,
			schedules: {
				"cron:export": { pattern: "*/5 * * * *" },
				"cron:vacation": { pattern: "0 0 * * *" },
			} as never,
		});

		expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(2);
		expect(result).toEqual({
			reconciled: [{ jobName: "cron:export" }, { jobName: "cron:vacation" }],
			retired: [],
			failed: [],
		});
	});

	describe("with a run that came due while no worker was running (#2410)", () => {
		const pattern = "0 0 * * *";
		const overdue = { key: "cron-cron:vacation", name: "cron:vacation", pattern, next: 1_000 };
		const reconcile = (fakeQueue: ReturnType<typeof queue>) =>
			reconcileCronSchedules({
				queue: fakeQueue as never,
				schedules: { "cron:vacation": { pattern } } as never,
			});
		const reconciled = { reconciled: [{ jobName: "cron:vacation" }], retired: [], failed: [] };

		it.each(["delayed", "prioritized", "waiting"])(
			"leaves the scheduler alone while the run is %s",
			async (runState) => {
				const fakeQueue = queue({ scheduler: overdue, runState });

				expect(await reconcile(fakeQueue)).toEqual(reconciled);
				expect(fakeQueue.getJobState).toHaveBeenCalledWith("repeat:cron-cron:vacation:1000");
				expect(fakeQueue.upsertJobScheduler).not.toHaveBeenCalled();
			},
		);

		it.each(["active", "completed", "failed", "unknown"])(
			"installs the schedule when the run is %s, so the scheduler cannot get stuck",
			async (runState) => {
				const fakeQueue = queue({ scheduler: overdue, runState });

				expect(await reconcile(fakeQueue)).toEqual(reconciled);
				expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(1);
			},
		);

		it.each([
			["pattern", { pattern: "0 1 * * *" }],
			["time zone", { tz: "Europe/Berlin" }],
			["interval", { every: 60_000 }],
			["start date", { startDate: 500 }],
			["end date", { endDate: 2_000 }],
			["limit", { limit: 5 }],
			["next run, far ahead", { next: Date.now() + 60 * 60_000 }],
		])("installs the schedule when the stored one has another %s", async (_field, stored) => {
			const fakeQueue = queue({ scheduler: { ...overdue, ...stored }, runState: "delayed" });

			expect(await reconcile(fakeQueue)).toEqual(reconciled);
			expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(1);
		});

		it("installs the schedule when the run is queued without its data", async () => {
			const fakeQueue = queue({ scheduler: overdue, runState: "delayed", run: {} });

			expect(await reconcile(fakeQueue)).toEqual(reconciled);
			expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(1);
		});

		it.each(["getJobScheduler", "getJob", "getJobState"] as const)(
			"installs the schedule and logs when %s fails",
			async (read) => {
				const fakeQueue = queue({ scheduler: overdue, runState: "delayed" });
				fakeQueue[read].mockRejectedValueOnce(new Error("Redis unavailable"));

				expect(await reconcile(fakeQueue)).toEqual(reconciled);
				expect(fakeQueue.upsertJobScheduler).toHaveBeenCalledTimes(1);
				expect(loggerError).toHaveBeenCalledWith(
					expect.objectContaining({ jobName: "cron:vacation" }),
					expect.any(String),
				);
			},
		);

		const old = { key: "old-vacation", name: "cron:vacation", pattern, next: 1_000 };

		it("removes the old entry and its waiting run when the own run is kept", async () => {
			const fakeQueue = queue({ scheduler: overdue, runState: "waiting", schedulers: [old] });

			await reconcile(fakeQueue);

			expect(fakeQueue.removeJobScheduler).toHaveBeenCalledWith("old-vacation");
			expect(fakeQueue.remove).toHaveBeenCalledWith("repeat:old-vacation:1000");
		});

		it("leaves the waiting run of an old entry when it may be the only one left", async () => {
			const fakeQueue = queue({ schedulers: [old] });

			await reconcile(fakeQueue);

			expect(fakeQueue.removeJobScheduler).toHaveBeenCalledWith("old-vacation");
			expect(fakeQueue.remove).not.toHaveBeenCalled();
		});
	});
});
