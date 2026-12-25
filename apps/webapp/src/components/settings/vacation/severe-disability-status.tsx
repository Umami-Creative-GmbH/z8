"use client";

import { IconLoader2, IconPencil, IconPlus, IconShieldHeart, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
	changeSevereDisabilityPeriod,
	getSevereDisabilityStatus,
	recordSevereDisabilityPeriod,
	removeSevereDisabilityPeriod,
} from "@/app/[locale]/(app)/settings/vacation/severe-disability-actions";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { AlreadyGrantedDaysSection } from "@/components/settings/vacation/severe-disability-already-granted";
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { runWithBusyState } from "../run-with-busy-state";
import { useDisplayContext } from "@/hooks/use-display-context";
import { SevereDisabilityLeaveDifferences } from "./severe-disability-leave-differences";
import type {
	SevereDisabilityDates,
	SevereDisabilityHistoryEntry,
	SevereDisabilityPeriodView,
	SevereDisabilityRefusalCode,
} from "@/lib/absences/severe-disability/types";
import { parseInstant, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";

const SEVERE_DISABILITY_REFUSALS = {
	not_found: [
		"settings.vacation.severeDisability.notFound",
		"The employee or period was not found.",
	],
	not_allowed: [
		"settings.vacation.severeDisability.notAllowed",
		"You do not have the permission to change the severe disability status.",
	],
	invalid_dates: [
		"settings.vacation.severeDisability.invalidDates",
		"Enter a valid-from date and a valid-until date that does not lie before it.",
	],
	overlap: [
		"settings.vacation.severeDisability.overlap",
		"The period overlaps another period of this employee.",
	],
	invalid_days: [
		"settings.vacation.severeDisability.alreadyGranted.daysInvalid",
		"Enter a number of days from 0 to 999.99, with at most two decimals.",
	],
	no_basis: [
		"settings.vacation.severeDisability.alreadyGranted.noBasis",
		"Already granted days need a severe disability period in that year and a custom allowance or manual adjustment of that year that could include them.",
	],
} satisfies RefusalMessages<SevereDisabilityRefusalCode>;

/**
 * The severe disability status of one employee (#2138, spec #2062): the periods in which a
 * recognised severe disability (§ 208 SGB IX) applies, and the record's history. Renders nothing
 * for a viewer without the severe disability permission: the server returns no record then.
 */
export function SevereDisabilityStatusCard({
	employeeId,
	onChanged,
}: {
	employeeId: string;
	onChanged?: () => void;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = queryKeys.vacationLeave.severeDisability(employeeId);
	const { data, isError, isFetching, refetch } = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await getSevereDisabilityStatus(employeeId);
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});
	const [editing, setEditing] = useState<SevereDisabilityPeriodView | "new" | null>(null);

	if (isError)
		return (
			<div className="max-w-xl">
				<SettingsLoadError
					message={t(
						"settings.vacation.severeDisability.loadFailed",
						"The severe disability status could not be loaded.",
					)}
					onRetry={() => void refetch()}
					isRetrying={isFetching}
				/>
			</div>
		);
	if (!data) return null;

	const changed = () => {
		void queryClient.invalidateQueries({ queryKey });
		// A backdated period can raise a difference in a committed leave year (#2141).
		void queryClient.invalidateQueries({
			queryKey: queryKeys.vacationLeave.severeDisabilityDifferences(employeeId),
		});
		onChanged?.();
	};

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconShieldHeart aria-hidden="true" className="size-5" />
					{t("settings.vacation.severeDisability.title", "Severe disability (§ 208 SGB IX)")}
				</CardTitle>
				<CardDescription>
					<span className="block font-medium text-foreground">
						{t("settings.vacation.severeDisability.employee", "Employee: {name}", {
							name: data.employeeName,
						})}
					</span>
					<EligibilityStatement />
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-6">
				{data.periods.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{t(
							"settings.vacation.severeDisability.empty",
							"No periods recorded. Without one, the employee gets no additional leave.",
						)}
					</p>
				) : (
					<ul className="divide-y rounded-md border">
						{data.periods.map((period) => (
							<li key={period.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
								<div className="text-sm">
									<p className="font-medium tabular-nums">
										<PeriodDates dates={period} />
									</p>
									<p className="text-muted-foreground">
										{t(
											"settings.vacation.severeDisability.lastChangedBy",
											"Last changed by {name}",
											{
												name: period.updatedByName ?? "—",
											},
										)}
									</p>
								</div>
								<Button
									type="button"
									size="sm"
									variant="outline"
									onClick={() => setEditing(period)}
								>
									<IconPencil aria-hidden="true" className="mr-2 size-4" />
									{t("settings.vacation.severeDisability.edit", "Edit")}
								</Button>
							</li>
						))}
					</ul>
				)}
				<Button type="button" variant="outline" onClick={() => setEditing("new")}>
					<IconPlus aria-hidden="true" className="mr-2 size-4" />
					{t("settings.vacation.severeDisability.add", "Add period")}
				</Button>
				<SevereDisabilityLeaveDifferences employeeId={employeeId} onDecided={onChanged} />
				<History entries={data.history} />
				<AlreadyGrantedDaysSection
					employeeId={employeeId}
					today={data.today}
					entries={data.alreadyGranted}
					history={data.alreadyGrantedHistory}
					onSaved={changed}
					onFailed={(result) =>
						toast.error(
							actionErrorMessage(t, result, SEVERE_DISABILITY_REFUSALS, [
								"settings.vacation.severeDisability.saveFailed",
								"The severe disability status could not be saved.",
							]),
						)
					}
				/>
			</CardContent>
			{editing ? (
				<SevereDisabilityPeriodPanel
					employeeId={employeeId}
					period={editing === "new" ? null : editing}
					today={data.today}
					onOpenChange={(open) => {
						if (!open) setEditing(null);
					}}
					onSaved={changed}
				/>
			) : null}
		</Card>
	);
}

