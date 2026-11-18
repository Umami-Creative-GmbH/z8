"use client";

import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
	ActionPanelTrigger,
} from "@/components/ui/action-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import type { CronSchedulePreset, ScheduledCronJobRow } from "@/lib/cron/schedules";
import { isHighRiskCronJob } from "@/lib/cron/schedules";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { resetCronSchedule, updateCronSchedule } from "./actions";
import { formatWorkerInstant } from "./worker-time";

export interface ScheduleControlsLabels {
	edit: string;
	reset: string;
	save: string;
	cancel: string;
	presetLabel: string;
	highRiskTitle: string;
	highRiskDescription: string;
	confirmationLabel: string;
	confirmationText: string;
	saved: string;
	resetSaved: string;
	warningPrefix: string;
	failed: string;
	mismatch: string;
	readOnly: string;
}

type Job = ScheduledCronJobRow & { isHighRisk?: boolean };
type Values = { presetId: string; confirmation: string };
type Activation = { arrival: object; jobName: string; values: Values; kind: "edit" | "reset" };
const submitMeta: { activation: Activation | null } = { activation: null };
type Props = {
	job: Job;
	labels: ScheduleControlsLabels;
	presets: CronSchedulePreset[];
	contextKey?: string;
	onSaved?: () => void;
	locale?: string;
};

export function ScheduleControls(props: Props) {
	// A changed schedule/read context retires the old draft, including queued validation callbacks.
	const key = JSON.stringify([
		props.contextKey,
		props.job.jobName,
		props.job.canEdit,
		props.job.isHighRisk,
	]);
	return <ScheduleTask key={key} {...props} />;
}

