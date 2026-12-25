"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { type ReactNode, useId } from "react";
import { toast } from "sonner";
import type {
	NotificationChannelConfig,
	NotificationChannelSettingsFormValues,
} from "@/app/[locale]/(app)/settings/notification-channels/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TimeInput } from "@/components/ui/time-input";
import { TimezonePicker } from "@/components/settings/timezone-picker";
import type { ServerActionResult } from "@/lib/effect/result";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";

interface NotificationChannelSettingsProps {
	channelName: string;
	/** Omit when the surrounding page already shows the channel description. */
	description?: string;
	config: NotificationChannelConfig | null;
	updateAction: (
		settings: NotificationChannelSettingsFormValues,
	) => Promise<ServerActionResult<undefined>>;
	/**
	 * How to connect the channel, shown while it is not connected: a connect
	 * button or setup instructions. The page decides who may see it.
	 */
	connectAction?: ReactNode;
	/**
	 * Controls shown while the channel is connected, such as endpoint details
	 * or a disconnect button. The page decides who may see it.
	 */
	connectedAction?: ReactNode;
}

function needsConnection(config: NotificationChannelConfig | null): boolean {
	return !config || config.setupStatus === "disconnected";
}

const fallbackSettings: NotificationChannelSettingsFormValues = {
	enableApprovals: false,
	enableCommands: false,
	enableDailyDigest: false,
	enableEscalations: false,
	digestTime: "09:00",
	digestTimezone: "Europe/Berlin",
	escalationTimeoutHours: 24,
};

type NotificationTranslate = ReturnType<typeof useTranslate>["t"];

function ChannelSummaryCard({
	channelName,
	description,
	config,
	isActive,
	statusLabel,
	connectAction,
	connectedAction,
	t,
}: {
	channelName: string;
	description?: string;
	config: NotificationChannelConfig | null;
	isActive: boolean;
	statusLabel: string;
	connectAction?: ReactNode;
	connectedAction?: ReactNode;
	t: NotificationTranslate;
}) {
	const disconnected = needsConnection(config);

	return (
		<Card layout="split">
			<CardHeader>
				<div className="flex flex-col gap-3 @xl/main:flex-row @xl/main:items-start @xl/main:justify-between @5xl/main:flex-col">
					<div className="min-w-0 space-y-1">
						<CardTitle>{channelName}</CardTitle>
						{description ? <CardDescription>{description}</CardDescription> : null}
					</div>
					<Badge variant={isActive ? "default" : "secondary"}>{statusLabel}</Badge>
				</div>
			</CardHeader>
			<CardContent className="space-y-2">
				<p className="break-words text-sm font-medium">
					{!disconnected && config?.displayName
						? config.displayName
						: t("settings.notifications.notConnected", "{channelName} is not connected", {
								channelName,
							})}
				</p>
				<p className="text-sm text-muted-foreground">
					{!disconnected
						? t(
								"settings.notifications.manageEnabledFeatures",
								"Manage which notification features are enabled for this integration.",
							)
						: t(
								"settings.notifications.connectBeforeChanging",
								"Connect or configure this integration before changing notification settings.",
							)}
				</p>
				{connectAction && disconnected ? <div className="pt-2">{connectAction}</div> : null}
				{connectedAction && !disconnected ? <div className="pt-2">{connectedAction}</div> : null}
			</CardContent>
		</Card>
	);
}

function FeatureToggleRow({
	id,
	label,
	description,
	children,
}: {
	id: string;
	label: string;
	description: string;
	children: ReactNode;
}) {
	const descriptionId = `${id}-description`;

	return (
		<div className="flex min-w-0 items-center justify-between gap-4">
			<div className="min-w-0 space-y-1">
				<Label htmlFor={id} className="text-sm font-medium">
					{label}
				</Label>
				<p id={descriptionId} className="break-words text-sm text-muted-foreground">
					{description}
				</p>
			</div>
			{children}
		</div>
	);
}

