import type { Queue, RepeatOptions } from "bullmq";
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
	| "upsertJobScheduler"
	| "removeJobScheduler"
	| "getJobSchedulers"
	| "getJobScheduler"
	| "getJobState"
	| "remove"
>;

export interface CronScheduleInput {
	pattern: string;
}

export type CronReconciliationResult =
	| { success: true; retired?: true; keptDueRun?: true }
	| { success: false; error: string };

interface CronJobReconciliation {
	jobName: CronJobName;
	result: CronReconciliationResult;
}

function schedulerKey(jobName: CronJobName): string {
	return `cron-${jobName}`;
}

/** The ID BullMQ gives the run of a scheduler at one of its slots. */
function runJobId(key: string, slot: number): string {
	return `repeat:${key}:${slot}`;
}

/** Everything BullMQ stores that decides when a cron pattern fires (`offset` is for `every` only). */
const TIMING_FIELDS = ["pattern", "tz", "every", "startDate", "endDate", "limit"] as const;

/** The states in which `upsertJobScheduler` deletes a run. An active run survives it. */
const PENDING_STATES: readonly string[] = ["delayed", "prioritized", "waiting"];

/** Covers a run that comes due between this check and the upsert, and small clock differences. */
const DUE_LEAD_MS = 10_000;

/**
 * Whether this job's scheduler has a run that is due but not picked up yet (#2410).
 * `upsertJobScheduler` would delete that run and move on to the next slot. The scheduler needs no
 * upsert then: a worker processes the run, and BullMQ schedules the next one from it.
 *
 * An overdue `next` alone proves nothing. Without its queued job no worker would ever move the
 * scheduler on, so only the upsert can repair it. Never throws: after a failed read the caller
 * upserts.
 */
async function hasPendingDueRun(
	queue: CronQueue,
	jobName: CronJobName,
	repeat: RepeatOptions,
): Promise<boolean> {
	const key = schedulerKey(jobName);
	try {
		const scheduler = await queue.getJobScheduler(key);
		if (!scheduler?.next || scheduler.next > Date.now() + DUE_LEAD_MS) return false;
		if (TIMING_FIELDS.some((field) => scheduler[field] !== repeat[field])) return false;
		return PENDING_STATES.includes(await queue.getJobState(runJobId(key, scheduler.next)));
	} catch (error) {
		logger.error({ error, jobName }, "Failed to look for a due cron run; installing the schedule");
		return false;
	}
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
		const repeat = { pattern };
		if (await hasPendingDueRun(queue, jobName, repeat)) {
			// Changed job options reach this scheduler with the next reconciliation.
			logger.info({ jobName, pattern }, "Kept cron scheduler with a due run");
			return { success: true, keptDueRun: true };
		}
		const nextJob = await queue.upsertJobScheduler(schedulerKey(jobName), repeat, {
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
		});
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
 * `removeJobScheduler` leaves a run that is due and already waiting. For a job in `keptDueRuns` that
 * run is a duplicate of the one its own scheduler still has pending, so it is removed too (#2410).
 *
 * Only call it for jobs whose own scheduler is installed, kept or retired. Never throws: a failure is
 * logged and returned by job name, and the next reconciliation retries it.
 */
async function removeSupersededSchedulers(
	queue: CronQueue,
	jobNames: readonly CronJobName[],
	keptDueRuns: ReadonlySet<CronJobName>,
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
		schedulers.map(async ({ key, name, pattern, next }) => {
			const jobName = jobNames.find((candidate) => candidate === name);
			if (!jobName || key === schedulerKey(jobName)) return;
			try {
				// False means another worker removed it first.
				if (await queue.removeJobScheduler(key)) {
					logger.info({ jobName, key, pattern }, "Removed superseded cron scheduler entry");
				}
				if (keptDueRuns.has(jobName) && next) await queue.remove(runJobId(key, next));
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
		new Set(
			reconciliations.flatMap(({ jobName, result }) =>
				result.success && result.keptDueRun ? [jobName] : [],
			),
		),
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
