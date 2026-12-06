"use client";

import { IconCalendarOff, IconInfoCircle, IconLoader2, IconShieldCheck } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	acknowledgeSundayRestFindingAction,
	listSundayRestReviewsAction,
} from "@/app/[locale]/(app)/settings/contracts/sunday-rest-review-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import {
	hasAdjacentRest,
	type ReplacementRestDay,
} from "@/lib/statutory/sunday-rest/replacement-rest-day";
import type { SundayRestReview } from "@/lib/statutory/sunday-rest/views";
import { cn } from "@/lib/utils";
import { exactHoursAndMinutes } from "./arbzg-working-time-format";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { invalidatedItemClassName } from "./statutory-review-labels";
import {
	invalidateStatutoryReviewViews,
	sundayRestReviewQueryKey,
} from "./statutory-review-query-keys";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";
import { sundayRestReviewRefusals } from "./sunday-rest-review-refusals";

/**
 * Adult ArbZG § 11 Sunday rest findings: employees whose worked Sundays put the annual minimum of
 * free Sundays at risk or out of reach (#2123), and worked Sundays and public holidays without their
 * own replacement rest day (#2124) or without the daily rest beside it (#2126), from recorded work and
 * published shifts. An org admin documents a review with a reason; the documentation never counts as a
 * free Sunday or a replacement day.
 */
