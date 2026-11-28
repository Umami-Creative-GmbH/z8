"use client";

import { IconArrowBackUp, IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import { correctLeaveNoticeDeadline } from "@/app/[locale]/(app)/settings/vacation/leave-notice-correction-actions";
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
import { Textarea } from "@/components/ui/textarea";
import { useDisplayContext } from "@/hooks/use-display-context";
import type {
	LeaveExpiryHistoryEntry,
	LeaveNoticeCorrectionRecord,
	LeaveNoticeCorrectionStatus,
} from "@/lib/absences/leave-notice-correction-store";
import type { LeaveNoticeRefusalCode } from "@/lib/absences/leave-notice-refusal";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import { runWithBusyState } from "../run-with-busy-state";

/** A delivered notice HR can correct: external, or Z8 with confirmed delivery. */
export interface CorrectableLeaveNotice {
	id: string;
	days: number;
	leaveYear: number;
	deadlineDate: string;
}

function useDate() {
	const displayContext = useDisplayContext();
	return {
		date: (value: string) =>
			formatPlainDate(parsePlainDate(value), displayContext.locale, "dateMedium"),
		instant: (value: Date) =>
			formatInstant(instantFromDate(new Date(value)), displayContext, "dateTimeMedium"),
	};
}

function FieldError({ errors }: { errors: readonly unknown[] }) {
	return errors.length > 0 ? (
		<p className="text-sm text-destructive" role="alert">
			{String(errors[0])}
		</p>
	) : null;
}

/**
 * HR confirms that a delivered notice stated the wrong deadline (#2086): the corrected deadline and
 * why it applies. The notice is kept as given but no longer lets days lapse; days it already
 * expired come back at once.
 */
export function CorrectLeaveNoticeDeadlinePanel({
	notice,
	refusals,
	onOpenChange,
	onCorrected,
}: {
	notice: CorrectableLeaveNotice;
	refusals: RefusalMessages<LeaveNoticeRefusalCode>;
	onOpenChange: (open: boolean) => void;
	onCorrected: () => void;
}) {
	const { t } = useTranslate();
	const { date } = useDate();
	const [loading, setLoading] = useState(false);
	const required = t("settings.vacation.leaveNotices.required", "Required");
	const form = useForm({
		defaultValues: { correctedDeadline: "", basis: "" },
		onSubmit: async ({ value }) => {
			await runWithBusyState(setLoading, async () => {
				const result = await correctLeaveNoticeDeadline({
					noticeId: notice.id,
					correctedDeadline: value.correctedDeadline,
					basis: value.basis,
				});
				if (result.success) {
					toast.success(
						result.data.restoredDays > 0
							? t(
									"settings.vacation.leaveNotices.correction.savedRestored",
									"Deadline corrected. {days, plural, one {# expired day was} other {# expired days were}} restored.",
									{ days: result.data.restoredDays },
								)
							: t(
									"settings.vacation.leaveNotices.correction.saved",
									"Deadline corrected. Expiry under the notice is suspended.",
								),
					);
					onCorrected();
					onOpenChange(false);
				} else {
					toast.error(
						actionErrorMessage(t, result, refusals, [
							"settings.vacation.leaveNotices.correction.failed",
							"Failed to correct the notice's deadline",
						]),
					);
				}
			});
		},
	});

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.vacation.leaveNotices.correction.title", "Correct the notice's deadline")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.vacation.leaveNotices.correction.description",
							"The notice for {days, plural, one {# day} other {# days}} of {year} stated {deadline}. The notice stays on record, but its days can no longer lapse under it. Days it already expired are restored at once. Give the employee a corrected notice with the corrected deadline and document their opportunity to take the days before expiry can resume.",
							{ days: notice.days, year: notice.leaveYear, deadline: date(notice.deadlineDate) },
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
						<form.Field
							name="correctedDeadline"
							validators={{ onSubmit: ({ value }) => (value ? undefined : required) }}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="correctedNoticeDeadline">
										{t(
											"settings.vacation.leaveNotices.correction.deadline",
											"Confirmed corrected deadline",
										)}
									</Label>
									<Input
										id="correctedNoticeDeadline"
										type="date"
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
							name="basis"
							validators={{
								onSubmit: ({ value }) =>
									value.trim()
										? undefined
										: t(
												"settings.vacation.leaveNotices.correction.basisRequired",
												"Record why the notice's deadline was wrong and the corrected one applies.",
											),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor="correctedNoticeBasis">
										{t(
											"settings.vacation.leaveNotices.correction.basis",
											"Why the deadline was wrong",
										)}
									</Label>
									<Textarea
										id="correctedNoticeBasis"
										rows={4}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										aria-invalid={field.state.meta.errors.length > 0}
										placeholder={t(
											"settings.vacation.leaveNotices.correction.basisPlaceholder",
											"For example: the employment contract carries leave until 30 September",
										)}
									/>
									<FieldError errors={field.state.meta.errors} />
								</div>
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
							{loading && <IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />}
							{t("settings.vacation.leaveNotices.correction.confirm", "Confirm correction")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}

/** "Correct deadline" for a delivered notice, or the badge of one already corrected. */
export function LeaveNoticeCorrectionControl({
	corrected,
	onCorrect,
}: {
	corrected: boolean;
	onCorrect: () => void;
}) {
	const { t } = useTranslate();
	if (corrected)
		return (
			<Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-400">
				{t("settings.vacation.leaveNotices.correction.suspended", "Deadline corrected: suspended")}
			</Badge>
		);
	return (
		<Button type="button" size="sm" variant="ghost" onClick={onCorrect}>
			<IconArrowBackUp aria-hidden="true" className="mr-2 size-4" />
			{t("settings.vacation.leaveNotices.correction.action", "Correct deadline")}
		</Button>
	);
}

function useCorrectionStatusLabel() {
	const { t } = useTranslate();
	return (status: LeaveNoticeCorrectionStatus) =>
		({
			awaiting_corrected_notice: t(
				"settings.vacation.leaveNotices.correction.status.awaitingNotice",
				"Corrected notice not given yet",
			),
			awaiting_opportunity: t(
				"settings.vacation.leaveNotices.correction.status.awaitingOpportunity",
				"Corrected notice given, opportunity not documented",
			),
			resolved: t(
				"settings.vacation.leaveNotices.correction.status.resolved",
				"Corrected notice in effect",
			),
		})[status];
}

/**
 * The deadline corrections of one employee's notices (#2086): what was wrong, the confirmed
 * corrected deadline, the days restored and whether the corrected notice and its opportunity
 * assessment are in place.
 */
export function LeaveNoticeCorrectionList({
	corrections,
	onRecordCorrectedNotice,
	onPrepareCorrectedNotice,
}: {
	corrections: LeaveNoticeCorrectionRecord[];
	onRecordCorrectedNotice: (correction: LeaveNoticeCorrectionRecord) => void;
	onPrepareCorrectedNotice: (correction: LeaveNoticeCorrectionRecord) => void;
}) {
	const { t } = useTranslate();
	const { date, instant } = useDate();
	const statusLabel = useCorrectionStatusLabel();
	const deletedUser = t("settings.vacation.leaveNotices.deletedUser", "a deleted user");
	if (corrections.length === 0) return null;
	return (
		<section className="space-y-3" aria-labelledby="leave-notice-corrections-heading">
			<h3 id="leave-notice-corrections-heading" className="text-sm font-medium">
				{t("settings.vacation.leaveNotices.correction.heading", "Deadline corrections")}
			</h3>
			<ul className="divide-y rounded-md border">
				{corrections.map((correction) => (
					<li key={correction.id} className="space-y-2 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="font-medium">
								{t(
									"settings.vacation.leaveNotices.correction.summary",
									"{year}: {original} corrected to {corrected}",
									{
										year: correction.leaveYear,
										original: date(correction.originalDeadlineDate),
										corrected: date(correction.correctedDeadlineDate),
									},
								)}
							</p>
							<Badge variant={correction.status === "resolved" ? "secondary" : "outline"}>
								{statusLabel(correction.status)}
							</Badge>
						</div>
						<p className="break-words text-sm">{correction.basis}</p>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.vacation.leaveNotices.correction.confirmedBy",
								"Confirmed by {name} on {date}",
								{
									name: correction.confirmedByName ?? deletedUser,
									date: instant(correction.confirmedAt),
								},
							)}
						</p>
						{correction.restoredDays > 0 ? (
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.vacation.leaveNotices.correction.restored",
									"{days, plural, one {# day} other {# days}} the notice had expired restored to leave year {year}.",
									{ days: correction.restoredDays, year: correction.leaveYear },
								)}
							</p>
						) : null}
						{correction.status === "awaiting_corrected_notice" ? (
							<div className="flex flex-wrap gap-2">
								<Button
									type="button"
									size="sm"
									onClick={() => onPrepareCorrectedNotice(correction)}
								>
									{t(
										"settings.vacation.leaveNotices.correction.prepareNotice",
										"Prepare corrected notice",
									)}
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() => onRecordCorrectedNotice(correction)}
								>
									{t(
										"settings.vacation.leaveNotices.correction.recordNotice",
										"Record corrected notice given outside Z8",
									)}
								</Button>
							</div>
						) : null}
					</li>
				))}
			</ul>
		</section>
	);
}

