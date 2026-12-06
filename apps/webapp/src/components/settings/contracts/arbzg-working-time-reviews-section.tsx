"use client";

import {
	IconAlertTriangle,
	IconCheck,
	IconClockHour8,
	IconExternalLink,
	IconInfoCircle,
	IconLoader2,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import {
	acknowledgeArbzgWorkingTimeFindingAction,
	listArbzgWorkingTimeReviewsAction,
} from "@/app/[locale]/(app)/settings/contracts/arbzg-working-time-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate, formatPlainDateRange } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { ArbzgWorkingTimeAcknowledgementRefusal } from "@/lib/statutory/arbzg-working-time/monitor";
import type {
	ArbzgWorkingTimeReviewItem,
	ArbzgWorkingTimeUnjudgedEmployee,
} from "@/lib/statutory/arbzg-working-time/reviews";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { exactHoursAndMinutes } from "./arbzg-working-time-format";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { invalidatedItemClassName } from "./statutory-review-labels";
import {
	arbzgWorkingTimeReviewsQueryKey,
	invalidateStatutoryReviewViews,
} from "./statutory-review-query-keys";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";
import { AcknowledgementBadge } from "./working-student-monitor-card";

const ACKNOWLEDGE_REFUSALS = {
	statutory_reason_required: [
		"settings.contracts.arbzgWorkingTime.reviews.reasonRequired",
		"Explain why this week is acknowledged.",
	],
	statutory_subject_required: [
		"settings.contracts.arbzgWorkingTime.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_invalid_subject: [
		"settings.contracts.arbzgWorkingTime.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_finding_not_found: [
		"settings.contracts.arbzgWorkingTime.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_finding_changed: [
		"settings.contracts.arbzgWorkingTime.reviews.changed",
		"The window's figures changed since you opened the reviews. Review the updated figures and acknowledge again.",
	],
} satisfies RefusalMessages<
	StatutoryAcknowledgementRefusal | ArbzgWorkingTimeAcknowledgementRefusal
>;

function invalidate(queryClient: ReturnType<typeof useQueryClient>, organizationId: string) {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: arbzgWorkingTimeReviewsQueryKey(organizationId) }),
		invalidateStatutoryReviewViews(queryClient, organizationId, "arbzg_working_time"),
	]);
}

