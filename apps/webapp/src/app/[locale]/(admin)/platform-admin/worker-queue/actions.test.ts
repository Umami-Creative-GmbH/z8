import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthorizationError } from "@/lib/effect/errors";
import { buildAvailableJobNames, isVisibleCronJobName, mapCronExecution } from "./actions-helpers";

const mocks = vi.hoisted(() => ({
	getAllJobMetrics: vi.fn(),
	getExecutionsSince: vi.fn(),
	getJobExecutionHistory: vi.fn(),
	getJobQueue: vi.fn(),
	getRecentExecutions: vi.fn(),
	getRequestSession: vi.fn(),
	isQueueHealthy: vi.fn(),
	deleteCronScheduleOverride: vi.fn(),
	listCronScheduleOverrides: vi.fn(),
	logAction: vi.fn(),
	reconcileCronJobSchedule: vi.fn(),
	requirePlatformAdmin: vi.fn(),
	upsertCronScheduleOverride: vi.fn(),
}));

vi.mock("@/lib/auth/request-session", () => ({ getRequestSession: mocks.getRequestSession }));

vi.mock("@/lib/cron/tracking", () => ({
	getAllJobMetrics: mocks.getAllJobMetrics,
	getExecutionsSince: mocks.getExecutionsSince,
	getJobExecutionHistory: mocks.getJobExecutionHistory,
	getRecentExecutions: mocks.getRecentExecutions,
}));

vi.mock("@/lib/cron/schedule-overrides", () => ({
	deleteCronScheduleOverride: mocks.deleteCronScheduleOverride,
	listCronScheduleOverrides: mocks.listCronScheduleOverrides,
	upsertCronScheduleOverride: mocks.upsertCronScheduleOverride,
}));

vi.mock("@/lib/cron/reconciliation", () => ({
	reconcileCronJobSchedule: mocks.reconcileCronJobSchedule,
}));

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { PlatformAdminService } = await import("@/lib/effect/services/platform-admin.service");
	const { DatabaseServiceLive } = await import("@/lib/effect/services/database.service");

	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.merge(
			Layer.succeed(PlatformAdminService, {
				logAction: mocks.logAction,
				requirePlatformAdmin: mocks.requirePlatformAdmin,
			} as never),
			DatabaseServiceLive,
		),
	);
});

vi.mock("@/lib/effect/result", async () => {
	const { runtime } = await import("@/lib/effect/runtime");
	const { Cause, Exit, Option, Result } = await import("effect");

	return {
		runServerActionSafe: async <T, E, R>(effect: Effect.Effect<T, E, R>) => {
			const exit = await runtime.runPromiseExit(effect as Effect.Effect<T, E, never>);

			return Exit.match(exit, {
				onFailure: (cause) => {
					const defect = Result.getOrNull(Cause.findDefect(cause));
					const failure = Option.getOrNull(Cause.findErrorOption(cause));
					const error = defect ?? failure ?? cause;

					if (error && typeof error === "object" && "_tag" in error) {
						return {
							success: false as const,
							error: (error as { message: string }).message,
							code: (error as { _tag: string })._tag,
						};
					}

					return {
						success: false as const,
						error: error instanceof Error ? error.message : "An unexpected error occurred",
						code: "UNKNOWN_ERROR",
					};
				},
				onSuccess: (data) => ({ success: true as const, data }),
			});
		},
	};
});

vi.mock("@/lib/queue", () => ({
	getJobQueue: mocks.getJobQueue,
	isQueueHealthy: mocks.isQueueHealthy,
}));

import {
	getWorkerQueueJobExecutions,
	getWorkerQueueSnapshot,
	getWorkerQueueStats,
	resetCronSchedule,
	updateCronSchedule,
} from "./actions";

const admittedSession = {
	user: { id: "platform-admin-1", role: "admin", banned: false },
	session: { id: "original" },
};

const executionRow = {
	id: "exec-1",
	jobName: "cron:export",
	status: "completed",
	startedAt: new Date("2026-05-20T10:00:00.000Z"),
	completedAt: new Date("2026-05-20T10:00:05.000Z"),
	durationMs: 5000,
	error: null,
};

