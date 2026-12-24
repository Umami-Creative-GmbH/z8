"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { queryKeys } from "@/lib/query/keys";
import { useState } from "react";
import { toast } from "sonner";
import {
	decideVacationLeaveReview,
	getVacationLeaveReviews,
} from "@/app/[locale]/(app)/settings/vacation/leave-review-actions";
import { Badge } from "@/components/ui/badge";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { useDisplayContext } from "@/hooks/use-display-context";
import type { LeaveReviewRefusalCode, VacationLeaveReviewView } from "@/lib/absences/leave-review";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";

const DECIDE_REFUSALS = {
	already_decided: [
		"settings.vacation.leaveReview.alreadyDecided",
		"This leave review is already decided.",
	],
	basis_required: [
		"settings.vacation.leaveReview.basisRequired",
		"Document why expiry stands before expiring the days.",
	],
	review_leave_unavailable: [
		"settings.vacation.leaveReview.leaveUnavailable",
		"These days are no longer held in their original year. Review the employee's balance.",
	],
	review_not_found: ["settings.vacation.leaveReview.notFound", "Leave review not found."],
} satisfies RefusalMessages<LeaveReviewRefusalCode>;

/**
 * Days a timely vacation request held beyond their deadline that returned to HR review when it was
 * denied, or its approved vacation cancelled, after the deadline (#2081). They stay requestable in
 * their original year until HR keeps them or documents why expiry stands.
 */
export function VacationLeaveReviewCard({
	employeeId,
	onDecided,
}: {
	employeeId: string;
	onDecided: () => void;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = queryKeys.vacationLeave.reviews(employeeId);
	const {
		data: reviews,
		isError,
		isFetching,
		refetch,
	} = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await getVacationLeaveReviews({ employeeId });
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});
	const load = () => queryClient.invalidateQueries({ queryKey });

	if (isError)
		return (
			<SettingsLoadError
				message={t(
					"settings.vacation.leaveReview.loadFailed",
					"Days returned to review could not be loaded.",
				)}
				onRetry={() => void refetch()}
				isRetrying={isFetching}
			/>
		);
	if (!reviews?.length) return null;
	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>{t("settings.vacation.leaveReview.title", "Leave under review")}</CardTitle>
				<CardDescription>
					{t(
						"settings.vacation.leaveReview.description",
						"A request submitted before the deadline held these days. It was denied, or the approved vacation cancelled, after the deadline, so the days stay with their original year and remain requestable until you decide.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="divide-y">
					{reviews.map((review) => (
						<LeaveReviewItem
							key={review.id}
							review={review}
							onDecided={() => {
								void load();
								onDecided();
							}}
						/>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}

function LeaveReviewItem({
	review,
	onDecided,
}: {
	review: VacationLeaveReviewView;
	onDecided: () => void;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const [expiring, setExpiring] = useState(false);
	const [busy, setBusy] = useState(false);
	async function recordDecision(decision: "keep" | "expire", basis: string | null) {
		const result = await decideVacationLeaveReview({ reviewId: review.id, decision, basis });
		if (result.success) {
			toast.success(
				result.data.decision === "kept"
					? t("settings.vacation.leaveReview.kept", "The days stay outstanding")
					: t(
							"settings.vacation.leaveReview.expired",
							"{count, plural, one {# unused day} other {# unused days}} expired",
							{
								count: result.data.expiredDays,
							},
						),
			);
			onDecided();
		} else {
			toast.error(
				actionErrorMessage(t, result, DECIDE_REFUSALS, [
					"settings.vacation.leaveReview.decideFailed",
					"Failed to record the decision",
				]),
			);
		}
	}

	function decide(decision: "keep" | "expire", basis: string | null) {
		setBusy(true);
		return recordDecision(decision, basis).finally(() => setBusy(false));
	}
	const form = useForm({
		defaultValues: { basis: "" },
		onSubmit: async ({ value }) => decide("expire", value.basis),
	});
	const returnedAt = formatInstant(
		instantFromDate(new Date(review.returnedAt)),
		displayContext,
		"dateMedium",
	);

	return (
		<li className="space-y-3 py-3 first:pt-0 last:pb-0">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="text-sm">
					<p className="font-medium tabular-nums">
						{t(
							"settings.vacation.leaveReview.summary",
							"{count, plural, one {# day} other {# days}} from {year}",
							{
								count: review.days,
								year: review.earningYear,
							},
						)}
					</p>
					<p className="text-muted-foreground">
						{review.reason === "denied_after_deadline"
							? t(
									"settings.vacation.leaveReview.denied",
									"Request denied after the deadline, on {date}",
									{ date: returnedAt },
								)
							: t(
									"settings.vacation.leaveReview.cancelled",
									"Approved vacation cancelled after the deadline, on {date}",
									{ date: returnedAt },
								)}
					</p>
				</div>
				{review.decision === "kept" ? (
					<Badge variant="secondary">
						{t("settings.vacation.leaveReview.keptBadge", "Kept outstanding")}
					</Badge>
				) : review.decision === "expired" ? (
					<Badge variant="secondary">
						{t(
							"settings.vacation.leaveReview.expiredBadge",
							"{count, plural, one {# day} other {# days}} expired",
							{
								count: review.expiredDays,
							},
						)}
					</Badge>
				) : expiring ? null : (
					<div className="flex gap-2">
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => void decide("keep", null)}
						>
							{t("settings.vacation.leaveReview.keep", "Keep days")}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => setExpiring(true)}
						>
							{t("settings.vacation.leaveReview.expire", "Expire unused days")}
						</Button>
					</div>
				)}
			</div>
			{review.decision === "expired" && review.decisionBasis ? (
				<p className="text-sm text-muted-foreground">{review.decisionBasis}</p>
			) : null}
			{!review.decision && expiring ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						void form.handleSubmit();
					}}
					className="space-y-2"
				>
					<form.Field
						name="basis"
						validators={{
							onSubmit: ({ value }) =>
								value.trim()
									? undefined
									: t(
											"settings.vacation.leaveReview.basisRequired",
											"Document why expiry stands before expiring the days.",
										),
						}}
					>
						{(field) => (
							<TFormItem>
								<TFormLabel hasError={field.state.meta.errors.length > 0}>
									{t("settings.vacation.leaveReview.basis", "Why expiry stands")}
								</TFormLabel>
								<TFormControl hasError={field.state.meta.errors.length > 0}>
									<Textarea
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										placeholder={t(
											"settings.vacation.leaveReview.basisPlaceholder",
											"For example: the employee was asked on 2 May to take the days and warned they would lapse",
										)}
									/>
								</TFormControl>
								<TFormMessage field={field} />
							</TFormItem>
						)}
					</form.Field>
					<p className="text-sm text-muted-foreground">
						{t(
							"settings.vacation.leaveReview.expireHelp",
							"Only days not yet used by a pending or approved request expire.",
						)}
					</p>
					<div className="flex gap-2">
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy}
							onClick={() => setExpiring(false)}
						>
							{t("common.cancel", "Cancel")}
						</Button>
						<Button type="submit" size="sm" disabled={busy}>
							{busy && <IconLoader2 className="mr-2 size-4 animate-spin" />}
							{t("settings.vacation.leaveReview.confirmExpire", "Expire unused days")}
						</Button>
					</div>
				</form>
			) : null}
		</li>
	);
}