/**
 * The employee's leave expiry history (#2086): each expiry of carried leave, by a notice or a
 * deadline, and each reversal of an expiry under a corrected notice.
 */
export function LeaveExpiryHistoryList({ entries }: { entries: LeaveExpiryHistoryEntry[] }) {
	const { t } = useTranslate();
	const { date, instant } = useDate();
	if (entries.length === 0) return null;
	const describe = (entry: LeaveExpiryHistoryEntry) => {
		switch (entry.kind) {
			case "notice_expiry":
				return t(
					"settings.vacation.leaveNotices.history.noticeExpiry",
					"{days, plural, one {# day} other {# days}} of {year} expired under a notice with the deadline {deadline}",
					{ days: entry.days, year: entry.earningYear, deadline: date(entry.deadlineDate) },
				);
			case "deadline_expiry":
				return t(
					"settings.vacation.leaveNotices.history.deadlineExpiry",
					"{days, plural, one {# day} other {# days}} of {year} expired at their deadline",
					{ days: entry.days, year: entry.earningYear },
				);
			case "notice_expiry_reversal":
				return t(
					"settings.vacation.leaveNotices.history.reversal",
					"{days, plural, one {# day} other {# days}} of {year} restored after the notice's deadline was corrected to {deadline}; available in {intoYear}",
					{
						days: entry.days,
						year: entry.earningYear,
						deadline: date(entry.correctedDeadlineDate),
						intoYear: entry.restoredIntoYear,
					},
				);
		}
	};
	return (
		<section className="space-y-3" aria-labelledby="leave-expiry-history-heading">
			<h3 id="leave-expiry-history-heading" className="text-sm font-medium">
				{t("settings.vacation.leaveNotices.history.heading", "Expiry history")}
			</h3>
			<ol className="divide-y rounded-md border">
				{entries.map((entry) => (
					<li
						key={`${entry.kind}:${entry.id}`}
						className="flex flex-wrap justify-between gap-2 p-3 text-sm"
					>
						<span className="min-w-0 break-words">{describe(entry)}</span>
						<span className="text-muted-foreground tabular-nums">{instant(entry.at)}</span>
					</li>
				))}
			</ol>
		</section>
	);
}
