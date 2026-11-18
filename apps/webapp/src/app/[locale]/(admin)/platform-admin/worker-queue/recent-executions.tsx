"use client";

import { IconCheck, IconClock, IconLoader, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { getWorkerQueueJobExecutions, type RecentExecution } from "./actions";
import { formatWorkerInstant } from "./worker-time";

const ALL_JOBS_VALUE = "__all__";

export interface RecentExecutionsLabels {
	description: string;
	filterLabel: string;
	allJobs: string;
	loading: string;
	error: string;
	retry: string;
	retained: string;
	noExecutions: string;
	unknown: string;
	status: Record<string, string>;
	table: {
		jobName: string;
		status: string;
		startedAt: string;
		duration: string;
		error: string;
	};
}

interface RecentExecutionsProps {
	initialExecutions: RecentExecution[];
	availableJobNames: string[];
	locale: string;
	labels: RecentExecutionsLabels;
}

function StatusBadge({ status, labels }: { status: string; labels: Record<string, string> }) {
	switch (status) {
		case "completed":
			return (
				<Badge variant="outline" className="border-green-500 text-green-700 dark:text-green-400">
					<IconCheck className="size-3 mr-1" aria-hidden="true" />
					{labels.completed}
				</Badge>
			);
		case "failed":
			return (
				<Badge variant="outline" className="border-red-500 text-red-700 dark:text-red-400">
					<IconX className="size-3 mr-1" aria-hidden="true" />
					{labels.failed}
				</Badge>
			);
		case "running":
			return (
				<Badge variant="outline" className="border-blue-500 text-blue-700 dark:text-blue-400">
					<IconLoader className="size-3 mr-1 animate-spin" aria-hidden="true" />
					{labels.running}
				</Badge>
			);
		case "pending":
			return (
				<Badge variant="outline" className="border-yellow-500 text-yellow-700 dark:text-yellow-400">
					<IconClock className="size-3 mr-1" aria-hidden="true" />
					{labels.pending}
				</Badge>
			);
		default:
			return <Badge variant="outline">{status}</Badge>;
	}
}

function formatDuration(value: number | null, unknownLabel: string, locale: string): string {
	if (value === null) {
		return unknownLabel;
	}

	if (value >= 1000) {
		return (value / 1000).toLocaleString(locale, {
			style: "unit",
			unit: "second",
			unitDisplay: "short",
			maximumFractionDigits: 1,
			minimumFractionDigits: 1,
		});
	}

	return value.toLocaleString(locale, {
		style: "unit",
		unit: "millisecond",
		unitDisplay: "short",
		maximumFractionDigits: 0,
	});
}

function formatDateTime(value: string | null, locale: string): string {
	if (value === null) {
		return "-";
	}

	return formatWorkerInstant(value, locale);
}

export function RecentExecutions({
	initialExecutions,
	availableJobNames,
	locale,
	labels,
}: RecentExecutionsProps) {
	const [selectedJobName, setSelectedJobName] = useState(ALL_JOBS_VALUE);
	const [executions, setExecutions] = useState(initialExecutions);
	const [error, setError] = useState<string | null>(null);
	const [pendingRequest, setPendingRequest] = useState<object | null>(null);
	const [loadedJobName, setLoadedJobName] = useState(ALL_JOBS_VALUE);
	const arrival = useRef({});
	const isPending = pendingRequest !== null;
	const visibleExecutions = loadedJobName === ALL_JOBS_VALUE ? initialExecutions : executions;
	useEffect(() => {
		arrival.current = {};
		return () => {
			arrival.current = {};
		};
	}, []);

	async function handleJobChange(jobName: string) {
		const request = {};
		arrival.current = request;
		setSelectedJobName(jobName);
		setError(null);
		setPendingRequest(jobName === ALL_JOBS_VALUE ? null : request);

		if (jobName === ALL_JOBS_VALUE) {
			setExecutions(initialExecutions);
			setLoadedJobName(ALL_JOBS_VALUE);
			return;
		}
		await runWithCleanup(
			async () => {
				try {
					const result = await getWorkerQueueJobExecutions(jobName);
					if (arrival.current !== request) return;
					if (result.success) {
						setExecutions(result.data);
						setLoadedJobName(jobName);
					} else setError(`${labels.error}: ${result.error}`);
				} catch {
					if (arrival.current === request) setError(labels.error);
				}
			},
			() => {
				setPendingRequest((current) => (current === request ? null : current));
			},
		);
	}

	return (
		<Card>
			<CardHeader>
				<CardDescription>{labels.description}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
					<label className="text-sm font-medium" htmlFor="worker-queue-job-filter">
						{labels.filterLabel}
					</label>
					<select
						aria-describedby={isPending ? "worker-queue-job-filter-status" : undefined}
						aria-label={labels.filterLabel}
						className="flex h-9 w-full rounded-md border border-input px-3 py-2 text-foreground text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 sm:w-64"
						id="worker-queue-job-filter"
						name="worker-queue-job-filter"
						onChange={(event) => handleJobChange(event.target.value)}
						value={selectedJobName}
					>
						<option value={ALL_JOBS_VALUE}>{labels.allJobs}</option>
						{availableJobNames.map((jobName) => (
							<option key={jobName} value={jobName}>
								{jobName}
							</option>
						))}
					</select>
				</div>

				{isPending && (
					<p
						className="text-muted-foreground text-sm"
						id="worker-queue-job-filter-status"
						role="status"
					>
						{labels.loading}
					</p>
				)}
				{error && (
					<div role="alert" className="flex flex-wrap items-center gap-3 text-destructive text-sm">
						<p>{error}</p>
						<Button
							variant="outline"
							disabled={isPending}
							onClick={() => void handleJobChange(selectedJobName)}
						>
							{labels.retry}
						</Button>
					</div>
				)}
				{loadedJobName !== selectedJobName ? (
					<p role="status" className="text-sm text-muted-foreground">
						{labels.retained}: {loadedJobName === ALL_JOBS_VALUE ? labels.allJobs : loadedJobName}
					</p>
				) : null}

				{visibleExecutions.length === 0 ? (
					<p className="text-muted-foreground text-sm">{labels.noExecutions}</p>
				) : (
					<div className="overflow-x-auto">
						<Table mobileLayout="stacked">
							<TableHeader>
								<TableRow>
									<TableHead>{labels.table.jobName}</TableHead>
									<TableHead>{labels.table.status}</TableHead>
									<TableHead>{labels.table.startedAt}</TableHead>
									<TableHead>{labels.table.duration}</TableHead>
									<TableHead>{labels.table.error}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{visibleExecutions.map((exec) => (
									<TableRow key={exec.id}>
										<TableCell className="font-mono text-sm">{exec.jobName}</TableCell>
										<TableCell>
											<StatusBadge status={exec.status} labels={labels.status} />
										</TableCell>
										<TableCell>{formatDateTime(exec.startedAt, locale)}</TableCell>
										<TableCell>{formatDuration(exec.durationMs, labels.unknown, locale)}</TableCell>
										<TableCell
											className="max-w-xs truncate text-red-600"
											title={exec.error ?? undefined}
										>
											{exec.error ?? "-"}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