export function SundayRestReviewsSection({
	organizationId,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	organizationId: string;
	/** Also list findings a current acknowledgement documents. */
	includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const query = useQuery({
		queryKey: [...sundayRestReviewQueryKey(organizationId), includeResolved],
		queryFn: async (): Promise<SundayRestReview[]> => {
			const result = await listSundayRestReviewsAction({ includeAcknowledged: includeResolved });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
	});
	const reviews = query.data ?? [];
	// Without the domain filter the card shows only with something to say; a retry keeps it.
	const shown = showWhenEmpty || query.isError || (query.isPending && query.errorUpdateCount > 0);
	if (reviews.length === 0 && !shown) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconCalendarOff className="size-5" aria-hidden="true" />
					{t("settings.contracts.reviews.sundayRest.title", "Sunday and holiday rest (§ 11 ArbZG)")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.reviews.sundayRest.description",
						"Adult employees must keep at least 15 Sundays a year free of work (§ 11 Abs. 1 ArbZG), fewer for part of a year or under a collective arrangement of their work policy (§ 12 ArbZG), and get a free Monday–Saturday as a replacement rest day for each worked Sunday or public holiday (§ 11 Abs. 3 ArbZG), with their daily rest directly before or after it (§ 11 Abs. 4 ArbZG). Counted from recorded work and published shifts; drafts do not count. Executive-exempt employees, minors and External Contractors are not judged.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				{query.isError ? (
					<div className="flex flex-wrap items-center justify-between gap-3">
						<p className="text-destructive text-sm" role="alert">
							{t(
								"settings.contracts.reviews.sundayRest.loadFailed",
								"Could not load the Sunday rest findings.",
							)}
						</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={query.isFetching}
							onClick={() => void query.refetch()}
						>
							{t("common.retry", "Retry")}
						</Button>
					</div>
				) : null}
				{query.isPending ? (
					<p className="text-muted-foreground text-sm" role="status">
						{t("common.loading", "Loading…")}
					</p>
				) : reviews.length === 0 ? (
					query.isError ? null : (
						<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
							<IconInfoCircle className="size-4" aria-hidden="true" />
							{t(
								"settings.contracts.reviews.sundayRest.empty",
								"No employee's free Sundays or replacement rest days are at risk.",
							)}
						</div>
					)
				) : (
					<ul className="divide-y rounded-md border">
						{reviews.map((review) => (
							<SundayRestReviewItem
								key={review.findingId}
								organizationId={organizationId}
								review={review}
							/>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function SundayRestReviewItem({
	organizationId,
	review,
}: {
	organizationId: string;
	review: SundayRestReview;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	return (
		<li
			className={cn(
				"flex flex-col gap-3 p-3",
				invalidatedItemClassName(review.acknowledgementStatus),
			)}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-medium">{review.employeeName}</span>
				<SundayRestBadge review={review} />
				{review.acknowledgementStatus === "current" ? (
					<Badge variant="secondary">
						{t("settings.contracts.reviews.sundayRest.documented", "Review documented")}
					</Badge>
				) : null}
				<span className="text-muted-foreground text-xs">{review.legalReference}</span>
			</div>
			<p className="text-sm tabular-nums">
				<SundayRestFigures review={review} locale={locale} />
			</p>
			{isReplacementRest(review) ? (
				<ul className="list-disc space-y-0.5 ps-5 text-muted-foreground text-sm tabular-nums">
					{review.replacementDays.map((day) => (
						<li key={day.date}>
							<ReplacementRestDayText day={day} locale={locale} />
						</li>
					))}
				</ul>
			) : null}
			{review.provisional && review.evidence ? (
				<p className="text-muted-foreground text-sm">
					{isReplacement(review)
						? t(
								"settings.contracts.reviews.sundayRest.replacementProvisional",
								"Provisional: rests on days without a published roster, the first on {date}. They are unknown, not free.",
								{
									date: formatPlainDate(
										parsePlainDate(review.evidence.endExclusive),
										locale,
										"dateMedium",
									),
								},
							)
						: t(
								"settings.contracts.reviews.sundayRest.provisional",
								"Provisional: no published roster from {date}. Sundays from then on are unknown, not free.",
								{
									date: formatPlainDate(
										parsePlainDate(review.evidence.endExclusive),
										locale,
										"dateMedium",
									),
								},
							)}
				</p>
			) : null}
			{review.arrangements.length > 0 ? (
				<p className="text-muted-foreground text-sm">
					{t(
						"settings.contracts.reviews.sundayRest.arrangements",
						"Collective arrangement (§ 12 ArbZG): {references}",
						{ references: review.arrangements.join("; ") },
					)}
				</p>
			) : null}
			{review.acknowledgementStatus === "stale" ? <InvalidatedAcknowledgementNotice /> : null}
			<StatutoryAcknowledgementHistory
				organizationId={organizationId}
				subject={{
					employeeId: review.employeeId,
					acknowledgementKind: "arbzg_sunday_rest_review",
					findingKind: review.kind,
					subjectKey: review.subjectKey,
				}}
				currentInputFingerprint={review.inputFingerprint}
				currentStatus={review.acknowledgementStatus}
			/>
			<SundayRestAcknowledgement organizationId={organizationId} review={review} />
		</li>
	);
}

/** About a replacement rest day (#2124, #2126), as opposed to the annual minimum. */
function isReplacement(review: SundayRestReview): boolean {
	return review.kind !== "arbzg_free_sundays_annual";
}

/** Missing daily rest beside the replacement rest day (#2126). */
function isReplacementRest(review: SundayRestReview): boolean {
	return review.kind === "arbzg_replacement_rest_adjacency";
}

/** A free day that could replace the worked day, with the rest directly before and after it. */
function ReplacementRestDayText({ day, locale }: { day: ReplacementRestDay; locale: string }) {
	const { t } = useTranslate();
	const before =
		day.before === null
			? t("settings.contracts.reviews.sundayRest.restBeforeUnknown", "no roster yet before")
			: day.before === "running"
				? t(
						"settings.contracts.reviews.sundayRest.restBeforeRunning",
						"clock-in still running before",
					)
				: day.before >= day.requiredMinutes
					? t(
							"settings.contracts.reviews.sundayRest.restBeforeEnough",
							"{duration} or more before",
							{ duration: exactHoursAndMinutes(day.before, locale) },
						)
					: t("settings.contracts.reviews.sundayRest.restBefore", "{duration} before", {
							duration: exactHoursAndMinutes(day.before, locale),
						});
	const after =
		day.after === null
			? t("settings.contracts.reviews.sundayRest.restAfterUnknown", "no roster yet after")
			: day.after === "running"
				? t(
						"settings.contracts.reviews.sundayRest.restAfterRunning",
						"clock-in still running after",
					)
				: day.after >= day.requiredMinutes
					? t("settings.contracts.reviews.sundayRest.restAfterEnough", "{duration} or more after", {
							duration: exactHoursAndMinutes(day.after, locale),
						})
					: t("settings.contracts.reviews.sundayRest.restAfter", "{duration} after", {
							duration: exactHoursAndMinutes(day.after, locale),
						});
	const values = {
		date: formatPlainDate(parsePlainDate(day.date), locale, "dateMedium"),
		before,
		after,
	};
	// Enough rest, yet none is left for this worked day: another one takes it.
	return hasAdjacentRest(day)
		? t(
				"settings.contracts.reviews.sundayRest.restDayTaken",
				"{date}: {before}; {after} (replaces another worked day)",
				values,
			)
		: t("settings.contracts.reviews.sundayRest.restDay", "{date}: {before}; {after}", values);
}

function SundayRestBadge({ review }: { review: SundayRestReview }) {
	const { t } = useTranslate();
	if (isReplacementRest(review)) {
		return (
			<Badge variant="outline" className="border-warning/60 text-warning">
				{review.provisional
					? t(
							"settings.contracts.reviews.sundayRest.replacementRestUnplanned",
							"No daily rest beside the replacement rest day planned yet",
						)
					: t(
							"settings.contracts.reviews.sundayRest.replacementRestMissing",
							"No daily rest beside the replacement rest day",
						)}
			</Badge>
		);
	}
	if (isReplacement(review)) {
		return review.severity === "critical" ? (
			<Badge variant="destructive">
				{t(
					"settings.contracts.reviews.sundayRest.replacementMissing",
					"Replacement rest day missing",
				)}
			</Badge>
		) : (
			<Badge variant="outline" className="border-warning/60 text-warning">
				{t(
					"settings.contracts.reviews.sundayRest.replacementUnplanned",
					"No replacement rest day planned yet",
				)}
			</Badge>
		);
	}
	return review.severity === "critical" ? (
		<Badge variant="destructive">
			{t(
				"settings.contracts.reviews.sundayRest.unreachable",
				"Annual minimum of free Sundays unreachable",
			)}
		</Badge>
	) : (
		<Badge variant="outline" className="border-warning/60 text-warning">
			{t("settings.contracts.reviews.sundayRest.atRisk", "Annual minimum of free Sundays at risk")}
		</Badge>
	);
}

function SundayRestFigures({ review, locale }: { review: SundayRestReview; locale: string }) {
	const { t } = useTranslate();
	if (isReplacement(review)) {
		const date = (iso: string) => formatPlainDate(parsePlainDate(iso), locale, "dateMedium");
		const worked = date(review.subjectKey);
		const window = review.window ?? review.evidence;
		const from = window ? date(window.start) : "";
		const until = window
			? date(parsePlainDate(window.endExclusive).subtract({ days: 1 }).toString())
			: "";
		if (isReplacementRest(review)) {
			const values = {
				date: worked,
				from,
				until,
				hours: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
					(review.requiredRestMinutes ?? 0) / 60,
				),
			};
			const sunday = parsePlainDate(review.subjectKey).dayOfWeek === 7;
			if (review.provisional) {
				return sunday
					? t(
							"settings.contracts.reviews.sundayRest.sundayReplacementRestUnplanned",
							"Sunday {date} worked: no replacement rest day from {from} to {until} with {hours} hours of uninterrupted rest directly before or after it is planned yet.",
							values,
						)
					: t(
							"settings.contracts.reviews.sundayRest.holidayReplacementRestUnplanned",
							"Public holiday {date} worked: no replacement rest day from {from} to {until} with {hours} hours of uninterrupted rest directly before or after it is planned yet.",
							values,
						);
			}
			return sunday
				? t(
						"settings.contracts.reviews.sundayRest.sundayReplacementRest",
						"Sunday {date} worked: no replacement rest day from {from} to {until} with {hours} hours of uninterrupted rest directly before or after it is left.",
						values,
					)
				: t(
						"settings.contracts.reviews.sundayRest.holidayReplacementRest",
						"Public holiday {date} worked: no replacement rest day from {from} to {until} with {hours} hours of uninterrupted rest directly before or after it is left.",
						values,
					);
		}
		if (review.provisional) {
			return review.kind === "arbzg_sunday_replacement_missing"
				? t(
						"settings.contracts.reviews.sundayRest.sundayReplacementUnplanned",
						"Sunday {date} worked: no replacement rest day planned yet from {from} to {until}.",
						{ date: worked, from, until },
					)
				: t(
						"settings.contracts.reviews.sundayRest.holidayReplacementUnplanned",
						"Public holiday {date} worked: no replacement rest day planned yet from {from} to {until}.",
						{ date: worked, from, until },
					);
		}
		return review.kind === "arbzg_sunday_replacement_missing"
			? t(
					"settings.contracts.reviews.sundayRest.sundayReplacement",
					"Sunday {date} worked: no free Monday–Saturday from {from} to {until} is left as its own replacement rest day.",
					{ date: worked, from, until },
				)
			: t(
					"settings.contracts.reviews.sundayRest.holidayReplacement",
					"Public holiday {date} worked: no free Monday–Saturday from {from} to {until} is left as its own replacement rest day.",
					{ date: worked, from, until },
				);
	}
	return t(
		"settings.contracts.reviews.sundayRest.counts",
		"{year}: {worked} of {workable} Sundays that can be worked are worked or published. {required, plural, one {# Sunday} other {# Sundays}} must stay free.",
		{
			year: review.subjectKey,
			worked: review.workedSundays,
			workable: review.workableSundays,
			required: review.requiredFreeSundays ?? 0,
		},
	);
}

/**
 * Documents the admin's review of one finding. Mounted with its item, so what was entered survives
 * closing and reopening the form.
 */
function SundayRestAcknowledgement({
	organizationId,
	review,
}: {
	organizationId: string;
	review: SundayRestReview;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const mutation = useMutation({
		mutationFn: async (value: { reason: string; legalNote: string }) => {
			const result = await acknowledgeSundayRestFindingAction({
				employeeId: review.employeeId,
				findingKind: review.kind,
				subjectKey: review.subjectKey,
				expectedFingerprint: review.inputFingerprint,
				reason: value.reason,
				legalNote: value.legalNote.trim() || null,
			});
			if (!result.success) {
				throw new Error(actionErrorMessage(t, result, sundayRestReviewRefusals));
			}
		},
		onSuccess: () => {
			toast.success(t("settings.contracts.reviews.sundayRest.acknowledged", "Review documented"));
			setOpen(false);
		},
		onError: (error) => toast.error(error.message),
		// A refused (changed) finding is refetched too, so the admin sees what changed.
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: sundayRestReviewQueryKey(organizationId) }),
				invalidateStatutoryReviewViews(queryClient, organizationId, "sunday_holiday_rest"),
			]),
	});
	const form = useForm({
		defaultValues: { reason: "", legalNote: "" },
		onSubmit: async ({ value }) => {
			// A refusal is shown by onError; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});

	if (review.acknowledgementStatus === "current") return null;
	if (!open) {
		return (
			<div>
				<Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
					<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
					{t("settings.contracts.reviews.sundayRest.acknowledge", "Document review…")}
				</Button>
			</div>
		);
	}
	return (
		<form
			noValidate
			aria-busy={mutation.isPending}
			className="grid gap-3 sm:grid-cols-2"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<p className="text-muted-foreground text-sm sm:col-span-2">
				{isReplacementRest(review)
					? t(
							"settings.contracts.reviews.sundayRest.replacementRestHint",
							"The reason covers only the missing rest. It neither supplies a replacement rest day nor clears a missing one.",
						)
					: isReplacement(review)
						? t(
								"settings.contracts.reviews.sundayRest.replacementHint",
								"Documenting a review does not count as a replacement rest day. Plan a free Monday–Saturday inside the window.",
							)
						: t(
								"settings.contracts.reviews.sundayRest.hint",
								"Documenting a review does not count as a free Sunday. Plan free Sundays to bring the employee back within the minimum.",
							)}
			</p>
			<form.Field
				name="reason"
				validators={{
					onSubmit: ({ value }) =>
						value.trim()
							? statutoryFreeTextTooLong(t, value)
							: isReplacementRest(review)
								? t(
										"settings.contracts.reviews.sundayRest.restReasonRequired",
										"Give the technical or organizational reason.",
									)
								: t(
										"settings.contracts.reviews.sundayRest.reasonRequired",
										"Explain what you reviewed and why.",
									),
				}}
			>
				{(field) => (
					<TFormItem className="sm:col-span-2">
						<TFormLabel hasError={fieldHasError(field)}>
							{isReplacementRest(review)
								? t(
										"settings.contracts.reviews.sundayRest.restReason",
										"Technical or organizational reason (§ 11 Abs. 4 ArbZG)",
									)
								: t("settings.contracts.reviews.sundayRest.reason", "What you reviewed and why")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Textarea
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
			<form.Field
				name="legalNote"
				validators={{ onSubmit: ({ value }) => statutoryFreeTextTooLong(t, value) }}
			>
				{(field) => (
					<TFormItem className="sm:col-span-2">
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.contracts.reviews.sundayRest.legalNote", "Legal note (optional)")}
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
			<div className="flex gap-2 sm:col-span-2">
				<Button type="submit" size="sm" disabled={mutation.isPending}>
					{mutation.isPending ? (
						<IconLoader2
							className="mr-1.5 size-4 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					) : (
						<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
					)}
					{t("settings.contracts.reviews.sundayRest.confirm", "Document review")}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
					{t("common.cancel", "Cancel")}
				</Button>
			</div>
		</form>
	);
}