beforeEach(() => {
	mocks.getAllJobMetrics.mockReset();
	mocks.getExecutionsSince.mockReset();
	mocks.getJobExecutionHistory.mockReset();
	mocks.getJobQueue.mockReset();
	mocks.getRecentExecutions.mockReset();
	mocks.getRequestSession.mockReset();
	mocks.isQueueHealthy.mockReset();
	mocks.deleteCronScheduleOverride.mockReset();
	mocks.listCronScheduleOverrides.mockReset();
	mocks.logAction.mockReset();
	mocks.reconcileCronJobSchedule.mockReset();
	mocks.requirePlatformAdmin.mockReset();
	mocks.upsertCronScheduleOverride.mockReset();
	mocks.deleteCronScheduleOverride.mockResolvedValue(undefined);
	mocks.getAllJobMetrics.mockResolvedValue([]);
	mocks.getExecutionsSince.mockResolvedValue([]);
	mocks.getJobQueue.mockReturnValue({ queue: true });
	mocks.getRecentExecutions.mockResolvedValue([]);
	mocks.getRequestSession.mockResolvedValue(admittedSession);
	mocks.isQueueHealthy.mockResolvedValue(false);
	mocks.listCronScheduleOverrides.mockResolvedValue([]);
	mocks.logAction.mockReturnValue(Effect.succeed(undefined));
	mocks.reconcileCronJobSchedule.mockResolvedValue({ success: true, removedCount: 0 });
	mocks.requirePlatformAdmin.mockReturnValue(
		Effect.succeed({ userId: "platform-admin-1", email: "admin@example.com" }),
	);
	mocks.upsertCronScheduleOverride.mockResolvedValue({
		jobName: "cron:export",
		presetId: "hourly",
		pattern: "0 * * * *",
		updatedBy: "platform-admin-1",
	});
});

describe("getWorkerQueueSnapshot", () => {
	it("returns the login that admitted the read even when the request session changes during it", async () => {
		mocks.isQueueHealthy.mockImplementationOnce(async () => {
			mocks.getRequestSession.mockResolvedValue({
				...admittedSession,
				session: { id: "replacement" },
			});
			return false;
		});

		const result = await getWorkerQueueSnapshot();

		expect(result).toMatchObject({
			success: true,
			data: {
				scope: { userId: "platform-admin-1", sessionId: "original" },
				stats: { isConnected: false },
			},
		});
		if (!result.success) throw new Error(result.error);
		expect(Object.keys(result.data.scope).sort()).toEqual(["sessionId", "userId"]);
		expect(mocks.getRequestSession).toHaveBeenCalledTimes(1);
		expect(mocks.requirePlatformAdmin).not.toHaveBeenCalled();
		expect(mocks.listCronScheduleOverrides).toHaveBeenCalledTimes(1);
	});

	it("refuses a stale expected login before reading the queue or database", async () => {
		expect(await getWorkerQueueSnapshot("retired")).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(mocks.isQueueHealthy).not.toHaveBeenCalled();
		expect(mocks.listCronScheduleOverrides).not.toHaveBeenCalled();
	});

	it("refuses an ordinary account before reading the queue or database", async () => {
		mocks.getRequestSession.mockResolvedValue({
			...admittedSession,
			user: { ...admittedSession.user, role: "user" },
		});

		expect(await getWorkerQueueSnapshot()).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(mocks.isQueueHealthy).not.toHaveBeenCalled();
		expect(mocks.listCronScheduleOverrides).not.toHaveBeenCalled();
	});
});

