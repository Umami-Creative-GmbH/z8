import type { Queue } from "bullmq";
import { createLogger } from "@/lib/logger";
import type { JobData, JobResult } from "@/lib/queue";
import { CRON_JOBS, type CronJobName } from "./registry";
import {
	isLegacyEscalationSchedulerRetired,
	LEGACY_ESCALATION_JOB_NAMES,
} from "./legacy-escalation-schedulers";

const logger = createLogger("CronReconciliation");

type SchedulerCronJobData = {
	type: CronJobName;
	triggeredAt: string;
};

type CronQueue = Pick<
	Queue<JobData | SchedulerCronJobData, JobResult>,
	"upsertJobScheduler" | "removeJobScheduler" | "getJobSchedulers"
>;

export interface CronScheduleInput {
	pattern: string;
}

export type CronReconciliationResult =
	| { success: true; retired?: true }
	| { success: false; error: string };

interface CronJobReconciliation {
	jobName: CronJobName;
	result: CronReconciliationResult;
}

function schedulerKey(jobName: CronJobName): string {
	return `cron-${jobName}`;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function installOrRetireScheduler(
	queue: CronQueue,
	jobName: CronJobName,
	pattern: string,
): Promise<CronReconciliationResult> {
	try {
		if (isLegacyEscalationSchedulerRetired(jobName)) {
			// False means already absent. Removal is idempotent, and deliberately
			// does not drain active jobs or remove the retained consumer handler.
			await queue.removeJobScheduler(schedulerKey(jobName));
			return { success: true, retired: true };
		}
		const nextJob = await queue.upsertJobScheduler(
			schedulerKey(jobName),
			{ pattern },
			{
				name: jobName,
				data: { type: jobName, triggeredAt: new Date().toISOString() },
				opts: {
					...CRON_JOBS[jobName].defaultJobOptions,
					removeOnComplete: {
						count: 50,
						age: 24 * 60 * 60,
					},
					removeOnFail: {
						count: 100,
						age: 7 * 24 * 60 * 60,
					},
				},
			},
		);
		// BullMQ installs nothing, without an error, for a pattern that never comes due.
		if (!nextJob) throw new Error(`Cron pattern "${pattern}" has no next run`);

		return { success: true };
	} catch (error) {
		return { success: false, error: errorMessage(error) };
	}
}

/**
 * Removes every scheduler entry that runs one of these jobs under another key than
 * `cron-<jobName>` (#2393). BullMQ 5 stored `queue.add(..., { repeat })` under an MD5 key, and
 * BullMQ 6 keeps running such an entry as a scheduler of its own, next to the current one.
 * `removeJobScheduler` deletes the entry together with its delayed job. A run a worker has already
 * picked up still finishes, but BullMQ schedules no next one for a missing entry, so a worker of
 * an older version cannot bring it back by processing it.
 *
 * Only call it for jobs whose own scheduler is installed or retired. Never throws: a failure is
 * logged and returned by job name, and the next reconciliation retries it.
 */
async function removeSupersededSchedulers(
	queue: CronQueue,
	jobNames: readonly CronJobName[],
): Promise<Map<CronJobName, string>> {
	const cleanupErrors = new Map<CronJobName, string>();
	if (jobNames.length === 0) return cleanupErrors;

	let schedulers: Awaited<ReturnType<CronQueue["getJobSchedulers"]>>;
	try {
		schedulers = await queue.getJobSchedulers();
	} catch (error) {
		logger.error({ error, jobNames }, "Failed to look for superseded cron scheduler entries");
		return new Map(jobNames.map((jobName) => [jobName, errorMessage(error)]));
	}

	await Promise.all(
		schedulers.map(async ({ key, name, pattern }) => {
			const jobName = jobNames.find((candidate) => candidate === name);
			if (!jobName || key === schedulerKey(jobName)) return;
			try {
				// False means another worker removed it first.
				if (await queue.removeJobScheduler(key)) {
					logger.info({ jobName, key, pattern }, "Removed superseded cron scheduler entry");
				}
			} catch (error) {
				logger.error(
					{ error, jobName, key, pattern },
					"Failed to remove superseded cron scheduler entry",
				);
				cleanupErrors.set(jobName, errorMessage(error));
			}
		}),
	);
	return cleanupErrors;
}

/** Superseded entries go last, so a job never ends up without a schedule. */
async function reconcileJobs(
	queue: CronQueue,
	jobs: ReadonlyArray<{ jobName: CronJobName; pattern: string }>,
): Promise<CronJobReconciliation[]> {
	const reconciliations = await Promise.all(
		jobs.map(async ({ jobName, pattern }) => ({
			jobName,
			result: await installOrRetireScheduler(queue, jobName, pattern),
		})),
	);
	const cleanupErrors = await removeSupersededSchedulers(
		queue,
		reconciliations.flatMap(({ jobName, result }) => (result.success ? [jobName] : [])),
	);

	return reconciliations.map(({ jobName, result }) => {
		const cleanupError = cleanupErrors.get(jobName);
		// An installed schedule stands. A retired job still runs until its old entry is gone.
		return cleanupError !== undefined && result.success && result.retired
			? { jobName, result: { success: false, error: cleanupError } }
			: { jobName, result };
	});
}

export async function reconcileCronJobSchedule({
	queue,
	jobName,
	pattern,
}: {
	queue: CronQueue;
	jobName: CronJobName;
	pattern: string;
}): Promise<CronReconciliationResult> {
	const [{ result }] = await reconcileJobs(queue, [{ jobName, pattern }]);
	return result;
}

/** Also run when scheduler registration is disabled. Redis failures stay visible. */
export async function retireLegacyEscalationSchedulers(queue: CronQueue) {
	return reconcileJobs(
		queue,
		LEGACY_ESCALATION_JOB_NAMES.filter(isLegacyEscalationSchedulerRetired).map((jobName) => ({
			jobName,
			pattern: CRON_JOBS[jobName].schedule,
		})),
	);
}

export async function reconcileCronSchedules({
	queue,
	schedules,
}: {
	queue: CronQueue;
	schedules: Record<CronJobName, CronScheduleInput>;
}): Promise<{
	reconciled: Array<{ jobName: CronJobName }>;
	retired: Array<{ jobName: CronJobName }>;
	failed: Array<{ jobName: CronJobName; error: string }>;
}> {
	const reconciled: Array<{ jobName: CronJobName }> = [];
	const retired: Array<{ jobName: CronJobName }> = [];
	const failed: Array<{ jobName: CronJobName; error: string }> = [];

	const results = await reconcileJobs(
		queue,
		(Object.entries(schedules) as Array<[CronJobName, CronScheduleInput]>).map(
			([jobName, { pattern }]) => ({ jobName, pattern }),
		),
	);

	for (const { jobName, result } of results) {
		if (!result.success) {
			failed.push({ jobName, error: result.error });
		} else if (result.retired) {
			// Removed, not installed: report separately so it is not read as an active schedule.
			retired.push({ jobName });
		} else {
			reconciled.push({ jobName });
		}
	}

	return { reconciled, retired, failed };
}