function useNotificationChannelForm({
	channelName,
	config,
	updateAction,
}: NotificationChannelSettingsProps) {
	const { t } = useTranslate();
	const isActive = config?.setupStatus === "active";
	const statusLabel = config
		? getSetupStatusLabel(config.setupStatus, t)
		: t("settings.notifications.status.notConfigured", "Not configured");
	const controlsDisabled = needsConnection(config);
	const router = useRouter();

	const updateMutation = useMutation({
		mutationFn: (settings: NotificationChannelSettingsFormValues) => updateAction(settings),
		onSuccess: (result) => {
			if (result.success) {
				toast.success(
					t("settings.notifications.saved", "{channelName} notification settings saved", {
						channelName,
					}),
				);
				router.refresh();
				return;
			}

			toast.error(
				actionErrorMessage(t, result, {}, (translate) =>
					translate(
						"settings.notifications.saveFailed",
						"Failed to save {channelName} notification settings",
						{ channelName },
					),
				),
			);
		},
		onError: () => {
			toast.error(
				t(
					"settings.notifications.saveFailed",
					"Failed to save {channelName} notification settings",
					{ channelName },
				),
			);
		},
	});

	const form = useForm({
		defaultValues: (config ?? fallbackSettings) satisfies NotificationChannelSettingsFormValues,
		onSubmit: async ({ value, formApi }) => {
			if (!config) {
				return;
			}

			const result = await updateMutation.mutateAsync(value).catch(() => null);
			if (result?.success) formApi.reset(value);
		},
	});

	const isDirty = useStore(form.store, (state) => state.isDirty);
	const isSubmitting = updateMutation.isPending;
	const disableForm = controlsDisabled || isSubmitting;
	return {
		t,
		isActive,
		statusLabel,
		form,
		isDirty,
		isSubmitting,
		disableForm,
	};
}

