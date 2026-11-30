"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	getSevereDisabilityLeaveDifferences,
	reviewSevereDisabilityLeaveDifference,
} from "@/app/[locale]/(app)/settings/vacation/severe-disability-actions";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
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
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import type { SevereDisabilityNotRestoredReason } from "@/db/schema/severe-disability";
import type {
	SevereDisabilityLeaveDifferenceView,
	SevereDisabilityLeaveReviewRefusalCode,
} from "@/lib/absences/severe-disability/types";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";
import { runWithBusyState } from "../run-with-busy-state";

const REVIEW_REFUSALS = {
	not_allowed: [
		"settings.vacation.severeDisabilityReview.notAllowed",
		"You do not have the permission to review this difference.",
	],
	not_found: [
		"settings.vacation.severeDisabilityReview.notFound",
		"This difference is no longer pending.",
	],
	difference_changed: [
		"settings.vacation.severeDisabilityReview.differenceChanged",
		"The difference changed since you opened it. Reload and review it again.",
	],
	already_reviewed: [
		"settings.vacation.severeDisabilityReview.alreadyReviewed",
		"This difference has already been decided.",
	],
	reason_required: [
		"settings.vacation.severeDisabilityReview.reasonRequired",
		"Choose why no restoration is made.",
	],
} satisfies RefusalMessages<SevereDisabilityLeaveReviewRefusalCode>;

type Decision = "restored" | "not_restored";

/** The fixed, non-medical reasons for not restoring a difference; never free text. */
const NOT_RESTORED_REASONS = {
	granted_outside_z8: [
		"settings.vacation.severeDisabilityReview.reasons.grantedOutsideZ8",
		"Already granted or compensated outside Z8",
	],
	status_not_confirmed: [
		"settings.vacation.severeDisabilityReview.reasons.statusNotConfirmed",
		"Status not confirmed for this period",
	],
	earlier_entry_corrected: [
		"settings.vacation.severeDisabilityReview.reasons.earlierEntryCorrected",
		"Correction of an earlier entry",
	],
} as const satisfies Record<SevereDisabilityNotRestoredReason, readonly [string, string]>;

/**
 * Historical differences of the additional leave for severe disability in committed leave years
 * (#2141): a status recognised after a year's carryover was committed never rewrites that year;
 * the extra days wait here, neither outstanding nor spendable, until HR restores them once or
 * documents why not. Only holders of the severe disability permission get data; hidden when there
 * is nothing to show.
 */
export function SevereDisabilityLeaveDifferences({
	employeeId,
	onDecided,
}: {
	employeeId: string;
	onDecided?: () => void;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = queryKeys.vacationLeave.severeDisabilityDifferences(employeeId);
	const [reviewing, setReviewing] = useState<SevereDisabilityLeaveDifferenceView | null>(null);
	const { data, isError, isFetching, refetch } = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await getSevereDisabilityLeaveDifferences(employeeId);
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});

	if (isError)
		return (
			<SettingsLoadError
				message={t(
					"settings.vacation.severeDisabilityReview.loadFailed",
					"The differences in closed leave years could not be loaded.",
				)}
				onRetry={() => void refetch()}
				isRetrying={isFetching}
			/>
		);
	if (!data?.length) return null;

	const days = (value: number) =>
		t(
			"settings.vacation.severeDisabilityReview.days",
			"{days, plural, one {# day} other {# days}}",
			{ days: value },
		);

	return (
		<section className="space-y-3">
			<div className="space-y-1">
				<h3 className="text-sm font-medium">
					{t(
						"settings.vacation.severeDisabilityReview.title",
						"Additional leave in closed leave years",
					)}
				</h3>
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.vacation.severeDisabilityReview.description",
						"The status now covers leave years whose carryover was already committed. Those years stay as committed; the extra days can be neither requested nor carried over until you decide. Restore them once to their leave year, or document why not.",
					)}
				</p>
			</div>
			<ul className="divide-y rounded-md border">
				{data.map((difference) => (
					<li
						key={`${difference.earningYear}:${difference.committedDays}:${difference.review?.id ?? "pending"}`}
						className="flex flex-wrap items-center justify-between gap-2 p-3"
					>
						<div className="space-y-1 text-sm">
							<p className="font-medium">
								{t(
									"settings.vacation.severeDisabilityReview.row",
									"{year}: {days} beyond the {committed} committed",
									{
										year: difference.earningYear,
										days: days(difference.differenceDays),
										committed: days(difference.committedDays),
									},
								)}
							</p>
							{difference.review ? (
								<div className="space-y-1">
									<Badge variant="secondary">
										{difference.review.decision === "restored"
											? t(
													"settings.vacation.severeDisabilityReview.restoredStatus",
													"Restored to {earningYear}, requestable in {year}",
													{
														earningYear: difference.earningYear,
														year: difference.review.restoredIntoYear ?? "",
													},
												)
											: t(
													"settings.vacation.severeDisabilityReview.notRestoredStatus",
													"Not restored",
												)}
									</Badge>
									{difference.review.reasonCode ? (
										<p className="text-xs text-muted-foreground">
											{t(
												NOT_RESTORED_REASONS[difference.review.reasonCode][0],
												NOT_RESTORED_REASONS[difference.review.reasonCode][1],
											)}
										</p>
									) : null}
								</div>
							) : (
								<Badge
									variant="outline"
									className="border-amber-500/50 text-amber-700 dark:text-amber-400"
								>
									{t("settings.vacation.severeDisabilityReview.pending", "Pending review")}
								</Badge>
							)}
						</div>
						{difference.review ? null : (
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={() => setReviewing(difference)}
							>
								{t("settings.vacation.severeDisabilityReview.review", "Review")}
							</Button>
						)}
					</li>
				))}
			</ul>
			{reviewing ? (
				<DecisionPanel
					difference={reviewing}
					days={days(reviewing.differenceDays)}
					onOpenChange={(open) => {
						if (!open) setReviewing(null);
					}}
					onDecided={() => {
						void queryClient.invalidateQueries({ queryKey });
						onDecided?.();
					}}
				/>
			) : null}
		</section>
	);
}