describe("worker queue action helpers", () => {
	it("accepts visible cron jobs and rejects hidden or non-cron names", () => {
		expect(isVisibleCronJobName("cron:export")).toBe(true);
		expect(isVisibleCronJobName("cron:telemetry")).toBe(false);
		expect(isVisibleCronJobName("cron:not-real")).toBe(false);
		expect(isVisibleCronJobName("email:send")).toBe(false);
		expect(isVisibleCronJobName("")).toBe(false);
	});

	it("maps cron execution rows into serializable recent executions", () => {
		expect(
			mapCronExecution({
				id: "exec-1",
				jobName: "cron:export",
				status: "completed",
				startedAt: new Date("2026-05-20T10:00:00.000Z"),
				completedAt: new Date("2026-05-20T10:00:05.000Z"),
				durationMs: 5000,
				error: null,
			}),
		).toEqual({
			id: "exec-1",
			jobName: "cron:export",
			status: "completed",
			startedAt: "2026-05-20T10:00:00.000Z",
			completedAt: "2026-05-20T10:00:05.000Z",
			durationMs: 5000,
			error: null,
		});
	});

	it("builds sorted visible job names from all worker queue sources", () => {
		expect(
			buildAvailableJobNames({
				repeatableJobs: [{ name: "cron:work-balance" }, { name: "cron:telemetry" }],
				recentExecutions: [{ jobName: "cron:export" }, { jobName: "email:send" }],
				jobMetrics: [{ jobName: "cron:organization-cleanup" }],
				reliabilityJobs: [{ jobName: "cron:work-balance" }, { jobName: "cron:scheduled-exports" }],
			}),
		).toEqual([
			"cron:export",
			"cron:organization-cleanup",
			"cron:scheduled-exports",
			"cron:work-balance",
		]);
	});
});

describe("getWorkerQueueStats", () => {
	it("includes visible scheduled cron rows with override mismatch status", async () => {
		mocks.isQueueHealthy.mockResolvedValue(true);
		const getJobSchedulers = vi.fn().mockResolvedValue([
			{
				key: "cron:export",
				name: "cron:export",
				pattern: "*/5 * * * *",
				next: Date.parse("2026-06-03T12:05:00.000Z"),
			},
			{
				key: "cron:telemetry",
				name: "cron:telemetry",
				pattern: "* * * * *",
				next: Date.parse("2026-06-03T12:01:00.000Z"),
			},
		]);
		const isPaused = vi.fn().mockResolvedValue(true);
		mocks.getJobQueue.mockReturnValue({
			getJobCounts: vi.fn().mockResolvedValue({ waiting: 3 }),
			getJobSchedulers,
			isPaused,
		});
		mocks.listCronScheduleOverrides.mockResolvedValue([
			{
				jobName: "cron:export",
				presetId: "hourly",
				pattern: "0 * * * *",
			},
		]);

		const result = await getWorkerQueueStats();

		expect(result.success).toBe(true);
		if (!result.success) {
			throw new Error(result.error);
		}
		expect(result.data.counts.waiting).toBe(3);
		expect(result.data.counts).not.toHaveProperty("paused");
		expect(result.data.isPaused).toBe(true);
		expect(getJobSchedulers).toHaveBeenCalledTimes(1);
		expect(isPaused).toHaveBeenCalledTimes(1);
		expect(result.data.scheduledJobs).toContainEqual(
			expect.objectContaining({
				name: "cron:export",
				effectivePattern: "0 * * * *",
				isOverridden: true,
				hasScheduleMismatch: true,
			}),
		);
		expect(result.data.scheduledJobs.some((job) => job.name === "cron:telemetry")).toBe(false);
	});

	it("returns empty scheduler data when fetching Job Schedulers fails", async () => {
		mocks.isQueueHealthy.mockResolvedValue(true);
		mocks.getJobQueue.mockReturnValue({
			getJobCounts: vi.fn().mockResolvedValue({}),
			getJobSchedulers: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
			isPaused: vi.fn().mockResolvedValue(false),
		});

		const result = await getWorkerQueueStats();

		expect(result.success).toBe(true);
		if (!result.success) {
			throw new Error(result.error);
		}
		expect(result.data.repeatableJobs).toEqual([]);
		expect(result.data.isPaused).toBe(false);
	});

	it("returns an unavailable pause state when checking queue state fails", async () => {
		mocks.isQueueHealthy.mockResolvedValue(true);
		mocks.getJobQueue.mockReturnValue({
			getJobCounts: vi.fn().mockResolvedValue({}),
			getJobSchedulers: vi.fn().mockResolvedValue([]),
			isPaused: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
		});

		const result = await getWorkerQueueStats();

		expect(result.success).toBe(true);
		if (!result.success) {
			throw new Error(result.error);
		}
		expect(result.data.isPaused).toBeNull();
	});

	it("reports a failed job-count read as a queue failure", async () => {
		mocks.isQueueHealthy.mockResolvedValue(true);
		mocks.getJobQueue.mockReturnValue({
			getJobCounts: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
			getJobSchedulers: vi.fn().mockResolvedValue([]),
			isPaused: vi.fn().mockResolvedValue(false),
		});

		const result = await getWorkerQueueStats();

		expect(result).toEqual({
			success: false,
			error: "Failed to fetch job counts",
			code: "QueueError",
		});
	});
});