export function NotificationChannelSettings(props: NotificationChannelSettingsProps) {
	const { channelName, description, config, connectAction, connectedAction } = props;
	const { t, isActive, statusLabel, form, isDirty, isSubmitting, disableForm } =
		useNotificationChannelForm(props);
	const fieldPrefix = useId();
	const enableApprovalsId = `${fieldPrefix}-enableApprovals`;
	const enableCommandsId = `${fieldPrefix}-enableCommands`;
	const enableDailyDigestId = `${fieldPrefix}-enableDailyDigest`;
	const digestTimeId = `${fieldPrefix}-digestTime`;
	const digestTimezoneId = `${fieldPrefix}-digestTimezone`;
	const enableEscalationsId = `${fieldPrefix}-enableEscalations`;
	const escalationTimeoutHoursId = `${fieldPrefix}-escalationTimeoutHours`;
	const escalationTimeoutErrorId = `${fieldPrefix}-escalationTimeoutHours-error`;

	return (
		<div className="min-w-0 space-y-6">
			<ChannelSummaryCard
				channelName={channelName}
				description={description}
				config={config}
				isActive={isActive}
				statusLabel={statusLabel}
				connectAction={connectAction}
				connectedAction={connectedAction}
				t={t}
			/>

			<Card layout="split">
				<CardHeader>
					<CardTitle>{t("settings.notifications.featureSettings", "Feature Settings")}</CardTitle>
					<CardDescription>
						{t(
							"settings.notifications.featureSettingsDescription",
							"Choose which organization notifications and commands are available through this channel.",
						)}
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						className="space-y-5"
						onSubmit={(event) => {
							event.preventDefault();
							form.handleSubmit();
						}}
					>
						<FeatureToggleRow
							id={enableApprovalsId}
							label={t("settings.notifications.approvals", "Approval notifications")}
							description={t(
								"settings.notifications.approvalsDescription",
								"Send approval requests and approval status updates.",
							)}
						>
							<form.Field name="enableApprovals">
								{(field) => (
									<Switch
										id={enableApprovalsId}
										checked={field.state.value}
										onCheckedChange={field.handleChange}
										disabled={disableForm}
										aria-describedby={`${enableApprovalsId}-description`}
										className="shrink-0"
									/>
								)}
							</form.Field>
						</FeatureToggleRow>

						<div className="h-px bg-border" />

						<FeatureToggleRow
							id={enableCommandsId}
							label={t("settings.notifications.commands", "Commands")}
							description={t(
								"settings.notifications.commandsDescription",
								"Allow supported workplace commands from this channel.",
							)}
						>
							<form.Field name="enableCommands">
								{(field) => (
									<Switch
										id={enableCommandsId}
										checked={field.state.value}
										onCheckedChange={field.handleChange}
										disabled={disableForm}
										aria-describedby={`${enableCommandsId}-description`}
										className="shrink-0"
									/>
								)}
							</form.Field>
						</FeatureToggleRow>

						<div className="h-px bg-border" />

						<div className="space-y-3">
							<FeatureToggleRow
								id={enableDailyDigestId}
								label={t("settings.notifications.dailyDigest", "Daily digest")}
								description={t(
									"settings.notifications.dailyDigestDescription",
									"Send a daily summary of absences, schedules, and pending work.",
								)}
							>
								<form.Field name="enableDailyDigest">
									{(field) => (
										<Switch
											id={enableDailyDigestId}
											checked={field.state.value}
											onCheckedChange={field.handleChange}
											disabled={disableForm}
											aria-describedby={`${enableDailyDigestId}-description`}
											className="shrink-0"
										/>
									)}
								</form.Field>
							</FeatureToggleRow>

							<div className="grid gap-3 rounded-lg border bg-muted/30 p-3 @xl/main:grid-cols-2">
								<form.Field name="digestTime">
									{(field) => (
										<div className="space-y-2">
											<Label htmlFor={digestTimeId}>
												{t("settings.notifications.digestTime", "Digest time")}
											</Label>
											<TimeInput
												id={digestTimeId}
												name="digestTime"
												value={field.state.value}
												onChange={(event) => field.handleChange(event.target.value)}
												disabled={disableForm}
												autoComplete="off"
											/>
										</div>
									)}
								</form.Field>
								<form.Field name="digestTimezone">
									{(field) => (
										<div className="space-y-2">
											<Label htmlFor={digestTimezoneId}>
												{t("settings.notifications.timezone", "Timezone")}
											</Label>
											<TimezonePicker
												id={digestTimezoneId}
												value={field.state.value}
												onChange={field.handleChange}
												disabled={disableForm}
											/>
										</div>
									)}
								</form.Field>
							</div>
						</div>

						<div className="h-px bg-border" />

						<div className="space-y-3">
							<FeatureToggleRow
								id={enableEscalationsId}
								label={t("settings.notifications.escalations", "Escalations")}
								description={t(
									"settings.notifications.escalationsDescription",
									"Escalate unanswered approval requests after the configured timeout.",
								)}
							>
								<form.Field name="enableEscalations">
									{(field) => (
										<Switch
											id={enableEscalationsId}
											checked={field.state.value}
											onCheckedChange={field.handleChange}
											disabled={disableForm}
											aria-describedby={`${enableEscalationsId}-description`}
											className="shrink-0"
										/>
									)}
								</form.Field>
							</FeatureToggleRow>

							<form.Field
								name="escalationTimeoutHours"
								validators={{
									onChange: ({ value }) =>
										Number.isInteger(value) && value >= 1 && value <= 168
											? undefined
											: t(
													"settings.notifications.timeoutInvalid",
													"Enter a whole number of hours from 1 to 168.",
												),
								}}
							>
								{(field) => {
									const hasError = field.state.meta.errors.length > 0;
									return (
										<div className="space-y-2">
											<div className="flex max-w-xs items-center gap-3 rounded-lg border bg-muted/30 p-3">
												<Label htmlFor={escalationTimeoutHoursId} className="shrink-0">
													{t("settings.notifications.timeout", "Timeout")}
												</Label>
												<Input
													id={escalationTimeoutHoursId}
													name="escalationTimeoutHours"
													type="number"
													inputMode="numeric"
													min={1}
													max={168}
													step={1}
													value={Number.isNaN(field.state.value) ? "" : field.state.value}
													onChange={(event) => field.handleChange(event.target.valueAsNumber)}
													onBlur={field.handleBlur}
													disabled={disableForm}
													autoComplete="off"
													aria-invalid={hasError}
													aria-describedby={hasError ? escalationTimeoutErrorId : undefined}
													className="w-24 tabular-nums"
												/>
												<span className="text-sm text-muted-foreground">
													{t("settings.notifications.hours", "hours")}
												</span>
											</div>
											{hasError ? (
												<p
													id={escalationTimeoutErrorId}
													className="text-sm text-destructive"
													role="alert"
												>
													{field.state.meta.errors.join(" ")}
												</p>
											) : null}
										</div>
									);
								}}
							</form.Field>
						</div>

						<div className="flex justify-end pt-2">
							<Button type="submit" disabled={disableForm || !isDirty}>
								{isSubmitting && (
									<IconLoader2
										className="mr-2 size-4 motion-safe:animate-spin"
										aria-hidden="true"
									/>
								)}
								{t("settings.notifications.saveSettings", "Save Settings")}
							</Button>
						</div>
					</form>
				</CardContent>
			</Card>
		</div>
	);
}

function getSetupStatusLabel(setupStatus: string, t: ReturnType<typeof useTranslate>["t"]): string {
	switch (setupStatus) {
		case "active":
			return t("settings.notifications.status.active", "Active");
		case "pending":
			return t("settings.notifications.status.pending", "Pending");
		case "configured":
			return t("settings.notifications.status.configured", "Configured");
		case "error":
			return t("settings.notifications.status.error", "Error");
		case "disconnected":
			return t("settings.notifications.status.disconnected", "Disconnected");
		case "disabled":
			return t("settings.notifications.status.disabled", "Disabled");
		default:
			return t("settings.notifications.status.unknown", "Unknown status");
	}
}
