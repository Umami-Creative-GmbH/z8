"use client";

import {
	IconAlertTriangle,
	IconCheck,
	IconExternalLink,
	IconInfoCircle,
	IconLoader2,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import { acknowledgeMinijobExceedanceAction } from "@/app/[locale]/(app)/settings/contracts/minijob-review-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { MinijobExceedanceRefusal } from "@/lib/statutory/minijob/acknowledge-minijob-exceedance";
import { reviewItemsWith, type StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { Link } from "@/navigation";
import { cn } from "@/lib/utils";
import { formatEuroCents, formatMinijobMonth, minijobExceedanceLabel } from "./minijob-format";
import { minijobMonitorQueryPrefix } from "./minijob-query-keys";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { useStatutoryReviewDomain } from "./statutory-review-inbox-query";
import { invalidatedItemClassName } from "./statutory-review-labels";
import { invalidateStatutoryReviewViews } from "./statutory-review-query-keys";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";

// Minijob exceedance months in Settings → Contracts → Reviews & Conflicts (#1989, org admins).

type MinijobExceedanceItem = StatutoryReviewItemWith<"minijob_exceedance">;

const ACKNOWLEDGE_REFUSALS = {
	statutory_invalid_subject: [
		"settings.contracts.minijob.refusal.invalidMonth",
		"Choose a calendar month.",
	],
	statutory_finding_not_found: [
		"settings.contracts.minijob.refusal.notExceeded",
		"The month's earnings are within the limit again; nothing to document.",
	],
	minijob_exceedance_not_acknowledgeable: [
		"settings.contracts.minijob.refusal.notAcknowledgeable",
		"This month cannot count as an unforeseeable exceedance: it is above twice the limit or the third exceedance within 12 months.",
	],
	statutory_finding_changed: [
		"settings.contracts.minijob.refusal.changed",
		"The month's earnings changed since you opened this list. Review the updated figures and document them again.",
	],
	statutory_reason_required: [
		"settings.contracts.minijob.refusal.reasonRequired",
		"Explain why the exceedance was unforeseeable.",
	],
	statutory_subject_required: [
		"settings.contracts.minijob.refusal.subjectRequired",
		"The month could not be evaluated. Reload and try again.",
	],
} satisfies RefusalMessages<MinijobExceedanceRefusal | StatutoryAcknowledgementRefusal>;

function AcknowledgeForm({
	organizationId,
	review,
}: {
	organizationId: string;
	review: MinijobExceedanceItem;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (value: { reason: string; legalNote: string }) => {
			const result = await acknowledgeMinijobExceedanceAction({
				employeeId: review.employeeId,
				month: review.subjectKey,
				reason: value.reason,
				legalNote: value.legalNote.trim() || null,
				expectedFingerprint: review.inputFingerprint,
				// The total on screen: the server refuses once the judged one rose materially above it.
				expectedTotalCents: review.detail.totalCents,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result, ACKNOWLEDGE_REFUSALS));
			return result.data;
		},
		onSuccess: () => {
			toast.success(
				t(
					"settings.contracts.minijob.review.acknowledged",
					"Exceedance documented as unforeseeable",
				),
			);
			void queryClient.invalidateQueries({
				queryKey: minijobMonitorQueryPrefix(review.employeeId),
			});
			void invalidateStatutoryReviewViews(queryClient, organizationId, "minijob");
		},
		onError: (error) => {
			toast.error(error.message);
			// The figures may have changed: show the current ones.
			void invalidateStatutoryReviewViews(queryClient, organizationId, "minijob");
		},
	});
	const form = useForm({
		defaultValues: { reason: "", legalNote: "" },
		onSubmit: async ({ value }) => {
			await mutation.mutateAsync(value);
		},
	});
	const reasonRequired = (value: string) =>
		value.trim()
			? undefined
			: t(
					"settings.contracts.minijob.refusal.reasonRequired",
					"Explain why the exceedance was unforeseeable.",
				);

	return (
		<form
			noValidate
			aria-busy={mutation.isPending}
			className="space-y-3"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<form.Field
				name="reason"
				validators={{
					onChange: ({ value }) => reasonRequired(value),
					// Submitting runs onChange too, which asks for the reason: asking again would show it twice.
					onSubmit: ({ value }) => statutoryFreeTextTooLong(t, value),
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.contracts.minijob.review.reason", "Why was it unforeseeable?")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Textarea
								name={field.name}
								rows={2}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
								placeholder={t(
									"settings.contracts.minijob.review.reasonPlaceholder",
									"For example: covered a colleague's unplanned sick leave",
								)}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			<form.Field
				name="legalNote"
				validators={{ onSubmit: ({ value }) => statutoryFreeTextTooLong(t, value) }}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.contracts.minijob.review.legalNote", "Legal note (optional)")}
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
			<div className="flex justify-end">
				<Button type="submit" size="sm" disabled={mutation.isPending}>
					{mutation.isPending ? (
						<IconLoader2
							className="size-4 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					) : (
						<IconCheck className="size-4" aria-hidden="true" />
					)}
					{t("settings.contracts.minijob.review.acknowledge", "Document as unforeseeable")}
				</Button>
			</div>
		</form>
	);
}

export interface MinijobExceedanceReviewsProps {
	readonly organizationId: string;
	/** Also list months already documented by a current acknowledgement. */
	readonly includeAcknowledged: boolean;
	/** Show the card with an empty note instead of nothing (the Minijob filter is selected). */
	readonly showWhenEmpty?: boolean;
}

/** Renders nothing while there is nothing to review, unless `showWhenEmpty`. */
export function MinijobExceedanceReviews({
	organizationId,
	includeAcknowledged,
	showWhenEmpty = false,
}: MinijobExceedanceReviewsProps) {
	const { t } = useTranslate();
	const query = useStatutoryReviewDomain({
		organizationId,
		domain: "minijob",
		includeResolved: includeAcknowledged,
		// Employee changes made elsewhere (terms, leaving dates, offboarding, rehires) move the
		// exceedances: refetch whenever the list mounts instead of showing a cached list.
		refetchOnMount: "always",
	});
	const reviews = reviewItemsWith(query.data ?? [], "minijob_exceedance");
	if (query.isLoading || (reviews.length === 0 && !query.isError && !showWhenEmpty)) return null;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconAlertTriangle className="size-5 text-warning" aria-hidden="true" />
					{t("settings.contracts.minijob.review.title", "Minijob earnings above the monthly limit")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.minijob.review.description",
						"Up to two months within 12 months may exceed the limit by up to twice the amount when the exceedance was unforeseeable (§ 8 Abs. 1b SGB IV). Document each such month; everything else needs a contract or schedule change.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{query.isError ? (
					<p className="text-destructive text-sm">
						{t(
							"settings.contracts.minijob.review.loadFailed",
							"Could not load the Minijob exceedances.",
						)}
					</p>
				) : reviews.length === 0 ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t(
							"settings.contracts.minijob.review.empty",
							"No Minijob month above the monthly limit to review.",
						)}
					</div>
				) : (
					<ReviewList organizationId={organizationId} reviews={reviews} />
				)}
			</CardContent>
		</Card>
	);
}

