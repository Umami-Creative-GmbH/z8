"use client";

import { IconInfoCircle, IconPhoneCall } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useId } from "react";
import { toast } from "sonner";
import {
	acknowledgeOnCallOutsideFrameAction,
	acknowledgeOnCallShortNoticeAction,
	listOnCallReviewItemsAction,
} from "@/app/[locale]/(app)/settings/contracts/on-call-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import {
	invalidateOnCallViews,
	onCallReviewsQueryKey,
} from "@/components/statutory/on-call/on-call-query-keys";
import { onCallFindingText } from "@/components/statutory/on-call/on-call-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TFormTextareaField } from "@/components/ui/tanstack-form-textarea";
import { parseInstant, parsePlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import {
	formatInstant,
	formatPlainDate,
	formatPlainDateRange,
} from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { StatutoryAcknowledgementRefusal } from "@/lib/statutory/acknowledgements";
import type { OnCallAgreementRefusal } from "@/lib/statutory/on-call/acknowledge";
import {
	isOnCallAgreementFindingKind,
	type OnCallAgreementFindingKind,
	shiftIdOfSubject,
} from "@/lib/statutory/on-call/finding-subject";
import type { OnCallReviewCall, OnCallReviewItem } from "@/lib/statutory/on-call/views";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { invalidatedItemClassName } from "./statutory-review-labels";
import { invalidateStatutoryReviewViews } from "./statutory-review-query-keys";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";

const notPublished = [
	"common.onCall.reviews.notPublished",
	"The shift is not published yet. Publish it before documenting the employee's agreement.",
] as const;

/** Every refusal documenting a short-notice agreement can return, as admins read it. */
const noticeRefusals = {
	on_call_shift_not_published: notPublished,
	statutory_finding_not_found: [
		"common.onCall.reviews.notOpen",
		"The shift no longer has a short-notice finding.",
	],
	statutory_finding_changed: [
		"common.onCall.reviews.changed",
		"The shift changed since this list was loaded. Review it again before documenting the agreement.",
	],
	statutory_reason_required: [
		"common.onCall.reviews.reasonRequired",
		"Describe how the employee agreed to the short notice.",
	],
	statutory_subject_required: [
		"common.onCall.reviews.notOpen",
		"The shift no longer has a short-notice finding.",
	],
} as const satisfies RefusalMessages<OnCallAgreementRefusal | StatutoryAcknowledgementRefusal>;

/** Every refusal recording an agreement to a call outside the frame can return. */
const frameRefusals = {
	on_call_shift_not_published: notPublished,
	statutory_finding_not_found: [
		"common.onCall.reviews.frameNotOpen",
		"The shift is no longer outside the time frame.",
	],
	statutory_finding_changed: [
		"common.onCall.reviews.frameChanged",
		"The shift or the time frame changed since this list was loaded. Review it again before recording the agreement.",
	],
	statutory_reason_required: [
		"common.onCall.reviews.frameReasonRequired",
		"Describe how the employee agreed to work outside the time frame.",
	],
	statutory_subject_required: [
		"common.onCall.reviews.frameNotOpen",
		"The shift is no longer outside the time frame.",
	],
} as const satisfies RefusalMessages<OnCallAgreementRefusal | StatutoryAcknowledgementRefusal>;

/** What the agreement form of one finding kind records and how it reads. */
function useAgreementForm(kind: OnCallAgreementFindingKind) {
	const { t } = useTranslate();
	if (kind === "on_call_outside_frame") {
		return {
			action: acknowledgeOnCallOutsideFrameAction,
			refusals: frameRefusals,
			label: t(
				"common.onCall.reviews.frameReason",
				"Employee's voluntary agreement to work outside the time frame (§ 12 Abs. 3 TzBfG)",
			),
			reasonRequired: t(
				"common.onCall.reviews.frameReasonRequired",
				"Describe how the employee agreed to work outside the time frame.",
			),
			// Not the planner's publish acknowledgement, which records no agreement.
			hint: t(
				"common.onCall.reviews.frameHint",
				"Records that the employee agreed to this published call. Confirming the warning when publishing does not record this agreement.",
			),
			submit: t("common.onCall.reviews.frameAcknowledge", "Record employee agreement"),
			recorded: t("common.onCall.reviews.frameAcknowledged", "Employee agreement recorded"),
		};
	}
	return {
		action: acknowledgeOnCallShortNoticeAction,
		refusals: noticeRefusals,
		label: t("common.onCall.reviews.reason", "Employee's voluntary agreement (§ 12 Abs. 3 TzBfG)"),
		reasonRequired: t(
			"common.onCall.reviews.reasonRequired",
			"Describe how the employee agreed to the short notice.",
		),
		hint: null,
		submit: t("common.onCall.reviews.acknowledge", "Document agreement"),
		recorded: t("common.onCall.reviews.acknowledged", "Agreement documented"),
	};
}

function EmployeeAgreementForm({
	kind,
	organizationId,
	shiftId,
	fingerprint,
}: {
	readonly kind: OnCallAgreementFindingKind;
	readonly organizationId: string;
	readonly shiftId: string;
	/** The fingerprint of the finding shown: the server refuses if the shift changed since. */
	readonly fingerprint: string;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const agreement = useAgreementForm(kind);
	const hintId = useId();
	const acknowledge = useMutation({
		mutationFn: async (reason: string) => {
			const result = await agreement.action({
				shiftId,
				expectedFingerprint: fingerprint,
				reason,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result, agreement.refusals));
			return result.data;
		},
		onSuccess: () => {
			toast.success(agreement.recorded);
			// Reviews & Conflicts and every Employee Detail status show these findings.
			void invalidateOnCallViews(queryClient, organizationId);
			void invalidateStatutoryReviewViews(queryClient, organizationId, "on_call");
		},
		onError: (error) => {
			toast.error(error.message);
			// A changed or closed finding: show the current one.
			void queryClient.invalidateQueries({ queryKey: onCallReviewsQueryKey(organizationId) });
		},
	});
	const form = useForm({
		defaultValues: { reason: "" },
		onSubmit: async ({ value }) => {
			await acknowledge.mutateAsync(value.reason.trim());
		},
	});

	return (
		<form
			noValidate
			className="mt-2 space-y-2"
			aria-busy={acknowledge.isPending}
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
						value.trim() ? statutoryFreeTextTooLong(t, value) : agreement.reasonRequired,
				}}
			>
				{(field) => (
					<TFormTextareaField
						field={field}
						name={field.name}
						rows={2}
						required
						label={agreement.label}
					/>
				)}
			</form.Field>
			{agreement.hint ? (
				<p id={hintId} className="text-muted-foreground text-xs">
					{agreement.hint}
				</p>
			) : null}
			<Button
				type="submit"
				size="sm"
				variant="outline"
				disabled={acknowledge.isPending}
				aria-describedby={agreement.hint ? hintId : undefined}
			>
				{agreement.submit}
			</Button>
		</form>
	);
}