/** Who qualifies: recognised severe disability only, never equal status. */
function EligibilityStatement() {
	const { t } = useTranslate();
	return (
		<span className="block space-y-1">
			<span className="block">
				{t(
					"settings.vacation.severeDisability.eligibility",
					"Only a recognised severe disability qualifies for additional leave under § 208 SGB IX.",
				)}
			</span>
			<span className="block">
				{t(
					"settings.vacation.severeDisability.equalStatusExcluded",
					"Equal status (Gleichstellung, § 151 Abs. 3 SGB IX) does not.",
				)}
			</span>
			<span className="block">
				{t(
					"settings.vacation.severeDisability.datesOnly",
					"Record the dates only: no degree of disability, diagnosis or document.",
				)}
			</span>
		</span>
	);
}

type Translate = ReturnType<typeof useTranslate>["t"];

/** A period's dates as text, in the viewer's locale; plain dates, no timezone. */
function periodText(t: Translate, locale: string, dates: SevereDisabilityDates): string {
	const from = formatPlainDate(parsePlainDate(dates.validFrom), locale, "dateMedium");
	if (dates.validUntil === null) {
		return t("settings.vacation.severeDisability.openEnded", "From {from}, open-ended", { from });
	}
	return t("settings.vacation.severeDisability.closed", "{from} to {until}", {
		from,
		until: formatPlainDate(parsePlainDate(dates.validUntil), locale, "dateMedium"),
	});
}

function PeriodDates({ dates }: { dates: SevereDisabilityDates }) {
	const { t } = useTranslate();
	const { locale } = useDisplayContext();
	return <>{periodText(t, locale, dates)}</>;
}

function History({ entries }: { entries: SevereDisabilityHistoryEntry[] }) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	if (entries.length === 0) return null;
	const actionLabel = (entry: SevereDisabilityHistoryEntry) => {
		switch (entry.action) {
			case "recorded":
				return t("settings.vacation.severeDisability.historyRecorded", "Recorded");
			case "changed":
				return t("settings.vacation.severeDisability.historyChanged", "Changed");
			case "removed":
				return t("settings.vacation.severeDisability.historyRemoved", "Deleted");
		}
	};
	return (
		<div className="space-y-2">
			<h3 className="text-sm font-medium">
				{t("settings.vacation.severeDisability.history", "History")}
			</h3>
			<ul className="space-y-1 text-sm">
				{entries.map((entry) => (
					<li key={entry.id} className="text-muted-foreground">
						<span className="font-medium text-foreground">{actionLabel(entry)}</span>
						{": "}
						{periodText(t, displayContext.locale, entry)}
						{entry.previous
							? ` ${t("settings.vacation.severeDisability.historyWas", "(was {dates})", {
									dates: periodText(t, displayContext.locale, entry.previous),
								})}`
							: null}
						{" · "}
						{t("settings.vacation.severeDisability.historyBy", "{name}, {date}", {
							name: entry.performedByName ?? "—",
							date: formatInstant(parseInstant(entry.at), displayContext, "dateMedium"),
						})}
					</li>
				))}
			</ul>
		</div>
	);
}