function ReviewList({
	organizationId,
	reviews,
}: {
	organizationId: string;
	reviews: readonly MinijobExceedanceItem[];
}) {
	const { t } = useTranslate();
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() ?? "en";
	return (
		<ul className="space-y-3">
			{reviews.map((review) => (
				<li
					key={review.id}
					className={cn(
						"space-y-3 rounded-lg border p-4",
						invalidatedItemClassName(review.acknowledgementStatus),
					)}
				>
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div className="space-y-1">
							<Link
								href={`/settings/employees/${review.employeeId}`}
								className="inline-flex items-center gap-1 font-medium hover:underline"
							>
								{review.employeeName}
								<IconExternalLink className="size-3.5" aria-hidden="true" />
							</Link>
							<p className="text-muted-foreground text-sm">
								{formatMinijobMonth(review.subjectKey, locale)}
							</p>
						</div>
						<Badge variant={review.severity === "critical" ? "destructive" : "secondary"}>
							{minijobExceedanceLabel(review.detail.exceedance, t)}
						</Badge>
					</div>
					<dl className="grid gap-x-6 gap-y-1 text-sm @2xl/main:grid-cols-2">
						<div className="flex justify-between gap-2">
							<dt className="text-muted-foreground">
								{t("settings.contracts.minijob.review.total", "Earnings incl. planned shifts")}
							</dt>
							<dd className="tabular-nums">{formatEuroCents(review.detail.totalCents, locale)}</dd>
						</div>
						<div className="flex justify-between gap-2">
							<dt className="text-muted-foreground">
								{t("settings.contracts.minijob.review.cap", "Monthly limit")}
							</dt>
							<dd className="tabular-nums">{formatEuroCents(review.detail.capCents, locale)}</dd>
						</div>
						{review.detail.externalCents > 0 && (
							<div className="flex justify-between gap-2">
								<dt className="text-muted-foreground">
									{t("settings.contracts.minijob.review.external", "Other Minijobs")}
								</dt>
								<dd className="tabular-nums">
									{formatEuroCents(review.detail.externalCents, locale)}
								</dd>
							</div>
						)}
						{review.detail.doubleCapCents !== null && (
							<div className="flex justify-between gap-2">
								<dt className="text-muted-foreground">
									{t("settings.contracts.minijob.review.doubleCap", "Twice the limit")}
								</dt>
								<dd className="tabular-nums">
									{formatEuroCents(review.detail.doubleCapCents, locale)}
								</dd>
							</div>
						)}
					</dl>
					{review.detail.priorExceedanceMonths.length > 0 && (
						<p className="text-muted-foreground text-xs">
							{t(
								"settings.contracts.minijob.review.prior",
								"Earlier exceedance months within 12 months: {months}",
								{
									months: review.detail.priorExceedanceMonths
										.map((month) => formatMinijobMonth(month, locale))
										.join(", "),
								},
							)}
						</p>
					)}
					{review.acknowledgementStatus !== "none" && review.detail.documentedReason && (
						<p className="text-xs">
							{review.acknowledgementStatus === "no_longer_applies"
								? t(
										"settings.contracts.minijob.review.documentedReasonNoLongerCounts",
										"Documented reason (no longer counts): {reason}",
										{ reason: review.detail.documentedReason },
									)
								: t(
										"settings.contracts.minijob.review.documentedReason",
										"Documented reason: {reason}",
										{ reason: review.detail.documentedReason },
									)}
						</p>
					)}
					{review.acknowledgementStatus === "no_longer_applies" ? (
						<InvalidatedAcknowledgementNotice status="no_longer_applies">
							{t(
								"settings.contracts.minijob.review.noLongerApplies",
								"Acknowledgement no longer applies: the month became the third exceedance within 12 months or went above twice the limit, which no acknowledgement covers. The documented reason no longer counts.",
							)}
						</InvalidatedAcknowledgementNotice>
					) : review.acknowledgementStatus === "stale" ? (
						<InvalidatedAcknowledgementNotice />
					) : null}
					<StatutoryAcknowledgementHistory
						organizationId={organizationId}
						subject={{
							employeeId: review.employeeId,
							acknowledgementKind: "minijob_unforeseeable_exceedance",
							findingKind: "minijob_monthly_cap",
							subjectKey: review.subjectKey,
						}}
						currentInputFingerprint={review.inputFingerprint}
						currentStatus={review.acknowledgementStatus}
					/>
					{review.acknowledgeable && review.acknowledgementStatus !== "current" && (
						<AcknowledgeForm organizationId={organizationId} review={review} />
					)}
				</li>
			))}
		</ul>
	);
}