function DecisionPanel({
	difference,
	days,
	onOpenChange,
	onDecided,
}: {
	difference: SevereDisabilityLeaveDifferenceView;
	days: string;
	onOpenChange: (open: boolean) => void;
	onDecided: () => void;
}) {
	const { t } = useTranslate();
	const [loading, setLoading] = useState(false);
	const form = useForm({
		defaultValues: {
			decision: "restored" as Decision,
			reasonCode: "" as SevereDisabilityNotRestoredReason | "",
		},
		onSubmit: async ({ value }) => {
			await runWithBusyState(setLoading, async () => {
				const result = await reviewSevereDisabilityLeaveDifference({
					employeeId: difference.employeeId,
					earningYear: difference.earningYear,
					baselineDays: difference.committedDays,
					derivedDays: difference.derivedDays,
					decision: value.decision,
					reasonCode: value.decision === "not_restored" ? value.reasonCode || null : null,
				});
				if (result.success) {
					toast.success(
						value.decision === "restored"
							? t(
									"settings.vacation.severeDisabilityReview.restored",
									"Days restored to their leave year",
								)
							: t("settings.vacation.severeDisabilityReview.recorded", "Decision recorded"),
					);
					onDecided();
					onOpenChange(false);
				} else {
					toast.error(
						actionErrorMessage(t, result, REVIEW_REFUSALS, [
							"settings.vacation.severeDisabilityReview.saveFailed",
							"Failed to record the decision",
						]),
					);
					if (
						result.refusal === "already_reviewed" ||
						result.refusal === "not_found" ||
						result.refusal === "difference_changed"
					) {
						// The difference this panel shows is gone or decided: reload and close.
						onDecided();
						onOpenChange(false);
					}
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
						{t(
							"settings.vacation.severeDisabilityReview.panelTitle",
							"{days} of additional leave for {earningYear}",
							{ days, earningYear: difference.earningYear },
						)}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.severeDisabilityReview.panelDescription",
							"The leave year was committed before the status was recorded for it. You decide once.",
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
										<RadioGroupItem value="restored" id="severeDisabilityRestore" />
										<div className="space-y-1">
											<Label htmlFor="severeDisabilityRestore">
												{t(
													"settings.vacation.severeDisabilityReview.restoreOption",
													"Restore the days to their leave year",
												)}
											</Label>
											<p className="text-sm text-muted-foreground">
												{t(
													"settings.vacation.severeDisabilityReview.restoreHelp",
													"The employee can request them at once. They keep their leave year and statutory protection and never expire automatically.",
												)}
											</p>
										</div>
									</div>
									<div className="flex items-start gap-3 rounded-lg border p-4">
										<RadioGroupItem value="not_restored" id="severeDisabilityNotRestored" />
										<div className="space-y-1">
											<Label htmlFor="severeDisabilityNotRestored">
												{t(
													"settings.vacation.severeDisabilityReview.notRestoredOption",
													"Do not restore",
												)}
											</Label>
											<p className="text-sm text-muted-foreground">
												{t(
													"settings.vacation.severeDisabilityReview.notRestoredHelp",
													"Choose the reason. Do not enter any health details anywhere.",
												)}
											</p>
										</div>
									</div>
								</RadioGroup>
							)}
						</form.Field>
						{decision === "not_restored" ? (
							<form.Field
								name="reasonCode"
								validators={{
									onSubmit: ({ value, fieldApi }) =>
										fieldApi.form.getFieldValue("decision") === "not_restored" && !value
											? t(
													"settings.vacation.severeDisabilityReview.reasonRequired",
													"Choose why no restoration is made.",
												)
											: undefined,
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel hasError={field.state.meta.errors.length > 0}>
											{t(
												"settings.vacation.severeDisabilityReview.whyNot",
												"Why no restoration is made",
											)}
										</TFormLabel>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<RadioGroup
												value={field.state.value}
												onValueChange={(value) =>
													field.handleChange(value as SevereDisabilityNotRestoredReason)
												}
												className="space-y-2"
											>
												{(
													Object.keys(NOT_RESTORED_REASONS) as SevereDisabilityNotRestoredReason[]
												).map((code) => (
													<div key={code} className="flex items-center gap-3">
														<RadioGroupItem value={code} id={`severeDisabilityReason-${code}`} />
														<Label htmlFor={`severeDisabilityReason-${code}`}>
															{t(NOT_RESTORED_REASONS[code][0], NOT_RESTORED_REASONS[code][1])}
														</Label>
													</div>
												))}
											</RadioGroup>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null}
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
							{t("settings.vacation.severeDisabilityReview.submit", "Record decision")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
