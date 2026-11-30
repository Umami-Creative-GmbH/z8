"use client";

import { IconLoader2, IconPencil, IconPlus } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { setSevereDisabilityAlreadyGrantedDays } from "@/app/[locale]/(app)/settings/vacation/severe-disability-actions";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { runWithBusyState } from "../run-with-busy-state";
import { useDisplayContext } from "@/hooks/use-display-context";
import type {
	AlreadyGrantedDaysView,
	AlreadyGrantedHistoryEntry,
} from "@/lib/absences/severe-disability/types";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import type { actionErrorMessage } from "@/lib/organization-action/action-error-message";

type ActionFailure = Parameters<typeof actionErrorMessage>[1];

/** 0 to 999.99 days, at most two decimals, as typed. */
const DAYS_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/;

/**
 * The days of additional leave HR states a leave year's custom allowance or manual adjustments
 * already include (#2140), on the severe disability card. Only the days stated here count; the
 * balance subtracts them from that year's additional leave, never below 0.
 */
export function AlreadyGrantedDaysSection({
	employeeId,
	today,
	entries,
	history,
	onSaved,
	onFailed,
}: {
	employeeId: string;
	/** Today in the organization's timezone; its year is the form's default leave year. */
	today: string;
	entries: AlreadyGrantedDaysView[];
	history: AlreadyGrantedHistoryEntry[];
	onSaved: () => void;
	onFailed: (result: ActionFailure) => void;
}) {
	const { t } = useTranslate();
	const { locale } = useDisplayContext();
	const [editing, setEditing] = useState<AlreadyGrantedDaysView | "new" | null>(null);
	const number = new Intl.NumberFormat(locale);

	return (
		<section className="space-y-3">
			<div className="space-y-1">
				<h3 className="text-sm font-medium">
					{t("settings.vacation.severeDisability.alreadyGranted.title", "Already granted days")}
				</h3>
				<AlreadyGrantedStatement />
			</div>
			{entries.length > 0 ? (
				<ul className="divide-y rounded-md border">
					{entries.map((entry) => (
						<li
							key={entry.leaveYear}
							className="flex flex-wrap items-center justify-between gap-2 p-3"
						>
							<div className="text-sm">
								<p className="font-medium tabular-nums">
									{t(
										"settings.vacation.severeDisability.alreadyGranted.entry",
										"{year}: {days} days already granted",
										{ year: String(entry.leaveYear), days: number.format(entry.days) },
									)}
								</p>
								<p className="text-muted-foreground">
									{t("settings.vacation.severeDisability.lastChangedBy", "Last changed by {name}", {
										name: entry.updatedByName ?? "—",
									})}
								</p>
							</div>
							<Button type="button" size="sm" variant="outline" onClick={() => setEditing(entry)}>
								<IconPencil aria-hidden="true" className="mr-2 size-4" />
								{t("settings.vacation.severeDisability.edit", "Edit")}
							</Button>
						</li>
					))}
				</ul>
			) : null}
			<Button type="button" variant="outline" onClick={() => setEditing("new")}>
				<IconPlus aria-hidden="true" className="mr-2 size-4" />
				{t("settings.vacation.severeDisability.alreadyGranted.add", "State already granted days")}
			</Button>
			<AlreadyGrantedHistory entries={history} />
			{editing ? (
				<AlreadyGrantedPanel
					employeeId={employeeId}
					entry={editing === "new" ? null : editing}
					defaultYear={Number(today.slice(0, 4))}
					onOpenChange={(open) => {
						if (!open) setEditing(null);
					}}
					onSaved={onSaved}
					onFailed={onFailed}
				/>
			) : null}
		</section>
	);
}

function AlreadyGrantedStatement() {
	const { t } = useTranslate();
	return (
		// A span: the action panel's description is a paragraph already.
		<span className="block text-sm text-muted-foreground">
			{t(
				"settings.vacation.severeDisability.alreadyGranted.description",
				"If a custom allowance or manual adjustment of a leave year already includes additional leave, state those days here. They are subtracted from that year's additional leave, never below 0. Only the days you state here count, never a matching number of days elsewhere.",
			)}
		</span>
	);
}