function AcknowledgeForm({
	organizationId,
	item,
}: {
	organizationId: string;
	item: ArbzgWorkingTimeReviewItem;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (value: { reason: string; legalNote: string }) => {
			const result = await acknowledgeArbzgWorkingTimeFindingAction({
				employeeId: item.finding.employeeId,
				// The judged week is the window's last one.
				weekStart: parsePlainDate(item.finding.average.windowEnd).subtract({ days: 6 }).toString(),
				// Only the figures shown here may be acknowledged; changed ones are refused.
				expectedInputFingerprint: item.finding.inputFingerprint,
				reason: value.reason,
				legalNote: value.legalNote.trim() || null,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result, ACKNOWLEDGE_REFUSALS));
		},
		onSuccess: () => {
			toast.success(
				t("settings.contracts.arbzgWorkingTime.reviews.acknowledged", "Week acknowledged"),
			);
			void invalidate(queryClient, organizationId);
		},
		onError: (error) => {
			toast.error(error.message);
			// Show the current figures, which a refusal is usually about.
			void invalidate(queryClient, organizationId);
		},
	});
	const form = useForm({
		defaultValues: { reason: "", legalNote: "" },
		onSubmit: async ({ value }) => {
			await mutation.mutateAsync(value);
		},
	});

	return (
		<form
			noValidate
			aria-busy={mutation.isPending}
			className="space-y-2"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<form.Field
				name="reason"
				validators={{
					onSubmit: ({ value }) =>
						value.trim()
							? statutoryFreeTextTooLong(t, value)
							: t(
									"settings.contracts.arbzgWorkingTime.reviews.reasonRequired",
									"Explain why this week is acknowledged.",
								),
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.contracts.arbzgWorkingTime.reviews.reason", "Reason")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Textarea
								name={field.name}
								rows={2}
								value={field.state.value}
								placeholder={t(
									"settings.contracts.arbzgWorkingTime.reviews.reasonPlaceholder",
									"e.g. compensated within the six-month period the company applies",
								)}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			<div className="flex flex-wrap items-end gap-2">
				<form.Field
					name="legalNote"
					validators={{ onSubmit: ({ value }) => statutoryFreeTextTooLong(t, value) }}
				>
					{(field) => (
						<TFormItem className="min-w-56 flex-1">
							<TFormLabel hasError={fieldHasError(field)}>
								{t(
									"settings.contracts.arbzgWorkingTime.reviews.legalNote",
									"Legal note (optional)",
								)}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field)}>
								<Input
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</TFormControl>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<Button type="submit" size="sm" disabled={mutation.isPending}>
					{mutation.isPending ? (
						<IconLoader2
							className="size-4 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					) : (
						<IconCheck className="size-4" aria-hidden="true" />
					)}
					{t("settings.contracts.arbzgWorkingTime.reviews.acknowledge", "Acknowledge")}
				</Button>
			</div>
		</form>
	);
}

/**
 * The window, the applied rule, the § 7 agreement that set its length, the totals and every day
 * above the daily average.
 */
function WindowFigures({ item, locale }: { item: ArbzgWorkingTimeReviewItem; locale: string }) {
	const { t } = useTranslate();
	const { average } = item.finding;
	return (
		<div className="space-y-2 text-sm">
			<p className="text-muted-foreground">
				{t(
					"settings.contracts.arbzgWorkingTime.reviews.windowRule",
					"{range}: {worked} worked against {limit} allowed ({days} Werktage × {daily}, {weeks}-week {rule}).",
					{
						rule:
							average.rule === "night_worker"
								? t(
										"settings.contracts.arbzgWorkingTime.reviews.rule.nightWorker",
										"night-worker window (§ 6 Abs. 2 ArbZG)",
									)
								: t(
										"settings.contracts.arbzgWorkingTime.reviews.rule.standard",
										"standard window (§ 3 ArbZG)",
									),
						range: formatPlainDateRange(
							parsePlainDate(average.windowStart),
							parsePlainDate(average.windowEnd),
							locale,
							"dateMedium",
						),
						worked: exactHoursAndMinutes(average.workedMinutes, locale),
						limit: exactHoursAndMinutes(average.limitMinutes, locale),
						days: average.eligibleDays,
						daily: exactHoursAndMinutes(average.averageDailyMinutes, locale),
						weeks: average.windowWeeks,
					},
				)}
			</p>
			{average.deviation ? (
				<p className="text-muted-foreground">
					{t(
						"settings.contracts.arbzgWorkingTime.reviews.deviation",
						"Window set under § 7 ArbZG by: {agreement}",
						{ agreement: average.deviation.agreementReference },
					)}
				</p>
			) : null}
			<details>
				<summary className="cursor-pointer text-sm">
					{t(
						"settings.contracts.arbzgWorkingTime.reviews.daysAboveAverage",
						"{count, plural, one {# day above {limit}} other {# days above {limit}}}",
						{
							count: average.daysAboveAverage.length,
							limit: exactHoursAndMinutes(average.averageDailyMinutes, locale),
						},
					)}
				</summary>
				<ul className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
					{average.daysAboveAverage.map((day) => (
						<li key={day.date} className="flex justify-between gap-2 tabular-nums">
							<span>{formatPlainDate(parsePlainDate(day.date), locale, "dateMedium")}</span>
							<span>
								{t("settings.contracts.arbzgWorkingTime.reviews.dayAbove", "{worked} (+{excess})", {
									worked: exactHoursAndMinutes(day.workedMinutes, locale),
									excess: exactHoursAndMinutes(day.excessMinutes, locale),
								})}
							</span>
						</li>
					))}
				</ul>
			</details>
		</div>
	);
}

/**
 * The employees and weeks that could not be judged because recorded work cannot be allocated to
 * days. No finding: there is nothing to acknowledge, the records need correcting.
 */
function UnjudgedNotice({ unjudged }: { unjudged: readonly ArbzgWorkingTimeUnjudgedEmployee[] }) {
	const { t } = useTranslate();
	return (
		<Alert role="status">
			<IconAlertTriangle className="size-4" aria-hidden="true" />
			<AlertTitle>
				{t(
					"settings.contracts.arbzgWorkingTime.reviews.unjudgedTitle",
					"Some weeks could not be judged",
				)}
			</AlertTitle>
			<AlertDescription>
				<p>
					{t(
						"settings.contracts.arbzgWorkingTime.reviews.unjudged",
						"The averaging window of these weeks holds recorded work that cannot be allocated to days, because its stored minutes do not match its start and end. Correct the records to have the weeks judged.",
					)}
				</p>
				<ul className="mt-2 space-y-1">
					{unjudged.map(({ employeeId, employeeName, weeks }) => (
						<li key={employeeId}>
							<Link
								href={`/settings/employees/${employeeId}`}
								className="font-medium hover:underline"
							>
								{employeeName}
							</Link>
							{": "}
							<span className="tabular-nums">{weeks.join(", ")}</span>
						</li>
					))}
				</ul>
			</AlertDescription>
		</Alert>
	);
}

/**
 * § 3 ArbZG working-time average findings in Settings → Contracts → Reviews & Conflicts (#2128).
 * Org admins acknowledge an exceeded week with a reason; the acknowledgement goes stale when the
 * window's work, absences or holidays change.
 */
export function ArbzgWorkingTimeReviewsSection({
	organizationId,
	includeResolved,
	showWhenEmpty = false,
}: {
	organizationId: string;
	includeResolved: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() ?? "en";
	const query = useQuery({
		queryKey: arbzgWorkingTimeReviewsQueryKey(organizationId),
		queryFn: async () => {
			const result = await listArbzgWorkingTimeReviewsAction();
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
		staleTime: 15 * 1000,
	});

	const unjudged = query.data?.unjudged ?? [];
	const items = (query.data?.items ?? []).filter(
		(item) => includeResolved || item.finding.acknowledgement?.status !== "current",
	);
	const isEmpty = items.length === 0 && unjudged.length === 0;
	if (query.isLoading || (query.isSuccess && isEmpty && !showWhenEmpty)) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconClockHour8 className="size-5 text-primary" aria-hidden="true" />
					{t(
						"settings.contracts.arbzgWorkingTime.reviews.title",
						"Working-time average above 8 hours per Werktag",
					)}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.arbzgWorkingTime.reviews.descriptionWindows",
						"Weeks whose rolling window averages more than 8 hours per Werktag: 24 weeks by default (§ 3 ArbZG), 4 weeks for night workers when the window holds night work (§ 6 Abs. 2 ArbZG). The rolling window can be stricter than the period your company applies; acknowledge a week once you have reviewed it.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				{!query.isError && unjudged.length > 0 ? <UnjudgedNotice unjudged={unjudged} /> : null}
				{query.isError ? (
					<p className="text-destructive text-sm" role="alert">
						{t(
							"settings.contracts.arbzgWorkingTime.loadFailed",
							"Could not load the working-time average reviews.",
						)}
					</p>
				) : isEmpty ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t(
							"settings.contracts.arbzgWorkingTime.reviews.empty",
							"No week above the working-time average to review.",
						)}
					</div>
				) : items.length > 0 ? (
					<ul className="space-y-3">
						{items.map((item) => (
							<li
								key={item.finding.id}
								className={cn(
									"space-y-3 rounded-md border p-3",
									invalidatedItemClassName(item.finding.acknowledgement?.status),
								)}
							>
								<div className="flex flex-wrap items-center gap-2 text-sm">
									<Badge variant="destructive">
										{t("settings.contracts.arbzgWorkingTime.severity.critical", "Critical")}
									</Badge>
									<Link
										href={`/settings/employees/${item.finding.employeeId}`}
										className="inline-flex items-center gap-1 font-medium hover:underline"
									>
										{item.employeeName}
										<IconExternalLink className="size-3.5" aria-hidden="true" />
									</Link>
									<span className="tabular-nums">{item.finding.subjectKey}</span>
									<AcknowledgementBadge status={item.finding.acknowledgement?.status} />
								</div>
								<WindowFigures item={item} locale={locale} />
								{item.finding.acknowledgement?.status === "stale" ? (
									<InvalidatedAcknowledgementNotice />
								) : null}
								<StatutoryAcknowledgementHistory
									organizationId={organizationId}
									subject={{
										employeeId: item.finding.employeeId,
										acknowledgementKind: "arbzg_working_time_average_review",
										findingKind: item.finding.kind,
										subjectKey: item.finding.subjectKey,
									}}
									currentInputFingerprint={item.finding.inputFingerprint}
									currentStatus={item.finding.acknowledgement?.status}
								/>
								{item.finding.acknowledgement?.status === "current" ? (
									<p className="text-muted-foreground text-xs">
										{item.finding.acknowledgement.reason}
									</p>
								) : (
									<AcknowledgeForm organizationId={organizationId} item={item} />
								)}
							</li>
						))}
					</ul>
				) : null}
			</CardContent>
		</Card>
	);
}
