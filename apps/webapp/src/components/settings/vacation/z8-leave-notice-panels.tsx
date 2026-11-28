"use client";

import { IconLoader2, IconMailForward, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	discardZ8LeaveNotice,
	prepareZ8LeaveNotice,
	sendZ8LeaveNotice,
} from "@/app/[locale]/(app)/settings/vacation/z8-leave-notice-actions";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Z8LeaveNoticeDeliveryState } from "@/db/schema/vacation-leave-notice";
import { useDisplayContext } from "@/hooks/use-display-context";
import type { LeaveNoticeProposal } from "@/lib/absences/leave-notice-proposal";
import type { LeaveNoticeRefusalCode } from "@/lib/absences/leave-notice-refusal";
import type { Z8LeaveNoticeRecord } from "@/lib/absences/z8-leave-notice-store";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { LeaveNoticeCorrectionRecord } from "@/lib/absences/leave-notice-correction-store";
import { runWithBusyState } from "../run-with-busy-state";
import { LeaveNoticeCorrectionControl } from "./leave-notice-corrections";

type Refusals = RefusalMessages<LeaveNoticeRefusalCode>;

function FieldError({ errors }: { errors: readonly unknown[] }) {
	return errors.length > 0 ? (
		<p className="text-sm text-destructive" role="alert">
			{String(errors[0])}
		</p>
	) : null;
}

function useDeliveryStateLabel() {
	const { t } = useTranslate();
	return (state: Z8LeaveNoticeDeliveryState) =>
		({
			prepared: t("settings.vacation.leaveNotices.z8.state.prepared", "Awaiting your review"),
			discarded: t("settings.vacation.leaveNotices.z8.state.discarded", "Discarded"),
			queued: t("settings.vacation.leaveNotices.z8.state.queued", "Sending, not confirmed"),
			delivered: t("settings.vacation.leaveNotices.z8.state.delivered", "Delivered"),
			failed: t("settings.vacation.leaveNotices.z8.state.failed", "Delivery failed"),
			unknown: t("settings.vacation.leaveNotices.z8.state.unknown", "Delivery unknown"),
		})[state];
}

function DeliveryStateBadge({ state }: { state: Z8LeaveNoticeDeliveryState }) {
	const label = useDeliveryStateLabel()(state);
	if (state === "delivered") return <Badge variant="secondary">{label}</Badge>;
	if (state === "failed" || state === "unknown" || state === "queued")
		return (
			<Badge variant="outline" className="border-destructive/50 text-destructive">
				{label}
			</Badge>
		);
	return <Badge variant="outline">{label}</Badge>;
}

/**
 * The Z8 leave notices of one employee (#2083) in every delivery state. Only a delivered notice
 * establishes notice and can carry the documented opportunity to take leave.
 */