describe("getWorkerQueueJobExecutions", () => {
	it("requires platform-admin authorization before fetching selected job executions", async () => {
		mocks.getJobExecutionHistory.mockResolvedValue([]);

		await getWorkerQueueJobExecutions("cron:export");

		expect(mocks.requirePlatformAdmin).toHaveBeenCalledTimes(1);
		expect(mocks.getJobExecutionHistory).toHaveBeenCalledTimes(1);
	});

	it("fetches the selected visible job history with the recent execution limit", async () => {
		mocks.getJobExecutionHistory.mockResolvedValue([executionRow]);

		const result = await getWorkerQueueJobExecutions("cron:export");

		expect(mocks.getJobExecutionHistory).toHaveBeenCalledWith("cron:export", 50);
		expect(result).toEqual({
			success: true,
			data: [
				{
					id: "exec-1",
					jobName: "cron:export",
					status: "completed",
					startedAt: "2026-05-20T10:00:00.000Z",
					completedAt: "2026-05-20T10:00:05.000Z",
					durationMs: 5000,
					error: null,
				},
			],
		});
	});

	it("rejects hidden jobs before querying execution history", async () => {
		const result = await getWorkerQueueJobExecutions("cron:telemetry");

		expect(mocks.requirePlatformAdmin).toHaveBeenCalledTimes(1);
		expect(mocks.getJobExecutionHistory).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Invalid cron job name",
		});
	});

	it("rejects unknown cron-looking jobs before querying execution history", async () => {
		const result = await getWorkerQueueJobExecutions("cron:not-real");

		expect(mocks.requirePlatformAdmin).toHaveBeenCalledTimes(1);
		expect(mocks.getJobExecutionHistory).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Invalid cron job name",
		});
	});

	it("does not query execution history when platform-admin authorization fails", async () => {
		mocks.requirePlatformAdmin.mockReturnValue(
			Effect.fail(
				new AuthorizationError({
					message: "Platform admin access required",
					action: "read",
					resource: "worker-queue",
				}),
			),
		);

		const result = await getWorkerQueueJobExecutions("cron:export");

		expect(mocks.requirePlatformAdmin).toHaveBeenCalledTimes(1);
		expect(mocks.getJobExecutionHistory).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
	});
});

