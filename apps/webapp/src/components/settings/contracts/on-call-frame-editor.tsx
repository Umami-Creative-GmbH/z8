"use client";

import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { DAY_OF_WEEK_ORDER } from "@/lib/contracts/custom-days";
import { MAX_ON_CALL_FRAME_SLOTS, type OnCallFrameIssue } from "@/lib/statutory/on-call/frame";
import { dayOfWeekLabel } from "./day-of-week-label";
import { draftRowsToOnCallFrame, type OnCallFrameDraftRow } from "./on-call-frame-draft";

type Translate = ReturnType<typeof useTranslate>["t"];

function frameIssueMessage(issue: OnCallFrameIssue, t: Translate): string {
	switch (issue) {
		case "on_call_frame_slots_overlap":
			return t(
				"settings.contracts.onCallFrame.errors.overlap",
				"Slots on the same weekday must not overlap. Slots that only touch are fine.",
			);
		case "too_many_on_call_frame_slots":
			return t(
				"settings.contracts.onCallFrame.errors.tooManySlots",
				"A time frame can have at most {max} slots.",
				{ max: MAX_ON_CALL_FRAME_SLOTS },
			);
		default:
			return t(
				"settings.contracts.onCallFrame.errors.invalidSlot",
				"Enter times as HH:MM with the start before the end, between 00:00 and 24:00. Split a frame that runs past midnight into two slots.",
			);
	}
}

/** Form-level check for the frame rows, for a TanStack field validator. */
export function validateOnCallFrameRows(
	rows: readonly OnCallFrameDraftRow[],
	t: Translate,
): string | undefined {
	const { issue } = draftRowsToOnCallFrame(rows);
	return issue ? frameIssueMessage(issue, t) : undefined;
}

/**
 * Editor for the § 12 Abs. 3 TzBfG on-call frame: weekly slots of reference days and hours in the
 * organization timezone. No rows means the frame is not recorded. `variant` tells the template
 * default apart from the employer-defined frame on an employee's terms.
 */
export function OnCallFrameEditor({
	variant,
	rows,
	onChange,
	onBlur,
	timezone,
	error,
}: {
	readonly variant: "template_default" | "employee";
	readonly rows: readonly OnCallFrameDraftRow[];
	readonly onChange: (rows: OnCallFrameDraftRow[]) => void;
	readonly onBlur?: () => void;
	readonly timezone: string;
	readonly error?: string;
}) {
	const { t } = useTranslate();
	const id = useId();
	const errorId = `${id}-error`;
	const affectedRows = error ? draftRowsToOnCallFrame(rows).issueRows : [];
	const update = (index: number, patch: Partial<OnCallFrameDraftRow>) =>
		onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

	return (
		<fieldset
			className="space-y-3"
			// An issue of certain rows describes those rows' fields, any other the whole frame.
			aria-describedby={error && affectedRows.length === 0 ? `${id}-help ${errorId}` : `${id}-help`}
		>
			<legend className="font-medium text-sm">
				{variant === "template_default"
					? t(
							"settings.contracts.onCallFrame.templateLegend",
							"Default time frame for calls (reference days and hours)",
						)
					: t(
							"settings.contracts.onCallFrame.employeeLegend",
							"Employer-defined time frame for calls (reference days and hours)",
						)}
			</legend>
			<div id={`${id}-help`} className="space-y-1 text-muted-foreground text-xs">
				<p>
					{variant === "template_default"
						? t(
								"settings.contracts.onCallFrame.templateHelp",
								"Copied into on-call terms created from this template. The employee's terms keep their own frame afterwards.",
							)
						: t(
								"settings.contracts.onCallFrame.employeeHelp",
								"The days and hours in which the employer may call this employee in (§ 12 Abs. 3 TzBfG). Calls outside it need the employee's agreement.",
							)}
				</p>
				<p>
					{t(
						"settings.contracts.onCallFrame.timezone",
						"Times in the organization timezone: {timezone}",
						{ timezone },
					)}
				</p>
			</div>

			{rows.length === 0 ? (
				<p className="text-sm">{t("settings.contracts.onCallFrame.notRecorded", "Not recorded")}</p>
			) : (
				<ul className="space-y-2">
					{rows.map((row, index) => {
						const affected = affectedRows.includes(index);
						const describedBy = affected ? errorId : undefined;
						return (
							// oxlint-disable-next-line react/no-array-index-key -- slots have no identity beyond their position
							<li key={index} className="flex flex-wrap items-end gap-2">
								<TFormItem className="gap-1">
									<TFormLabel hasError={affected} className="text-xs">
										{t("settings.contracts.onCallFrame.weekday", "Weekday")}
									</TFormLabel>
									<Select
										value={row.weekday}
										onValueChange={(weekday) => update(index, { weekday })}
									>
										<TFormControl hasError={affected} aria-describedby={describedBy}>
											<SelectTrigger className="w-36">
												<SelectValue />
											</SelectTrigger>
										</TFormControl>
										<SelectContent>
											{DAY_OF_WEEK_ORDER.map((day, position) => (
												<SelectItem key={day} value={String(position + 1)}>
													{dayOfWeekLabel(day, t)}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</TFormItem>
								<TFormItem className="gap-1">
									<TFormLabel hasError={affected} className="text-xs">
										{t("settings.contracts.onCallFrame.from", "From")}
									</TFormLabel>
									<TFormControl hasError={affected} aria-describedby={describedBy}>
										<Input
											inputMode="numeric"
											placeholder="08:00"
											maxLength={5}
											className="w-24 tabular-nums"
											value={row.start}
											onBlur={onBlur}
											onChange={(event) => update(index, { start: event.target.value })}
										/>
									</TFormControl>
								</TFormItem>
								<TFormItem className="gap-1">
									<TFormLabel hasError={affected} className="text-xs">
										{t("settings.contracts.onCallFrame.until", "Until")}
									</TFormLabel>
									<TFormControl hasError={affected} aria-describedby={describedBy}>
										<Input
											inputMode="numeric"
											placeholder="24:00"
											maxLength={5}
											className="w-24 tabular-nums"
											value={row.end}
											onBlur={onBlur}
											onChange={(event) => update(index, { end: event.target.value })}
										/>
									</TFormControl>
								</TFormItem>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={t(
										"settings.contracts.onCallFrame.removeSlot",
										"Remove slot {number} ({day})",
										{
											number: index + 1,
											day: dayOfWeekLabel(DAY_OF_WEEK_ORDER[Number(row.weekday) - 1], t),
										},
									)}
									onClick={() => onChange(rows.filter((_, i) => i !== index))}
								>
									<IconTrash className="size-4" aria-hidden="true" />
								</Button>
							</li>
						);
					})}
				</ul>
			)}

			<TFormMessage id={errorId}>{error}</TFormMessage>

			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={() => onChange([...rows, { weekday: "1", start: "", end: "" }])}
			>
				<IconPlus className="size-4" aria-hidden="true" />
				{t("settings.contracts.onCallFrame.addSlot", "Add slot")}
			</Button>
		</fieldset>
	);
}