/**
 * What the row is about: the day or week judged, or for a notice on the terms themselves (no frame
 * recorded, #2133) the terms' own dates. Its judged period is cut to the review window, whose first
 * day moves daily.
 */
function ReviewPeriod({ item }: { readonly item: OnCallReviewItem }) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const day = (value: string) => formatPlainDate(parsePlainDate(value), locale, "dateMedium");
	if (!item.terms) return day(item.finding.periodStart);
	const { validFrom, validUntil } = item.terms;
	if (validUntil === null) {
		return t("common.onCall.reviews.termsFrom", "Terms from {from}", { from: day(validFrom) });
	}
	return t("common.onCall.reviews.termsPeriod", "Terms {period}", {
		period: formatPlainDateRange(
			parsePlainDate(validFrom),
			parsePlainDate(validUntil).subtract({ days: 1 }),
			locale,
			"dateMedium",
		),
	});
}

/** The call's start and end in the organization timezone, with both days when it ends on another. */
function ReviewCallTimes({ call }: { readonly call: OnCallReviewCall }) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const timeFormat = useTimeFormat();
	const { timezone } = call;
	const start = parseInstant(call.start);
	const end = parseInstant(call.end);
	const sameDay = plainDateAt(start, timezone).equals(plainDateAt(end, timezone));
	const format = (instant: typeof start) =>
		formatInstant(instant, { locale, timezone, timeFormat }, sameDay ? "time" : "dateTimeMedium");
	return (
		<span>
			{t("common.onCall.reviews.callTimes", "Call {start} – {end} ({timezone})", {
				start: format(start),
				end: format(end),
				timezone,
			})}
		</span>
	);
}

