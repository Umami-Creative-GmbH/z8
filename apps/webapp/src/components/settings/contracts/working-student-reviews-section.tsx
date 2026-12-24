"use client";

import {
	IconCheck,
	IconExternalLink,
	IconInfoCircle,
	IconLoader2,
	IconSchool,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { toast } from "sonner";
import { acknowledgeWorkingStudentFindingAction } from "@/app/[locale]/(app)/settings/contracts/working-student-actions";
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
import { reviewItemsWith, type StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import type { WorkingStudentAcknowledgementRefusal } from "@/lib/statutory/working-student/views";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { useStatutoryReviewDomain } from "./statutory-review-inbox-query";
import { invalidatedItemClassName } from "./statutory-review-labels";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";
import { workingStudentFindingText } from "./working-student-format";
import { AcknowledgementBadge } from "./working-student-monitor-card";
import { invalidateWorkingStudentFindings } from "./working-student-queries";

type WorkingStudentItem = StatutoryReviewItemWith<"working_student_week">;

const ACKNOWLEDGE_REFUSALS = {
	statutory_reason_required: [
		"settings.contracts.workingStudent.reviews.reasonRequired",
		"Explain why this week is acknowledged.",
	],
	statutory_subject_required: [
		"settings.contracts.workingStudent.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_invalid_subject: [
		"settings.contracts.workingStudent.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_finding_not_found: [
		"settings.contracts.workingStudent.reviews.notFound",
		"This week no longer has the finding. Reload the reviews.",
	],
	statutory_finding_changed: [
		"settings.contracts.workingStudent.reviews.changed",
		"This week's figures changed since you opened the reviews. Review the updated figures and acknowledge again.",
	],
} satisfies RefusalMessages<StatutoryAcknowledgementRefusal | WorkingStudentAcknowledgementRefusal>;

function AcknowledgeForm({
	organizationId,
	item,
}: {
	organizationId: string;
	item: WorkingStudentItem;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (value: { reason: string; legalNote: string }) => {
			const result = await acknowledgeWorkingStudentFindingAction({
				...item.detail.target,
				// Only the figures shown here may be acknowledged; changed ones are refused.
				expectedInputFingerprint: item.inputFingerprint,
				reason: value.reason,
				legalNote: value.legalNote.trim() || null,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result, ACKNOWLEDGE_REFUSALS));
		},
		onSuccess: () => {
			toast.success(
				t("settings.contracts.workingStudent.reviews.acknowledged", "Week acknowledged"),
			);
			void invalidateWorkingStudentFindings(queryClient, organizationId, item.employeeId);
		},
		onError: (error) => {
			toast.error(error.message);
			// Show the current figures, which a refusal is usually about.
			void invalidateWorkingStudentFindings(queryClient, organizationId, item.employeeId);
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
									"settings.contracts.workingStudent.reviews.reasonRequired",
									"Explain why this week is acknowledged.",
								),
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.contracts.workingStudent.reviews.reason", "Reason")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Textarea
								name={field.name}
								rows={2}
								value={field.state.value}
								placeholder={t(
									"settings.contracts.workingStudent.reviews.reasonPlaceholder",
									"e.g. exam-free project week confirmed by the university",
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
								{t("settings.contracts.workingStudent.reviews.legalNote", "Legal note (optional)")}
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
					{t("settings.contracts.workingStudent.reviews.acknowledge", "Acknowledge")}
				</Button>
			</div>
		</form>
	);
}

/**
 * Working-student findings in Settings → Contracts → Reviews & Conflicts (#1991). Org admins
 * acknowledge a week with a reason; the acknowledgement goes stale when the week's work changes.
 */
export function WorkingStudentReviewsSection({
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
	const query = useStatutoryReviewDomain({
		organizationId,
		domain: "working_student",
		includeResolved,
	});
	const items = reviewItemsWith(query.data ?? [], "working_student_week");
	if (query.isLoading || (query.isSuccess && items.length === 0 && !showWhenEmpty)) return null;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconSchool className="size-5 text-primary" aria-hidden="true" />
					{t("settings.contracts.workingStudent.reviews.title", "Working students above 20 hours")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.workingStudent.reviews.description",
						"Lecture weeks above 20 hours of weekday daytime work and weeks that use up the 26-week allowance. Acknowledge a week once you have reviewed it.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{query.isError ? (
					<p className="text-destructive text-sm" role="alert">
						{t(
							"settings.contracts.workingStudent.loadFailed",
							"Could not load the working-student monitor.",
						)}
					</p>
				) : items.length === 0 ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t(
							"settings.contracts.workingStudent.reviews.empty",
							"No working-student week to review.",
						)}
					</div>
				) : (
					<ul className="space-y-3">
						{items.map((item) => (
							<li
								key={item.id}
								className={cn(
									"space-y-3 rounded-md border p-3",
									invalidatedItemClassName(item.acknowledgementStatus),
								)}
							>
								<div className="flex flex-wrap items-center gap-2 text-sm">
									<Badge variant={item.severity === "critical" ? "destructive" : "outline"}>
										{item.severity === "critical"
											? t("settings.contracts.workingStudent.severity.critical", "Critical")
											: t("settings.contracts.workingStudent.severity.warning", "Warning")}
									</Badge>
									<Link
										href={`/settings/employees/${item.employeeId}`}
										className="inline-flex items-center gap-1 font-medium hover:underline"
									>
										{item.employeeName}
										<IconExternalLink className="size-3.5" aria-hidden="true" />
									</Link>
									<span className="tabular-nums">{item.subjectKey}</span>
									<span>
										{workingStudentFindingText(
											{ kind: item.detail.target.findingKind, summary: item.detail.figures },
											t,
											locale,
										)}
									</span>
									<AcknowledgementBadge status={item.acknowledgementStatus} />
								</div>
								{item.acknowledgementStatus === "stale" ? (
									<InvalidatedAcknowledgementNotice />
								) : null}
								{item.acknowledgementKind ? (
									<StatutoryAcknowledgementHistory
										organizationId={organizationId}
										subject={{
											employeeId: item.employeeId,
											acknowledgementKind: item.acknowledgementKind,
											findingKind: item.kind,
											subjectKey: item.subjectKey,
										}}
										currentInputFingerprint={item.inputFingerprint}
										currentStatus={item.acknowledgementStatus}
									/>
								) : null}
								{item.acknowledgementStatus === "current" ? (
									<p className="text-muted-foreground text-xs">{item.detail.documentedReason}</p>
								) : item.acknowledgeable ? (
									<AcknowledgeForm organizationId={organizationId} item={item} />
								) : null}
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}
