"use client";

import { IconLoader2, IconStethoscope } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { queryKeys } from "@/lib/query/keys";
import { useState } from "react";
import { toast } from "sonner";
import {
	getEmployeeIncapacityReviews,
	recordContinuousIncapacityReview,
} from "@/app/[locale]/(app)/settings/vacation/incapacity-review-actions";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import type { ContinuousIncapacityFinding } from "@/db/schema/vacation-leave-incapacity";
import { useDisplayContext } from "@/hooks/use-display-context";
import type {
	ContinuousIncapacityLeaveYear,
	ContinuousIncapacityRefusalCode,
} from "@/lib/absences/continuous-incapacity-store";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";

const INCAPACITY_REFUSALS = {
	employee_not_found: ["settings.vacation.incapacity.employeeNotFound", "Employee not found."],
	basis_required: [
		"settings.vacation.incapacity.basisRequired",
		"Record the evidence the finding relies on.",
	],
	leave_year_not_ended: [
		"settings.vacation.incapacity.leaveYearNotEnded",
		"Only an ended leave year can be reviewed.",
	],
	confirmation_incomplete: [
		"settings.vacation.incapacity.confirmationIncomplete",
		"Confirm the incapacity lasted throughout the leave year and through the deadline.",
	],
	deadline_not_passed: [
		"settings.vacation.incapacity.deadlineNotPassed",
		"Continuous incapacity through the deadline can only be confirmed after it has passed.",
	],
	already_confirmed: [
		"settings.vacation.incapacity.alreadyConfirmed",
		"Continuous incapacity for this leave year is already confirmed.",
	],
	deadline_year_ended: [
		"settings.vacation.incapacity.deadlineYearEnded",
		"The year of the 15-month deadline has ended and its days were carried on. Confirm continuous incapacity before that year-end.",
	],
} satisfies RefusalMessages<ContinuousIncapacityRefusalCode>;

/**
 * The German 15-month rule for one employee (#2085): each leave year with German-protected leave,
 * its deadline 15 months after the year ended, and HR's findings. Only a confirmed continuous
 * incapacity lets the year's unused days lapse after that deadline; hidden when there is nothing
 * to review.
 */
export function EmployeeIncapacityReviewsCard({
	employeeId,
	onRecorded,
}: {
	employeeId: string;
	onRecorded?: () => void;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const queryClient = useQueryClient();
	const queryKey = queryKeys.vacationLeave.incapacityReviews(employeeId);
	const { data, isError, isFetching, refetch } = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await getEmployeeIncapacityReviews(employeeId);
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});
	const [reviewing, setReviewing] = useState<ContinuousIncapacityLeaveYear | null>(null);

	if (isError)
		return (
			<div className="max-w-xl">
				<SettingsLoadError
					message={t(
						"settings.vacation.incapacity.loadFailed",
						"Continuous incapacity reviews could not be loaded.",
					)}
					onRetry={() => void refetch()}
					isRetrying={isFetching}
				/>
			</div>
		);
	if (!data?.leaveYears.length) return null;
	const deadlineLabel = (year: ContinuousIncapacityLeaveYear) =>
		formatPlainDate(parsePlainDate(year.deadlineDate), displayContext.locale, "dateMedium");

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconStethoscope aria-hidden="true" className="size-5" />
					{t("settings.vacation.incapacity.title", "Continuous incapacity (15-month rule)")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.vacation.incapacity.description",
						"Leave earned under German rules lapses 15 months after its year ends only if you confirm the employee was unable to work throughout that year and through the deadline. Without that confirmation, after a partly worked year or with a gap in the evidence, the days stay outstanding for individual review.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="divide-y">
					{data.leaveYears.map((year) => (
						<li key={year.leaveYear} className="space-y-2 py-3 first:pt-0 last:pb-0">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="text-sm">
									<p className="font-medium tabular-nums">
										{year.outstandingDays === null
											? t("settings.vacation.incapacity.yearOnly", "Leave year {year}", {
													year: year.leaveYear,
												})
											: t(
													"settings.vacation.incapacity.yearSummary",
													"Leave year {year}: {count, plural, one {# day} other {# days}} outstanding",
													{ year: year.leaveYear, count: year.outstandingDays },
												)}
									</p>
									<p className="text-muted-foreground">
										{year.deadlinePassed
											? t(
													"settings.vacation.incapacity.deadlinePassed",
													"15-month deadline passed on {date}",
													{ date: deadlineLabel(year) },
												)
											: t(
													"settings.vacation.incapacity.deadlineUpcoming",
													"15-month deadline: {date}",
													{ date: deadlineLabel(year) },
												)}
									</p>
								</div>
								<div className="flex items-center gap-2">
									<StatusBadge status={year.status} />
									{year.status === "confirmed" ? null : (
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() => setReviewing(year)}
										>
											{t("settings.vacation.incapacity.record", "Record finding")}
										</Button>
									)}
								</div>
							</div>
							{year.reviews.length ? (
								<ul className="space-y-1 text-sm">
									{year.reviews.map((review) => (
										<li key={review.id} className="text-muted-foreground">
											<span className="font-medium text-foreground">
												{findingLabel(t, review.finding)}
											</span>
											{" · "}
											{t("settings.vacation.incapacity.reviewedBy", "{name}, {date}", {
												name: review.reviewedByName ?? "—",
												date: formatInstant(
													instantFromDate(new Date(review.reviewedAt)),
													displayContext,
													"dateMedium",
												),
											})}
											<span className="block">{review.basis}</span>
										</li>
									))}
								</ul>
							) : null}
						</li>
					))}
				</ul>
			</CardContent>
			{reviewing ? (
				<RecordIncapacityReviewPanel
					employeeId={employeeId}
					leaveYear={reviewing}
					deadline={deadlineLabel(reviewing)}
					onOpenChange={(open) => {
						if (!open) setReviewing(null);
					}}
					onRecorded={() => {
						void queryClient.invalidateQueries({ queryKey });
						onRecorded?.();
					}}
				/>
			) : null}
		</Card>
	);
}

