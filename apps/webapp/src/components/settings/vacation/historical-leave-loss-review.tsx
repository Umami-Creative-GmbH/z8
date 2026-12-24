"use client";

import { IconHistory, IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	listHistoricalLeaveLosses,
	reviewHistoricalLeaveLoss,
} from "@/app/[locale]/(app)/settings/vacation/leave-loss-review-actions";
import { useAppLocale } from "@/components/providers/app-locale-provider";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Badge } from "@/components/ui/badge";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import type {
	HistoricalLeaveLoss,
	HistoricalLeaveLossRefusalCode,
} from "@/lib/absences/historical-leave-loss";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query";
import { Link } from "@/navigation";
import { runWithBusyState } from "../run-with-busy-state";

const REVIEW_REFUSALS = {
	already_reviewed: [
		"settings.vacation.leaveLossReview.alreadyReviewed",
		"This loss has already been reviewed.",
	],
	loss_not_found: [
		"settings.vacation.leaveLossReview.notFound",
		"This loss is no longer listed for review.",
	],
	loss_changed: [
		"settings.vacation.leaveLossReview.lossChanged",
		"The days of this loss changed since you opened it. Review it again.",
	],
	reason_required: [
		"settings.vacation.leaveLossReview.reasonRequired",
		"Document why the expiry stands.",
	],
} satisfies RefusalMessages<HistoricalLeaveLossRefusalCode>;

type Decision = "restored" | "expiry_stands";

/**
 * Identifiable leave lost before its earning policy was classified (#2087): HR restores the days
 * to their leave year, which makes them requestable at once, or documents why the expiry stands.
 * Hidden when there is nothing to review.
 */