function ReviewRow({
	organizationId,
	item,
}: {
	readonly organizationId: string;
	readonly item: OnCallReviewItem;
}) {
	const { t } = useTranslate();
	const { finding } = item;
	const status = finding.acknowledgement?.status ?? null;
	const shiftId = shiftIdOfSubject(finding.subjectKey);

	return (
		<li className={cn("space-y-1 rounded-lg border p-3", invalidatedItemClassName(status))}>
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<Link
					className="font-medium underline-offset-4 hover:underline"
					href={`/settings/employees/${item.employeeId}`}
				>
					{item.employeeName}
				</Link>
				<Badge variant={finding.severity === "critical" ? "destructive" : "secondary"}>
					<ReviewPeriod item={item} />
				</Badge>
				{item.call ? <ReviewCallTimes call={item.call} /> : null}
				<span>{onCallFindingText(finding, t)}</span>
				<span className="text-muted-foreground">{finding.legalReference}</span>
			</div>
			{status === "current" ? (
				<p className="mt-1 text-muted-foreground text-sm">
					{finding.kind === "on_call_outside_frame"
						? t("common.onCall.reviews.frameDocumented", "Employee agreement recorded: {reason}", {
								reason: finding.acknowledgement?.reason ?? "",
							})
						: t("common.onCall.reviews.documented", "Agreement documented: {reason}", {
								reason: finding.acknowledgement?.reason ?? "",
							})}
				</p>
			) : null}
			{status === "stale" ? (
				<InvalidatedAcknowledgementNotice className="mt-1 text-sm">
					{finding.kind === "on_call_outside_frame"
						? t(
								"common.onCall.reviews.frameStale",
								"The shift, its announcement or the time frame changed after the agreement was recorded. Record it again if the employee agrees to the call as it is now.",
							)
						: t(
								"common.onCall.reviews.stale",
								"The shift changed after the agreement was documented. Document it again if it still holds.",
							)}
				</InvalidatedAcknowledgementNotice>
			) : null}
			{finding.acknowledgementKind ? (
				<StatutoryAcknowledgementHistory
					organizationId={organizationId}
					subject={{
						employeeId: item.employeeId,
						acknowledgementKind: finding.acknowledgementKind,
						findingKind: finding.kind,
						subjectKey: finding.subjectKey,
					}}
					currentInputFingerprint={finding.inputFingerprint}
					currentStatus={status}
				/>
			) : null}
			{isOnCallAgreementFindingKind(finding.kind) &&
			finding.acknowledgementKind &&
			shiftId &&
			status !== "current" ? (
				<EmployeeAgreementForm
					// A reason typed for one state of the call is never sent for another.
					key={finding.inputFingerprint}
					kind={finding.kind}
					organizationId={organizationId}
					shiftId={shiftId}
					fingerprint={finding.inputFingerprint}
				/>
			) : null}
			{isOnCallAgreementFindingKind(finding.kind) && !finding.acknowledgementKind ? (
				// A draft announces no call yet: there is no agreement to document until it is published.
				<p className="mt-1 text-muted-foreground text-sm">
					{t(
						"common.onCall.reviews.draft",
						"Not published yet. Publish the shift before documenting the employee's agreement.",
					)}
				</p>
			) : null}
		</li>
	);
}

/**
 * § 12 TzBfG on-call findings of the last four and the next eight weeks (the planning horizon,
 * #2195) in Settings → Contracts → Reviews & Conflicts (#1992), with the employee's agreements to
 * short-notice calls and to calls outside the on-call frame (#2134). Org admins only.
 */
export function OnCallReviewsSection({
	organizationId,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	readonly organizationId: string;
	/** Also list calls whose agreement is documented (current). */
	readonly includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	readonly showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const items = useQuery({
		queryKey: onCallReviewsQueryKey(organizationId),
		queryFn: async () => {
			const result = await listOnCallReviewItemsAction();
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
	});
	const shown = (items.data ?? []).filter(
		(item) => includeResolved || item.finding.acknowledgement?.status !== "current",
	);

	if (items.isPending || (items.isSuccess && shown.length === 0 && !showWhenEmpty)) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconPhoneCall aria-hidden="true" className="size-5" />
					{t("common.onCall.reviews.title", "On-call work (§ 12 TzBfG)")}
				</CardTitle>
				<CardDescription>
					{t(
						"common.onCall.reviews.scope",
						"Short-notice call-ins, calls outside the on-call time frame, calls below the minimum, weeks outside the call-off band and on-call terms with no time frame recorded in Z8, in the last four and the next eight weeks. Clocking is never blocked.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{items.isError ? (
					<p role="alert" className="text-destructive text-sm">
						{items.error.message}
					</p>
				) : shown.length === 0 ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t("common.onCall.reviews.empty", "No on-call findings to review.")}
					</div>
				) : (
					<ul className="space-y-2">
						{shown.map((item) => (
							<ReviewRow key={item.finding.id} organizationId={organizationId} item={item} />
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}