export function Z8LeaveNoticeList({
	notices,
	correctedNoticeIds,
	onReview,
	onAssess,
	onCorrect,
}: {
	notices: Z8LeaveNoticeRecord[];
	/** Delivered notices whose deadline HR corrected (#2086): kept as sent, but suspended. */
	correctedNoticeIds: ReadonlySet<string>;
	onReview: (notice: Z8LeaveNoticeRecord) => void;
	onAssess: (notice: Z8LeaveNoticeRecord) => void;
	onCorrect: (notice: Z8LeaveNoticeRecord) => void;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const date = (value: string) =>
		formatPlainDate(parsePlainDate(value), displayContext.locale, "dateMedium");
	const instant = (value: Date) =>
		formatInstant(instantFromDate(new Date(value)), displayContext, "dateTimeMedium");
	const deletedUser = t("settings.vacation.leaveNotices.deletedUser", "a deleted user");
	if (notices.length === 0) return null;
	return (
		<section className="space-y-3" aria-labelledby="z8-leave-notices-heading">
			<h3 id="z8-leave-notices-heading" className="text-sm font-medium">
				{t("settings.vacation.leaveNotices.z8.heading", "Sent through Z8")}
			</h3>
			<ul className="divide-y rounded-md border">
				{notices.map((notice) => (
					<li key={notice.id} className="space-y-2 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="font-medium">
								{t(
									"settings.vacation.leaveNotices.summary",
									"{days, plural, one {# day} other {# days}} of {year}, deadline {deadline}",
									{
										days: notice.days,
										year: notice.leaveYear,
										deadline: date(notice.deadlineDate),
									},
								)}
							</p>
							<DeliveryStateBadge state={notice.deliveryState} />
						</div>
						<p className="break-words text-sm text-muted-foreground">
							{t("settings.vacation.leaveNotices.z8.deadlineBasis", "Deadline basis: {basis}", {
								basis: notice.deadlineBasis,
							})}
						</p>
						<p className="text-sm text-muted-foreground">
							{notice.deliveredAt
								? t(
										"settings.vacation.leaveNotices.z8.deliveredAt",
										"Delivered to {email} on {date}",
										{ email: notice.recipientEmail, date: instant(notice.deliveredAt) },
									)
								: t(
										"settings.vacation.leaveNotices.z8.preparedBy",
										"Prepared by {name} on {date} for {email}",
										{
											name: notice.preparedByName ?? deletedUser,
											date: instant(notice.preparedAt),
											email: notice.recipientEmail,
										},
									)}
						</p>
						{notice.deliveryState === "failed" ||
						notice.deliveryState === "unknown" ||
						notice.deliveryState === "queued" ? (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.vacation.leaveNotices.z8.notEstablished",
									"Delivery is not confirmed, so this notice does not count. Prepare a new notice to try again.",
								)}
							</p>
						) : null}
						{notice.acknowledgedAt ? (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.vacation.leaveNotices.z8.acknowledged",
									"Acknowledged by the employee on {date}",
									{ date: instant(notice.acknowledgedAt) },
								)}
							</p>
						) : null}
						{notice.opportunity ? (
							<div className="rounded-md bg-muted/50 p-3 text-sm">
								<p className="break-words">{notice.opportunity.basis}</p>
								<p className="mt-1 text-xs text-muted-foreground">
									{t(
										"settings.vacation.leaveNotices.assessedBy",
										"Documented by {name} on {date}",
										{
											name: notice.opportunity.assessedByName ?? deletedUser,
											date: instant(notice.opportunity.assessedAt),
										},
									)}
								</p>
							</div>
						) : null}
						<div className="flex flex-wrap gap-2">
							{notice.deliveryState === "prepared" ? (
								<Button type="button" size="sm" onClick={() => onReview(notice)}>
									{t("settings.vacation.leaveNotices.z8.review", "Review and send")}
								</Button>
							) : (
								<Button type="button" size="sm" variant="ghost" onClick={() => onReview(notice)}>
									{t("settings.vacation.leaveNotices.z8.viewText", "View notice")}
								</Button>
							)}
							{notice.deliveryState === "delivered" &&
							!notice.opportunity &&
							!correctedNoticeIds.has(notice.id) ? (
								<Button type="button" size="sm" variant="outline" onClick={() => onAssess(notice)}>
									{t("settings.vacation.leaveNotices.documentOpportunity", "Document opportunity")}
								</Button>
							) : null}
							{notice.deliveryState === "delivered" ? (
								<LeaveNoticeCorrectionControl
									corrected={correctedNoticeIds.has(notice.id)}
									onCorrect={() => onCorrect(notice)}
								/>
							) : null}
						</div>
						{notice.correctionId ? (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.vacation.leaveNotices.correction.isCorrectedNotice",
									"Corrected notice: replaces a notice whose deadline was wrong.",
								)}
							</p>
						) : null}
					</li>
				))}
			</ul>
		</section>
	);
}

/**
 * HR has Z8 prepare a leave notice: picks a leave year with outstanding days, confirms the proposed
 * deadline (or another) and records its basis. The prepared notice opens for review.
 */