export function HistoricalLeaveLossReview({ organizationId }: { organizationId: string }) {
	const { t } = useTranslate();
	const locale = useAppLocale();
	const queryClient = useQueryClient();
	const [reviewing, setReviewing] = useState<HistoricalLeaveLoss | null>(null);
	const queryKey = queryKeys.vacationPolicies.historicalLeaveLosses(organizationId);
	const {
		data: losses,
		isError,
		isFetching,
		refetch,
	} = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await listHistoricalLeaveLosses();
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});

	if (isError)
		return (
			<div className="max-w-xl">
				<SettingsLoadError
					message={t(
						"settings.vacation.leaveLossReview.loadFailed",
						"Historical leave losses could not be loaded.",
					)}
					onRetry={() => void refetch()}
					isRetrying={isFetching}
				/>
			</div>
		);
	if (!losses?.length) return null;

	const days = (value: number) =>
		t("settings.vacation.leaveLossReview.days", "{days, plural, one {# day} other {# days}}", {
			days: value,
		});

	const reasonText = (loss: HistoricalLeaveLoss) => {
		if (loss.reason === "expired") {
			if (!loss.lostAt || !loss.timezone)
				return t("settings.vacation.leaveLossReview.reasonExpiredUndated", "Expired");
			const date = instantFromDate(new Date(loss.lostAt))
				.toZonedDateTimeISO(loss.timezone)
				.toPlainDate();
			return t("settings.vacation.leaveLossReview.reasonExpired", "Expired after {date}", {
				date: formatPlainDate(date, locale, "dateMedium"),
			});
		}
		if (loss.reason === "carryover_not_allowed")
			return t(
				"settings.vacation.leaveLossReview.reasonNotAllowed",
				"Not carried over at year-end: the policy did not allow carryover",
			);
		return loss.maxCarryoverDays === null
			? t(
					"settings.vacation.leaveLossReview.reasonCappedUnknown",
					"Not carried over at year-end: above the carryover cap",
				)
			: t(
					"settings.vacation.leaveLossReview.reasonCapped",
					"Not carried over at year-end: above the carryover cap of {cap, plural, one {# day} other {# days}}",
					{ cap: loss.maxCarryoverDays },
				);
	};

	const status = (loss: HistoricalLeaveLoss) => {
		if (!loss.review)
			return (
				<Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-400">
					{t("settings.vacation.leaveLossReview.open", "Needs review")}
				</Badge>
			);
		return (
			<div className="space-y-1">
				<Badge variant="secondary">
					{loss.review.decision === "restored"
						? t(
								"settings.vacation.leaveLossReview.restoredStatus",
								"Restored to {earningYear}, requestable in {year}",
								{ earningYear: loss.earningYear, year: loss.review.restoredIntoYear ?? "" },
							)
						: t("settings.vacation.leaveLossReview.standsStatus", "Expiry stands")}
				</Badge>
				{loss.review.reason ? (
					<p className="text-xs text-muted-foreground">{loss.review.reason}</p>
				) : null}
			</div>
		);
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconHistory aria-hidden="true" className="size-5" />
					{t("settings.vacation.leaveLossReview.title", "Historical leave losses")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.vacation.leaveLossReview.description",
						"Unused vacation that expired or was not carried over before its vacation policy's leave-expiry rules were designated. Restore the days to their leave year or document why the expiry stands. Restored days can be requested at once; days still outstanding stay requestable during the review.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<Table mobileLayout="stacked">
					<TableHeader>
						<TableRow>
							<TableHead>{t("settings.vacation.leaveLossReview.employee", "Employee")}</TableHead>
							<TableHead>
								{t("settings.vacation.leaveLossReview.leaveYear", "Leave year")}
							</TableHead>
							<TableHead className="text-right">
								{t("settings.vacation.leaveLossReview.lostDays", "Days")}
							</TableHead>
							<TableHead>{t("settings.vacation.leaveLossReview.reason", "Reason")}</TableHead>
							<TableHead>{t("settings.vacation.leaveLossReview.status", "Decision")}</TableHead>
							<TableHead>
								<span className="sr-only">
									{t("settings.vacation.leaveLossReview.actions", "Actions")}
								</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{losses.map((loss) => (
							<TableRow key={loss.lossKey}>
								<TableCell>
									<Link
										href={`/settings/vacation/employees/${loss.employeeId}`}
										className="font-medium underline-offset-4 hover:underline"
									>
										{loss.employeeName}
									</Link>
								</TableCell>
								<TableCell>
									<div className="tabular-nums">{loss.earningYear}</div>
									{loss.earningPolicyName ? (
										<div className="text-xs text-muted-foreground">{loss.earningPolicyName}</div>
									) : null}
								</TableCell>
								<TableCell className="text-right tabular-nums">{days(loss.days)}</TableCell>
								<TableCell>{reasonText(loss)}</TableCell>
								<TableCell>{status(loss)}</TableCell>
								<TableCell className="text-right">
									{loss.review ? null : (
										<Button type="button" variant="outline" onClick={() => setReviewing(loss)}>
											{t("settings.vacation.leaveLossReview.review", "Review")}
										</Button>
									)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</CardContent>
			{reviewing ? (
				<LeaveLossDecisionPanel
					loss={reviewing}
					days={days(reviewing.days)}
					onOpenChange={(open) => {
						if (!open) setReviewing(null);
					}}
					onDecided={() => {
						void queryClient.invalidateQueries({ queryKey });
					}}
				/>
			) : null}
		</Card>
	);
}

function LeaveLossDecisionPanel({
	loss,
	days,
	onOpenChange,
	onDecided,
}: {
	loss: HistoricalLeaveLoss;
	days: string;
	onOpenChange: (open: boolean) => void;
	onDecided: () => void;
}) {
	const { t } = useTranslate();
	const [loading, setLoading] = useState(false);
	const form = useForm({
		defaultValues: { decision: "restored" as Decision, reason: "" },
		onSubmit: async ({ value }) => {
			await runWithBusyState(setLoading, async () => {
				const result = await reviewHistoricalLeaveLoss({
					lossKey: loss.lossKey,
					lostDays: loss.days,
					decision: value.decision,
					reason: value.reason.trim() || null,
				});
				if (result.success) {
					toast.success(
						value.decision === "restored"
							? t("settings.vacation.leaveLossReview.restored", "Days restored to their leave year")
							: t("settings.vacation.leaveLossReview.stands", "Decision recorded"),
					);
					onDecided();
					onOpenChange(false);
				} else {
					toast.error(
						actionErrorMessage(t, result, REVIEW_REFUSALS, [
							"settings.vacation.leaveLossReview.saveFailed",
							"Failed to record the decision",
						]),
					);
					if (
						result.refusal === "already_reviewed" ||
						result.refusal === "loss_not_found" ||
						result.refusal === "loss_changed"
					)
						onDecided();
				}
			});
		},
	});
	const decision = useStore(form.store, (state) => state.values.decision);

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.vacation.leaveLossReview.panelTitle", "{name}: {days} of {earningYear}", {
							name: loss.employeeName,
							days,
							earningYear: loss.earningYear,
						})}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.leaveLossReview.panelDescription",
							"These days were lost before the vacation policy they were earned under had designated leave-expiry rules. You decide once.",
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						void form.handleSubmit();
					}}
					className="flex min-h-0 flex-1 flex-col"
				>
					<ActionPanelBody className="space-y-6">
						<form.Field name="decision">
							{(field) => (
								<RadioGroup
									value={field.state.value}
									onValueChange={(value) => field.handleChange(value as Decision)}
									className="space-y-3"
								>
									<div className="flex items-start gap-3 rounded-lg border p-4">
										<RadioGroupItem value="restored" id="leaveLossRestore" />
										<div className="space-y-1">
											<Label htmlFor="leaveLossRestore">
												{t(
													"settings.vacation.leaveLossReview.restoreOption",
													"Restore the days to their leave year",
												)}
											</Label>
											<p className="text-sm text-muted-foreground">
												{t(
													"settings.vacation.leaveLossReview.restoreHelp",
													"The employee can request them at once. They keep their leave year and vacation policy.",
												)}
											</p>
										</div>
									</div>
									<div className="flex items-start gap-3 rounded-lg border p-4">
										<RadioGroupItem value="expiry_stands" id="leaveLossStands" />
										<div className="space-y-1">
											<Label htmlFor="leaveLossStands">
												{t("settings.vacation.leaveLossReview.standsOption", "The expiry stands")}
											</Label>
											<p className="text-sm text-muted-foreground">
												{t(
													"settings.vacation.leaveLossReview.standsHelp",
													"Document why, for example when the employee was asked in time to take the days and warned that they would lapse.",
												)}
											</p>
										</div>
									</div>
								</RadioGroup>
							)}
						</form.Field>
						<form.Field
							name="reason"
							validators={{
								onSubmit: ({ value, fieldApi }) =>
									fieldApi.form.getFieldValue("decision") === "expiry_stands" && !value.trim()
										? t(
												"settings.vacation.leaveLossReview.reasonRequired",
												"Document why the expiry stands.",
											)
										: undefined,
							}}
						>
							{(field) => (
								<TFormItem>
									<TFormLabel hasError={field.state.meta.errors.length > 0}>
										{decision === "expiry_stands"
											? t("settings.vacation.leaveLossReview.whyStands", "Why the expiry stands")
											: t("settings.vacation.leaveLossReview.note", "Note (optional)")}
									</TFormLabel>
									<TFormControl hasError={field.state.meta.errors.length > 0}>
										<Textarea
											value={field.state.value}
											onChange={(event) => field.handleChange(event.target.value)}
											onBlur={field.handleBlur}
										/>
									</TFormControl>
									<TFormMessage field={field} />
								</TFormItem>
							)}
						</form.Field>
					</ActionPanelBody>
					<ActionPanelFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => onOpenChange(false)}
							disabled={loading}
						>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={loading}>
							{loading && <IconLoader2 className="mr-2 size-4 animate-spin" />}
							{t("settings.vacation.leaveLossReview.submit", "Record decision")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
