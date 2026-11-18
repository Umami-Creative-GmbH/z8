import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { listCronScheduleOverrides } from "@/lib/cron/schedule-overrides";
import { AuthorizationError } from "@/lib/effect/errors";
import { integrationAdminPool } from "@/test/integration-database";
import {
	getWorkerQueueJobExecutions,
	getWorkerQueueStats,
	resetCronSchedule,
	updateCronSchedule,
} from "./actions";

// PostgreSQL is real. Admission and queue transport are modeled, not live worker/provider proof.
const mock = vi.hoisted(() => ({ admit: vi.fn(), upsert: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/queue", () => ({
	isQueueHealthy: async () => true,
	getJobQueue: () => ({
		getJobCounts: async () => ({ waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 }),
		getJobSchedulers: async () => [
			{ name: "cron:export", pattern: "*/5 * * * *", next: 1794830700000 },
		],
		isPaused: async () => false,
		upsertJobScheduler: mock.upsert,
		removeJobScheduler: mock.remove,
	}),
}));
vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { PlatformAdminService } = await import("@/lib/effect/services/platform-admin.service");
	const { DatabaseServiceLive } = await import("@/lib/effect/services/database.service");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.merge(
			Layer.succeed(PlatformAdminService, {
				requirePlatformAdmin: mock.admit,
				logAction: () => Effect.void,
			} as never),
			DatabaseServiceLive,
		),
	);
});

let actorId: string;
let executionId: string;
beforeAll(async () => {
	const pool = integrationAdminPool();
	const actor = await pool.query<{ id: string }>('select id from "user" where email=$1', [
		"worker-read1852@example.test",
	]);
	actorId = actor.rows[0]?.id;
	if (!actorId)
		throw new Error(
			"Publicly signed-up disposable fixture actor required; never seed auth rows with SQL",
		);
	const result = await pool.query<{ id: string }>(
		"insert into cron_job_execution(job_name,status,started_at,completed_at,duration_ms,error) values ('cron:export','failed',now(),now(),2300,'Owned synthetic read failure') returning id",
	);
	executionId = result.rows[0].id;
});
beforeEach(() => {
	mock.admit.mockReturnValue(
		Effect.succeed({ userId: actorId, email: "worker-read1852@example.test" }),
	);
	mock.upsert.mockReset().mockRejectedValue(new Error("Owned modeled scheduler unavailable"));
	mock.remove.mockReset();
});
afterAll(async () => {
	if (actorId) {
		mock.admit.mockReturnValue(
			Effect.succeed({ userId: actorId, email: "worker-read1852@example.test" }),
		);
		await resetCronSchedule({ jobName: "cron:export" });
	}
	if (executionId)
		await integrationAdminPool().query("delete from cron_job_execution where id=$1", [executionId]);
});

it("reads canonical persisted failure evidence and filters by the selected visible job", async () => {
	const result = await getWorkerQueueStats();
	expect(result.success).toBe(true);
	if (!result.success) throw new Error(result.error);
	expect(result.data.recentExecutions).toContainEqual(
		expect.objectContaining({
			id: executionId,
			error: "Owned synthetic read failure",
			durationMs: 2300,
		}),
	);
	expect(result.data.reliability.jobs.find((job) => job.jobName === "cron:export")?.health).toBe(
		"failing",
	);
	const filtered = await getWorkerQueueJobExecutions("cron:export");
	expect(filtered.success && filtered.data.some((row) => row.id === executionId)).toBe(true);
	expect((await getWorkerQueueJobExecutions("provider:foreign")).success).toBe(false);
});

it("persists a supported preset despite a failed modeled reconciliation and reads the mismatch", async () => {
	const result = await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" });
	expect(result).toEqual({
		success: true,
		data: { immediateReconciled: false, warning: "Owned modeled scheduler unavailable" },
	});
	expect(
		(await listCronScheduleOverrides()).find((row) => row.jobName === "cron:export"),
	).toMatchObject({ presetId: "hourly", pattern: "0 * * * *", updatedBy: actorId });
	const readback = await getWorkerQueueStats();
	if (!readback.success) throw new Error(readback.error);
	expect(readback.data.scheduledJobs.find((row) => row.jobName === "cron:export")).toMatchObject({
		effectivePattern: "0 * * * *",
		currentBullMqPattern: "*/5 * * * *",
		hasScheduleMismatch: true,
	});
});

it("resets through the public action and reads the canonical default without claiming adoption", async () => {
	const result = await resetCronSchedule({ jobName: "cron:export" });
	expect(result.success).toBe(true);
	expect((await listCronScheduleOverrides()).some((row) => row.jobName === "cron:export")).toBe(
		false,
	);
	const readback = await getWorkerQueueStats();
	if (!readback.success) throw new Error(readback.error);
	expect(readback.data.scheduledJobs.find((row) => row.jobName === "cron:export")).toMatchObject({
		effectivePattern: "*/5 * * * *",
		isOverridden: false,
	});
});

it("refuses missing high-risk acknowledgment and refused admission with no persisted change", async () => {
	const before = await listCronScheduleOverrides();
	expect(
		(await updateCronSchedule({ jobName: "cron:execution-cleanup", presetId: "hourly" })).success,
	).toBe(false);
	mock.admit.mockReturnValue(
		Effect.fail(
			new AuthorizationError({
				message: "Platform admin access required",
				resource: "platform_admin",
				action: "access",
			}),
		),
	);
	expect((await updateCronSchedule({ jobName: "cron:export", presetId: "hourly" })).success).toBe(
		false,
	);
	expect((await getWorkerQueueStats()).success).toBe(false);
	expect(await listCronScheduleOverrides()).toEqual(before);
	expect(mock.upsert).not.toHaveBeenCalled();
});