function ScheduleTask({ job, labels, presets, onSaved, locale = "en" }: Props) {
	const { t } = useTranslate();
	const router = useRouter();
	const client = useQueryClient();
	const reservationKey = ["worker-schedule-reservation", job.jobName];
	const reservation = useQuery({
		queryKey: reservationKey,
		queryFn: () => false,
		enabled: false,
		gcTime: Infinity,
	});
	const working = reservation.data === true;
	const [mode, setMode] = useState<"edit" | "reset" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const arrival = useRef({});
	const opener = useRef<HTMLButtonElement | null>(null);
	const panelForm = useRef<HTMLFormElement | null>(null);
	useEffect(() => {
		arrival.current = {};
		return () => {
			arrival.current = {};
		};
	}, []);
	const highRisk = job.isHighRisk ?? isHighRiskCronJob(job.jobName);
	const form = useForm({
		defaultValues: { presetId: job.presetId ?? "", confirmation: "" } satisfies Values,
		onSubmitMeta: submitMeta,
		onSubmit: async ({ meta }) => {
			const activation = meta.activation;
			if (!activation || activation.arrival !== arrival.current) return;
			if (highRisk && activation.values.confirmation !== labels.confirmationText) return;
			if (
				activation.kind === "edit" &&
				(!job.canEdit || !presets.some((p) => p.id === activation.values.presetId))
			)
				return;
			if (activation.kind === "reset" && !job.isOverridden) return;
			setError(null);
			try {
				const input = {
					jobName: activation.jobName,
					presetId: activation.kind === "edit" ? activation.values.presetId : undefined,
					confirmation: highRisk ? activation.values.confirmation : undefined,
				};
				const result =
					activation.kind === "edit"
						? await updateCronSchedule(input)
						: await resetCronSchedule({ jobName: input.jobName, confirmation: input.confirmation });
				if (activation.arrival !== arrival.current) return;
				if (!result.success) {
					setError(result.error ?? labels.failed);
					return;
				}
				if (result.data.warning) toast.warning(`${labels.warningPrefix}: ${result.data.warning}`);
				else toast.success(activation.kind === "edit" ? labels.saved : labels.resetSaved);
				setMode(null);
				if (onSaved) onSaved();
				else router.refresh();
			} catch {
				if (activation.arrival === arrival.current) setError(labels.failed);
			}
		},
	});

	function activate(kind: "edit" | "reset") {
		if (client.getQueryData(reservationKey)) return;
		const activation: Activation = {
			arrival: arrival.current,
			jobName: job.jobName,
			values: { ...form.state.values },
			kind,
		};
		client.setQueryData(reservationKey, true);
		// Reservation begins at DOM activation, before TanStack validation, and ends only at settlement.
		void runWithCleanup(
			async () => {
				await form.handleSubmit({ activation });
				if (activation.arrival === arrival.current)
					panelForm.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
			},
			() => client.setQueryData(reservationKey, false),
		);
	}
	function open(kind: "edit" | "reset") {
		if (client.getQueryData(reservationKey)) return;
		form.reset({ presetId: job.presetId ?? "", confirmation: "" });
		setError(null);
		setMode(kind);
	}
	return (
		<ActionPanel
			open={mode !== null}
			onOpenChange={(open) => {
				if (!open && !client.getQueryData(reservationKey)) {
					arrival.current = {};
					setMode(null);
				}
			}}
		>
			<div className="space-y-2">
				{job.hasScheduleMismatch ? (
					<p className="text-sm text-amber-700 dark:text-amber-300">{labels.mismatch}</p>
				) : null}
				{!job.canEdit ? <p className="text-sm text-muted-foreground">{labels.readOnly}</p> : null}
				<div className="flex flex-wrap gap-2">
					<ActionPanelTrigger asChild>
						<Button
							variant="outline"
							size="sm"
							disabled={!job.canEdit || working}
							onClick={(event) => {
								opener.current = event.currentTarget;
								open("edit");
							}}
						>
							{labels.edit}
						</Button>
					</ActionPanelTrigger>
					<Button
						variant="outline"
						size="sm"
						disabled={!job.isOverridden || working}
						onClick={(event) => {
							opener.current = event.currentTarget;
							if (highRisk) open("reset");
							else activate("reset");
						}}
					>
						{labels.reset}
					</Button>
				</div>
				{error && mode === null ? (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				) : null}
			</div>
			<ActionPanelContent
				finalFocus={opener}
				showCloseButton={false}
				onEscapeKeyDown={(event) => {
					if (client.getQueryData(reservationKey)) event.preventDefault();
				}}
				onInteractOutside={(event) => {
					if (client.getQueryData(reservationKey)) event.preventDefault();
				}}
			>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{mode === "reset" ? labels.reset : labels.edit}:{" "}
						<span className="font-mono">{job.jobName}</span>
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.workerQueue.editor.scope",
							"Platform-wide schedule. Saving does not prove that a worker has loaded it.",
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>
				<form
					ref={panelForm}
					className="flex min-h-0 flex-1 flex-col"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						if (mode) activate(mode);
					}}
				>
					<ActionPanelBody className="space-y-5">
						<dl className="grid gap-3 rounded-md border bg-card p-4 text-sm">
							<div>
								<dt className="text-muted-foreground">
									{t("settings.workerQueue.editor.effective", "Saved effective pattern")}
								</dt>
								<dd className="font-mono break-all">{job.effectivePattern}</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">
									{t("settings.workerQueue.table.default", "Default")}
								</dt>
								<dd className="font-mono break-all">{job.defaultPattern}</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">
									{t("settings.workerQueue.editor.worker", "Worker scheduler pattern")}
								</dt>
								<dd className="font-mono break-all">
									{job.currentBullMqPattern ?? t("settings.workerQueue.common.unknown", "Unknown")}
								</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">
									{t("settings.workerQueue.table.nextRun", "Next Run")}
								</dt>
								<dd>
									{job.next === null
										? t("settings.workerQueue.common.unknown", "Unknown")
										: formatWorkerInstant(job.next, locale)}
								</dd>
							</div>
						</dl>
						{job.hasScheduleMismatch ? (
							<Alert>
								<AlertDescription>{labels.mismatch}</AlertDescription>
							</Alert>
						) : null}
						{highRisk ? (
							<Alert>
								<AlertTitle>{labels.highRiskTitle}</AlertTitle>
								<AlertDescription>{labels.highRiskDescription}</AlertDescription>
							</Alert>
						) : null}
						{mode === "edit" ? (
							<form.Field
								name="presetId"
								validators={{
									onSubmit: ({ value }) =>
										presets.some((p) => p.id === value) ? undefined : labels.failed,
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel>{labels.presetLabel}</TFormLabel>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<select
												aria-label={labels.presetLabel}
												name="presetId"
												className="h-10 w-full rounded-md border bg-card px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(e) => field.handleChange(e.target.value)}
												disabled={working}
											>
												<option value="" disabled>
													{t("settings.workerQueue.editor.choose", "Choose a supported preset")}
												</option>
												{presets.map((p) => (
													<option key={p.id} value={p.id}>
														{p.label} · {p.pattern}
													</option>
												))}
											</select>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null}
						{highRisk ? (
							<form.Field
								name="confirmation"
								validators={{
									onSubmit: ({ value }) =>
										value === labels.confirmationText ? undefined : labels.failed,
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel>{labels.confirmationLabel}</TFormLabel>
										<p className="text-sm">{labels.confirmationText}</p>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<Input
												name="confirmation"
												autoComplete="off"
												spellCheck={false}
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(e) => field.handleChange(e.target.value)}
												disabled={working}
											/>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null}
						{error ? (
							<p role="alert" className="text-sm text-destructive">
								{error}
							</p>
						) : null}
					</ActionPanelBody>
					<ActionPanelFooter>
						<Button
							type="button"
							variant="outline"
							disabled={working}
							onClick={() => {
								if (!client.getQueryData(reservationKey)) {
									arrival.current = {};
									setMode(null);
									opener.current?.focus();
								}
							}}
						>
							{labels.cancel}
						</Button>
						<form.Subscribe selector={(s) => s.values.confirmation}>
							{(confirmation) => (
								<Button
									type="submit"
									disabled={working || (highRisk && confirmation !== labels.confirmationText)}
								>
									{working
										? t("common.saving", "Saving…")
										: mode === "reset"
											? labels.reset
											: labels.save}
								</Button>
							)}
						</form.Subscribe>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