function SevereDisabilityPeriodPanel({
	employeeId,
	period,
	today,
	onOpenChange,
	onSaved,
}: {
	employeeId: string;
	period: SevereDisabilityPeriodView | null;
	today: string;
	onOpenChange: (open: boolean) => void;
	onSaved: () => void;
}) {
	const { t } = useTranslate();
	const validFromId = useId();
	const validUntilId = useId();
	const [busy, setBusy] = useState(false);
	const failed = (result: Parameters<typeof actionErrorMessage>[1]) =>
		toast.error(
			actionErrorMessage(t, result, SEVERE_DISABILITY_REFUSALS, [
				"settings.vacation.severeDisability.saveFailed",
				"The severe disability status could not be saved.",
			]),
		);
	const done = (message: string) => {
		toast.success(message);
		onSaved();
		onOpenChange(false);
	};

	const form = useForm({
		defaultValues: {
			validFrom: period?.validFrom ?? today,
			validUntil: period?.validUntil ?? "",
		},
		onSubmit: async ({ value }) => {
			const dates = { validFrom: value.validFrom, validUntil: value.validUntil || null };
			await runWithBusyState(setBusy, async () => {
				const result = period
					? await changeSevereDisabilityPeriod({ employeeId, periodId: period.id, ...dates })
					: await recordSevereDisabilityPeriod({ employeeId, ...dates });
				if (result.success) {
					done(t("settings.vacation.severeDisability.saved", "Severe disability period saved"));
				} else {
					failed(result);
				}
			});
		},
	});

	async function remove() {
		if (!period) return;
		await runWithBusyState(setBusy, async () => {
			const result = await removeSevereDisabilityPeriod({ employeeId, periodId: period.id });
			if (result.success) {
				done(t("settings.vacation.severeDisability.removed", "Severe disability period deleted"));
			} else {
				failed(result);
			}
		});
	}

	return (
		<ActionPanel open onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{period
							? t("settings.vacation.severeDisability.editTitle", "Edit severe disability period")
							: t("settings.vacation.severeDisability.addTitle", "Add severe disability period")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						<EligibilityStatement />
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
							name="validFrom"
							validators={{
								onSubmit: ({ value }) =>
									value
										? undefined
										: t(
												"settings.vacation.severeDisability.validFromRequired",
												"Enter the first day the status applies.",
											),
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor={validFromId}>
										{t("settings.vacation.severeDisability.validFrom", "Valid from")}
									</Label>
									<Input
										id={validFromId}
										type="date"
										required
										value={field.state.value}
										disabled={busy}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.vacation.severeDisability.validFromDescription",
											"The first day of the recognised status. It may lie in the past.",
										)}
									</p>
									{field.state.meta.errors.length > 0 ? (
										<p className="text-sm text-destructive">{field.state.meta.errors[0]}</p>
									) : null}
								</div>
							)}
						</form.Field>
						<form.Field
							name="validUntil"
							validators={{
								onSubmit: ({ value, fieldApi }) => {
									const from = fieldApi.form.getFieldValue("validFrom");
									return value && from && value < from
										? t(
												"settings.vacation.severeDisability.validUntilBeforeFrom",
												"The last day cannot lie before the first day.",
											)
										: undefined;
								},
							}}
						>
							{(field) => (
								<div className="space-y-2">
									<Label htmlFor={validUntilId}>
										{t("settings.vacation.severeDisability.validUntil", "Valid until (optional)")}
									</Label>
									<Input
										id={validUntilId}
										type="date"
										value={field.state.value}
										disabled={busy}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
									/>
									<p className="text-sm text-muted-foreground">
										{t(
											"settings.vacation.severeDisability.validUntilDescription",
											"The last eligible day. Leave it empty while the status has no known end.",
										)}
									</p>
									{field.state.meta.errors.length > 0 ? (
										<p className="text-sm text-destructive">{field.state.meta.errors[0]}</p>
									) : null}
								</div>
							)}
						</form.Field>
					</ActionPanelBody>
					<ActionPanelFooter className="flex flex-wrap justify-between gap-2">
						{period ? (
							<Button
								type="button"
								variant="destructive"
								disabled={busy}
								onClick={() => void remove()}
							>
								<IconTrash aria-hidden="true" className="mr-2 size-4" />
								{t("settings.vacation.severeDisability.delete", "Delete period")}
							</Button>
						) : (
							<span />
						)}
						<Button type="submit" disabled={busy}>
							{busy ? (
								<IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />
							) : null}
							{t("settings.vacation.severeDisability.save", "Save period")}
						</Button>
					</ActionPanelFooter>
				</form>
			</ActionPanelContent>
		</ActionPanel>
	);
}