describe("cron schedule mutations", () => {
	it("upserts a low-risk schedule override, reconciles immediately, and audits the update", async () => {
		const result = await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" });

		expect(result).toEqual({
			success: true,
			data: { immediateReconciled: true, warning: null },
		});
		expect(mocks.upsertCronScheduleOverride).toHaveBeenCalledWith({
			jobName: "cron:export",
			presetId: "hourly",
			pattern: "0 * * * *",
			updatedBy: "platform-admin-1",
		});
		expect(mocks.deleteCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.reconcileCronJobSchedule).toHaveBeenCalledWith({
			queue: { queue: true },
			jobName: "cron:export",
			pattern: "0 * * * *",
		});
		expect(mocks.logAction).toHaveBeenCalledWith(
			"platform-admin-1",
			"update_cron_schedule",
			"cron_job",
			"cron:export",
			expect.objectContaining({
				oldPattern: "*/5 * * * *",
				newPattern: "0 * * * *",
				presetId: "hourly",
				immediateReconciled: true,
				reconciliationError: null,
			}),
		);
	});

	it("rejects hidden cron jobs before persistence or reconciliation", async () => {
		const result = await updateCronSchedule({ jobName: "cron:telemetry", presetId: "hourly" });

		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Invalid cron job name",
		});
		expect(mocks.upsertCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.deleteCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.reconcileCronJobSchedule).not.toHaveBeenCalled();
	});

	it.each(["cron:billing-seat-reconciliation", "cron:auto-clock-out"])(
		"rejects high-risk schedule updates for %s without confirmation before persistence or reconciliation",
		async (jobName) => {
			const result = await updateCronSchedule({
				jobName,
				presetId: "daily-midnight",
			});

			expect(result).toMatchObject({
				success: false,
				code: "ValidationError",
				error: "High-risk cron schedule changes require confirmation",
			});
			expect(mocks.upsertCronScheduleOverride).not.toHaveBeenCalled();
			expect(mocks.deleteCronScheduleOverride).not.toHaveBeenCalled();
			expect(mocks.reconcileCronJobSchedule).not.toHaveBeenCalled();
		},
	);

	it("returns success with warning when reconciliation fails after saving", async () => {
		mocks.reconcileCronJobSchedule.mockResolvedValue({
			success: false,
			removedCount: 0,
			error: "Redis unavailable",
		});

		const result = await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" });

		expect(result).toEqual({
			success: true,
			data: { immediateReconciled: false, warning: "Redis unavailable" },
		});
		expect(mocks.upsertCronScheduleOverride).toHaveBeenCalledTimes(1);
		expect(mocks.logAction).toHaveBeenCalledWith(
			"platform-admin-1",
			"update_cron_schedule",
			"cron_job",
			"cron:export",
			expect.objectContaining({
				immediateReconciled: false,
				reconciliationError: "Redis unavailable",
			}),
		);
	});

	it("audits update oldPattern from an existing override", async () => {
		mocks.listCronScheduleOverrides.mockResolvedValue([
			{
				jobName: "cron:export",
				presetId: "every-30-minutes",
				pattern: "*/30 * * * *",
			},
		]);

		const result = await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" });

		expect(result.success).toBe(true);
		expect(mocks.logAction).toHaveBeenCalledWith(
			"platform-admin-1",
			"update_cron_schedule",
			"cron_job",
			"cron:export",
			expect.objectContaining({
				oldPattern: "*/30 * * * *",
				newPattern: "0 * * * *",
				presetId: "hourly",
			}),
		);
	});

	it("deletes an override, reconciles the default pattern, and audits reset", async () => {
		const result = await resetCronSchedule({ jobName: "cron:export" });

		expect(result).toEqual({
			success: true,
			data: { immediateReconciled: true, warning: null },
		});
		expect(mocks.deleteCronScheduleOverride).toHaveBeenCalledWith("cron:export");
		expect(mocks.upsertCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.reconcileCronJobSchedule).toHaveBeenCalledWith({
			queue: { queue: true },
			jobName: "cron:export",
			pattern: "*/5 * * * *",
		});
		expect(mocks.logAction).toHaveBeenCalledWith(
			"platform-admin-1",
			"reset_cron_schedule",
			"cron_job",
			"cron:export",
			expect.objectContaining({
				oldPattern: "*/5 * * * *",
				newPattern: "*/5 * * * *",
				immediateReconciled: true,
				reconciliationError: null,
			}),
		);
	});

	it("audits reset oldPattern from an existing override", async () => {
		mocks.listCronScheduleOverrides.mockResolvedValue([
			{
				jobName: "cron:export",
				presetId: "every-30-minutes",
				pattern: "*/30 * * * *",
			},
		]);

		const result = await resetCronSchedule({ jobName: "cron:export" });

		expect(result.success).toBe(true);
		expect(mocks.logAction).toHaveBeenCalledWith(
			"platform-admin-1",
			"reset_cron_schedule",
			"cron_job",
			"cron:export",
			expect.objectContaining({
				oldPattern: "*/30 * * * *",
				newPattern: "*/5 * * * *",
			}),
		);
	});

	it("rejects invalid schedule presets", async () => {
		const result = await updateCronSchedule({ jobName: "cron:export", presetId: "not-real" });

		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Invalid cron schedule preset",
		});
		expect(mocks.upsertCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.reconcileCronJobSchedule).not.toHaveBeenCalled();
	});

	it("does not persist or reconcile when authorization fails", async () => {
		mocks.requirePlatformAdmin.mockReturnValue(
			Effect.fail(
				new AuthorizationError({
					message: "Platform admin access required",
					action: "update",
					resource: "worker-queue",
				}),
			),
		);

		const result = await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" });

		expect(result).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(mocks.upsertCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.deleteCronScheduleOverride).not.toHaveBeenCalled();
		expect(mocks.reconcileCronJobSchedule).not.toHaveBeenCalled();
	});
});