type Translate = ReturnType<typeof useTranslate>["t"];

function findingLabel(t: Translate, finding: ContinuousIncapacityFinding) {
	switch (finding) {
		case "continuous":
			return t("settings.vacation.incapacity.findingContinuous", "Continuous incapacity confirmed");
		case "partly_worked":
			return t("settings.vacation.incapacity.findingPartlyWorked", "Worked part of the year");
		case "evidence_gap":
			return t("settings.vacation.incapacity.findingEvidenceGap", "Gap in the evidence");
	}
}

function StatusBadge({ status }: { status: ContinuousIncapacityLeaveYear["status"] }) {
	const { t } = useTranslate();
	if (status === "confirmed")
		return (
			<Badge variant="secondary">
				{t("settings.vacation.incapacity.statusConfirmed", "Lapses after the deadline")}
			</Badge>
		);
	if (status === "individual_review")
		return (
			<Badge variant="outline">
				{t("settings.vacation.incapacity.statusIndividual", "Outstanding, individual review")}
			</Badge>
		);
	return (
		<Badge variant="outline">
			{t("settings.vacation.incapacity.statusAwaiting", "Outstanding, not reviewed")}
		</Badge>
	);
}

function RecordIncapacityReviewPanel({
	employeeId,
	leaveYear,
	deadline,
	onOpenChange,
	onRecorded,
}: {
	employeeId: string;
	leaveYear: ContinuousIncapacityLeaveYear;
	deadline: string;
	onOpenChange: (open: boolean) => void;
	onRecorded: () => void;
}) {
	const { t } = useTranslate();
	const [busy, setBusy] = useState(false);
	const form = useForm({
		defaultValues: {
			finding: (leaveYear.deadlinePassed
				? "continuous"
				: "partly_worked") as ContinuousIncapacityFinding,
			incapableThroughoutLeaveYear: false,
			incapableThroughDeadline: false,
			basis: "",
		},
		onSubmit: ({ value }) => {
			async function recordFinding() {
				const continuous = value.finding === "continuous";
				const result = await recordContinuousIncapacityReview({
					employeeId,
					leaveYear: leaveYear.leaveYear,
					finding: value.finding,
					incapableThroughoutLeaveYear: continuous && value.incapableThroughoutLeaveYear,
					incapableThroughDeadline: continuous && value.incapableThroughDeadline,
					basis: value.basis,
				});
				if (result.success) {
					toast.success(t("settings.vacation.incapacity.recorded", "Finding recorded"));
					onRecorded();
					onOpenChange(false);
				} else {
					toast.error(
						actionErrorMessage(t, result, INCAPACITY_REFUSALS, [
							"settings.vacation.incapacity.recordFailed",
							"Failed to record the finding",
						]),
					);
				}
			}

			setBusy(true);
			return recordFinding().finally(() => setBusy(false));
		},
	});
	const finding = useStore(form.store, (state) => state.values.finding);
	const confirmationRequired = t(
		"settings.vacation.incapacity.confirmationIncomplete",
		"Confirm the incapacity lasted throughout the leave year and through the deadline.",
	);

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.vacation.incapacity.recordTitle", "Review incapacity for {year}", {
							year: leaveYear.leaveYear,
						})}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.incapacity.recordDescription",
							"The finding is final. Only a confirmed continuous incapacity lets the year's unused days lapse after {date}; days still held by a request submitted by then stay protected.",
							{ date: deadline },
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
					<ActionPanelBody className="space-y-5">
						<form.Field name="finding">
							{(field) => (
								<TFormItem>
									<TFormLabel>
										{t("settings.vacation.incapacity.findingLabel", "Finding")}
									</TFormLabel>
									<Select
										value={field.state.value}
										onValueChange={(value) =>
											field.handleChange(value as ContinuousIncapacityFinding)
										}
									>
										<TFormControl>
											<SelectTrigger>
												<SelectValue />
											</SelectTrigger>
										</TFormControl>
										<SelectContent>
											{(["continuous", "partly_worked", "evidence_gap"] as const).map((option) => (
												<SelectItem
													key={option}
													value={option}
													disabled={option === "continuous" && !leaveYear.deadlinePassed}
												>
													{findingLabel(t, option)}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									{leaveYear.deadlinePassed ? null : (
										<TFormDescription>
											{t(
												"settings.vacation.incapacity.continuousAfterDeadline",
												"Continuous incapacity can be confirmed once the deadline has passed.",
											)}
										</TFormDescription>
									)}
								</TFormItem>
							)}
						</form.Field>
						{finding === "continuous"
							? (
									[
										[
											"incapableThroughoutLeaveYear",
											t(
												"settings.vacation.incapacity.confirmThroughoutYear",
												"The employee was unable to work throughout {year}",
												{ year: leaveYear.leaveYear },
											),
										],
										[
											"incapableThroughDeadline",
											t(
												"settings.vacation.incapacity.confirmThroughDeadline",
												"The employee remained unable to work through {date}",
												{ date: deadline },
											),
										],
									] as const
								).map(([name, label]) => (
									<form.Field
										key={name}
										name={name}
										validators={{
											onSubmit: ({ value, fieldApi }) =>
												fieldApi.form.getFieldValue("finding") !== "continuous" || value
													? undefined
													: confirmationRequired,
										}}
									>
										{(field) => (
											<TFormItem>
												<div className="flex flex-row items-start gap-x-3 rounded-lg border p-4">
													<TFormControl hasError={field.state.meta.errors.length > 0}>
														<Checkbox
															checked={field.state.value}
															onCheckedChange={(checked) => field.handleChange(checked === true)}
														/>
													</TFormControl>
													<TFormLabel className="leading-snug">{label}</TFormLabel>
												</div>
												<TFormMessage field={field} />
											</TFormItem>
										)}
									</form.Field>
								))
							: null}
						<form.Field
							name="basis"
							validators={{
								onSubmit: ({ value }) =>
									value.trim()
										? undefined
										: t(
												"settings.vacation.incapacity.basisRequired",
												"Record the evidence the finding relies on.",
											),
							}}
						>
							{(field) => (
								<TFormItem>
									<TFormLabel hasError={field.state.meta.errors.length > 0}>
										{t("settings.vacation.incapacity.basisLabel", "Evidence")}
									</TFormLabel>
									<TFormControl hasError={field.state.meta.errors.length > 0}>
										<Textarea
											value={field.state.value}
											onChange={(event) => field.handleChange(event.target.value)}
											onBlur={field.handleBlur}
											placeholder={t(
												"settings.vacation.incapacity.basisPlaceholder",
												"For example: certificates of incapacity from 1 January 2026 to 30 April 2028 without a gap",
											)}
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
							disabled={busy}
						>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" disabled={busy}>
							{busy && <IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />}
							{t("settings.vacation.incapacity.submit", "Record finding")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