function AlreadyGrantedHistory({ entries }: { entries: AlreadyGrantedHistoryEntry[] }) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	if (entries.length === 0) return null;
	const number = new Intl.NumberFormat(displayContext.locale);
	return (
		<ul className="space-y-1 text-sm">
			{entries.map((entry) => (
				<li key={entry.id} className="text-muted-foreground">
					{t(
						"settings.vacation.severeDisability.alreadyGranted.historyEntry",
						"{year}: {days} days (was {previous})",
						{
							year: String(entry.leaveYear),
							days: number.format(entry.days),
							previous: number.format(entry.previousDays),
						},
					)}
					{" · "}
					{t("settings.vacation.severeDisability.historyBy", "{name}, {date}", {
						name: entry.performedByName ?? "—",
						date: formatInstant(parseInstant(entry.at), displayContext, "dateMedium"),
					})}
				</li>
			))}
		</ul>
	);
}

function AlreadyGrantedPanel({
	employeeId,
	entry,
	defaultYear,
	onOpenChange,
	onSaved,
	onFailed,
}: {
	employeeId: string;
	entry: AlreadyGrantedDaysView | null;
	defaultYear: number;
	onOpenChange: (open: boolean) => void;
	onSaved: () => void;
	onFailed: (result: ActionFailure) => void;
}) {
	const { t } = useTranslate();
	const yearId = useId();
	const daysId = useId();
	const [busy, setBusy] = useState(false);

	const form = useForm({
		defaultValues: {
			leaveYear: String(entry?.leaveYear ?? defaultYear),
			days: entry ? String(entry.days) : "",
		},
		onSubmit: async ({ value }) => {
			await runWithBusyState(setBusy, async () => {
				const result = await setSevereDisabilityAlreadyGrantedDays({
					employeeId,
					leaveYear: Number(value.leaveYear),
					days: Number(value.days),
				});
				if (result.success) {
					toast.success(
						t(
							"settings.vacation.severeDisability.alreadyGranted.saved",
							"Already granted days saved",
						),
					);
					onSaved();
					onOpenChange(false);
				} else {
					onFailed(result);
				}
			});
		},
	});

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t(
							"settings.vacation.severeDisability.alreadyGranted.panelTitle",
							"Already granted additional leave",
						)}
					</ActionPanelTitle>
					<ActionPanelDescription>
						<AlreadyGrantedStatement />
					</ActionPanelDescription>
				</ActionPanelHeader>
				<form
					// The form's own messages, not the browser's, for the year and days ranges.
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						void form.handleSubmit();
					}}
					className="flex min-h-0 flex-1 flex-col"
				>
					<ActionPanelBody className="space-y-5">
						<form.Field
							name="leaveYear"
							validators={{
								// The database's range, so the year error shows here instead of a refusal.
								onSubmit: ({ value }) =>
									/^\d{4}$/.test(value) && Number(value) >= 1900
										? undefined
										: t(
												"settings.vacation.severeDisability.alreadyGranted.yearInvalid",
												"Enter a leave year such as 2026.",
											),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor={yearId}>
										{t("settings.vacation.severeDisability.alreadyGranted.leaveYear", "Leave year")}
									</Label>
									<Input
										id={yearId}
										type="number"
										inputMode="numeric"
										min={1900}
										max={9999}
										step={1}
										required
										value={field.state.value}
										disabled={busy || entry !== null}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
									{field.state.meta.errors.length > 0 ? (
										<p className="text-sm text-destructive">{field.state.meta.errors[0]}</p>
									) : null}
								</div>
							)}
						</form.Field>
						<form.Field
							name="days"
							validators={{
								// On the text, before converting: 0.000000001 would otherwise pass, round to 0
								// on the server and clear the statement (#2140 review).
								onSubmit: ({ value }) =>
									DAYS_PATTERN.test(value.trim())
										? undefined
										: t(
												"settings.vacation.severeDisability.alreadyGranted.daysInvalid",
												"Enter a number of days from 0 to 999.99, with at most two decimals.",
											),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor={daysId}>
										{t(
											"settings.vacation.severeDisability.alreadyGranted.days",
											"Days already granted",
										)}
									</Label>
									<Input
										id={daysId}
										type="number"
										inputMode="decimal"
										min={0}
										max={999.99}
										step={0.01}
										required
										value={field.state.value}
										disabled={busy}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.vacation.severeDisability.alreadyGranted.daysDescription",
											"Enter 0 to remove the statement for this year.",
										)}
									</p>
									{field.state.meta.errors.length > 0 ? (
										<p className="text-sm text-destructive">{field.state.meta.errors[0]}</p>
									) : null}
								</div>
							)}
						</form.Field>
					</ActionPanelBody>
					<ActionPanelFooter className="flex justify-end gap-2">
						<Button type="submit" disabled={busy}>
							{busy ? (
								<IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />
							) : null}
							{t("settings.vacation.severeDisability.alreadyGranted.save", "Save days")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