export function PrepareZ8LeaveNoticePanel({
	open,
	onOpenChange,
	employeeId,
	proposals: allProposals,
	correction,
	refusals,
	onPrepared,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	employeeId: string;
	proposals: LeaveNoticeProposal[];
	/** Preparing the corrected notice of this deadline correction (#2086). */
	correction: LeaveNoticeCorrectionRecord | null;
	refusals: Refusals;
	onPrepared: (notice: Z8LeaveNoticeRecord) => void;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const [loading, setLoading] = useState(false);
	// A corrected notice covers the correction's leave year and states its corrected deadline.
	const proposals = correction
		? allProposals
				.filter((proposal) => proposal.leaveYear === correction.leaveYear)
				.map((proposal) => ({ ...proposal, proposedDeadline: correction.correctedDeadlineDate }))
		: allProposals;
	const first = proposals[0];
	const form = useForm({
		defaultValues: {
			leaveYear: first ? String(first.leaveYear) : "",
			deadline: first?.proposedDeadline ?? "",
			deadlineBasis: "",
		},
		onSubmit: async ({ value }) => {
			await runWithBusyState(setLoading, async () => {
				const result = await prepareZ8LeaveNotice({
					employeeId,
					leaveYear: Number(value.leaveYear),
					deadline: value.deadline,
					deadlineBasis: value.deadlineBasis,
					correctionId: correction?.id ?? null,
				});
				if (result.success) {
					form.reset();
					onPrepared(result.data);
					onOpenChange(false);
				} else {
					toast.error(
						actionErrorMessage(t, result, refusals, [
							"settings.vacation.leaveNotices.z8.prepareFailed",
							"Failed to prepare the leave notice",
						]),
					);
				}
			});
		},
	});
	const required = t("settings.vacation.leaveNotices.required", "Required");

	return (
		<ActionPanel open={open} onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.vacation.leaveNotices.z8.prepareTitle", "Prepare a leave notice")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.leaveNotices.z8.prepareDescription",
							"Z8 writes the notice with the leave year's outstanding days, asks the employee to take them by the deadline and warns that they can lapse. You review it before it is sent.",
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
						{proposals.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.vacation.leaveNotices.z8.noProposals",
									"The employee has no outstanding days to give notice of.",
								)}
							</p>
						) : (
							<>
								<form.Field
									name="leaveYear"
									validators={{ onSubmit: ({ value }) => (value ? undefined : required) }}
								>
									{(field) => (
										<div className="space-y-2">
											<Label htmlFor="z8NoticeYear">
												{t("settings.vacation.leaveNotices.leaveYear", "Leave year")}
											</Label>
											<Select
												value={field.state.value}
												onValueChange={(value) => {
													field.handleChange(value);
													const proposal = proposals.find(
														(candidate) => String(candidate.leaveYear) === value,
													);
													if (proposal) form.setFieldValue("deadline", proposal.proposedDeadline);
												}}
											>
												<SelectTrigger id="z8NoticeYear">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													{proposals.map((proposal) => (
														<SelectItem key={proposal.leaveYear} value={String(proposal.leaveYear)}>
															{t(
																"settings.vacation.leaveNotices.z8.proposalOption",
																"{year}: {days, plural, one {# day} other {# days}} outstanding, proposed deadline {deadline}",
																{
																	year: proposal.leaveYear,
																	days: proposal.outstandingDays,
																	deadline: formatPlainDate(
																		parsePlainDate(proposal.proposedDeadline),
																		displayContext.locale,
																		"dateMedium",
																	),
																},
															)}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<FieldError errors={field.state.meta.errors} />
										</div>
									)}
								</form.Field>
								<form.Field
									name="deadline"
									validators={{ onSubmit: ({ value }) => (value ? undefined : required) }}
								>
									{(field) => (
										<div className="space-y-2">
											<Label htmlFor="z8NoticeDeadline">
												{t("settings.vacation.leaveNotices.z8.deadline", "Confirmed deadline")}
											</Label>
											<Input
												id="z8NoticeDeadline"
												type="date"
												readOnly={correction !== null}
												value={field.state.value}
												onChange={(event) => field.handleChange(event.target.value)}
												onBlur={field.handleBlur}
												aria-invalid={field.state.meta.errors.length > 0}
											/>
											<p className="text-xs text-muted-foreground">
												{t(
													"settings.vacation.leaveNotices.z8.deadlineHint",
													"Unused days can lapse after the end of this day in the organization's time zone.",
												)}
											</p>
											<FieldError errors={field.state.meta.errors} />
										</div>
									)}
								</form.Field>
								<form.Field
									name="deadlineBasis"
									validators={{
										onSubmit: ({ value }) =>
											value.trim()
												? undefined
												: t(
														"settings.vacation.leaveNotices.deadlineBasisRequired",
														"Record why this deadline applies to the noticed days.",
													),
									}}
								>
									{(field) => (
										<div className="space-y-2">
											<Label htmlFor="z8NoticeDeadlineBasis">
												{t(
													"settings.vacation.leaveNotices.z8.deadlineBasisLabel",
													"Basis for the deadline",
												)}
											</Label>
											<Textarea
												id="z8NoticeDeadlineBasis"
												rows={4}
												value={field.state.value}
												onChange={(event) => field.handleChange(event.target.value)}
												onBlur={field.handleBlur}
												aria-invalid={field.state.meta.errors.length > 0}
												placeholder={t(
													"settings.vacation.leaveNotices.z8.deadlineBasisPlaceholder",
													"For example: end of the statutory carryover period (§ 7 Abs. 3 BUrlG)",
												)}
											/>
											<FieldError errors={field.state.meta.errors} />
										</div>
									)}
								</form.Field>
							</>
						)}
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
						<Button type="submit" disabled={loading || proposals.length === 0}>
							{loading && <IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />}
							{t("settings.vacation.leaveNotices.z8.prepare", "Prepare notice")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}

/**
 * The exact text of a Z8 leave notice. A prepared notice can be sent now or discarded; HR decides
 * when. Sending happens once; only a confirmed delivery counts.
 */
export function ReviewZ8LeaveNoticePanel({
	notice,
	refusals,
	onOpenChange,
	onChanged,
}: {
	notice: Z8LeaveNoticeRecord;
	refusals: Refusals;
	onOpenChange: (open: boolean) => void;
	onChanged: () => void;
}) {
	const { t } = useTranslate();
	const deliveryStateLabel = useDeliveryStateLabel();
	const [busy, setBusy] = useState<"send" | "discard" | null>(null);
	const prepared = notice.deliveryState === "prepared";

	async function run(kind: "send" | "discard") {
		setBusy(kind);
		try {
			const result =
				kind === "send"
					? await sendZ8LeaveNotice({ noticeId: notice.id })
					: await discardZ8LeaveNotice({ noticeId: notice.id });
			if (!result.success) {
				toast.error(
					actionErrorMessage(t, result, refusals, [
						"settings.vacation.leaveNotices.z8.sendFailed",
						"Failed to update the leave notice",
					]),
				);
				return;
			}
			const state = result.data.deliveryState;
			if (state === "delivered")
				toast.success(t("settings.vacation.leaveNotices.z8.sent", "Leave notice delivered"));
			else if (state === "discarded")
				toast.success(t("settings.vacation.leaveNotices.z8.discarded", "Leave notice discarded"));
			else
				toast.error(
					t(
						"settings.vacation.leaveNotices.z8.notDelivered",
						"The leave notice was not delivered: {state}",
						{ state: deliveryStateLabel(state) },
					),
				);
			onChanged();
			onOpenChange(false);
		} finally {
			setBusy(null);
		}
	}

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>{notice.subject}</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.leaveNotices.z8.reviewDescription",
							"The notice exactly as it is sent to {email}. It cannot be changed; discard it and prepare a new one instead.",
							{ email: notice.recipientEmail },
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>
				<ActionPanelBody className="space-y-4">
					<DeliveryStateBadge state={notice.deliveryState} />
					<div
						className="whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-4 text-sm"
						lang={notice.locale}
					>
						{notice.bodyText}
					</div>
				</ActionPanelBody>
				<ActionPanelFooter>
					{prepared ? (
						<>
							<Button
								type="button"
								variant="outline"
								onClick={() => void run("discard")}
								disabled={busy !== null}
							>
								{busy === "discard" ? (
									<IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />
								) : (
									<IconTrash aria-hidden="true" className="mr-2 size-4" />
								)}
								{t("settings.vacation.leaveNotices.z8.discard", "Discard")}
							</Button>
							<Button type="button" onClick={() => void run("send")} disabled={busy !== null}>
								{busy === "send" ? (
									<IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />
								) : (
									<IconMailForward aria-hidden="true" className="mr-2 size-4" />
								)}
								{t("settings.vacation.leaveNotices.z8.send", "Send now")}
							</Button>
						</>
					) : (
						<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
							{t("common.close", "Close")}
						</Button>
					)}
				</ActionPanelFooter>
			</ActionPanelContent>
		</ActionPanel>
	);
}
