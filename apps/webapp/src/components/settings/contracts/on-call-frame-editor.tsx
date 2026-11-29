"use client";

import { IconPlus, IconTrash } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useId } from "react";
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
import { MAX_ON_CALL_FRAME_SLOTS, type OnCallFrameIssue } from "@/lib/statutory/on-call/frame";
import { draftRowsToOnCallFrame, type OnCallFrameDraftRow } from "./on-call-frame-draft";

const WEEKDAYS = ["1", "2", "3", "4", "5", "6", "7"] as const;

type Translate = ReturnType<typeof useTranslate>["t"];

function weekdayLabel(weekday: string, t: Translate): string {
	switch (weekday) {
		case "1":
			return t("settings.contracts.days.monday", "Monday");
		case "2":
			return t("settings.contracts.days.tuesday", "Tuesday");
		case "3":
			return t("settings.contracts.days.wednesday", "Wednesday");
		case "4":
			return t("settings.contracts.days.thursday", "Thursday");
		case "5":
			return t("settings.contracts.days.friday", "Friday");
		case "6":
			return t("settings.contracts.days.saturday", "Saturday");
		default:
			return t("settings.contracts.days.sunday", "Sunday");
	}
}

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
	const update = (index: number, patch: Partial<OnCallFrameDraftRow>) =>
		onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

	return (
		<fieldset
			className="space-y-3"
			aria-describedby={error ? `${id}-help ${errorId}` : `${id}-help`}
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
					{rows.map((row, index) => (
						// oxlint-disable-next-line react/no-array-index-key -- slots have no identity beyond their position
						<li key={index} className="flex flex-wrap items-end gap-2">
							<div className="space-y-1">
								<Label htmlFor={`${id}-${index}-weekday`} className="text-xs">
									{t("settings.contracts.onCallFrame.weekday", "Weekday")}
								</Label>
								<Select value={row.weekday} onValueChange={(weekday) => update(index, { weekday })}>
									<SelectTrigger id={`${id}-${index}-weekday`} className="w-36">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{WEEKDAYS.map((weekday) => (
											<SelectItem key={weekday} value={weekday}>
												{weekdayLabel(weekday, t)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							<div className="space-y-1">
								<Label htmlFor={`${id}-${index}-start`} className="text-xs">
									{t("settings.contracts.onCallFrame.from", "From")}
								</Label>
								<Input
									id={`${id}-${index}-start`}
									inputMode="numeric"
									placeholder="08:00"
									maxLength={5}
									className="w-24 tabular-nums"
									value={row.start}
									aria-invalid={Boolean(error)}
									onBlur={onBlur}
									onChange={(event) => update(index, { start: event.target.value })}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor={`${id}-${index}-end`} className="text-xs">
									{t("settings.contracts.onCallFrame.until", "Until")}
								</Label>
								<Input
									id={`${id}-${index}-end`}
									inputMode="numeric"
									placeholder="24:00"
									maxLength={5}
									className="w-24 tabular-nums"
									value={row.end}
									aria-invalid={Boolean(error)}
									onBlur={onBlur}
									onChange={(event) => update(index, { end: event.target.value })}
								/>
							</div>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label={t("settings.contracts.onCallFrame.removeSlot", "Remove slot")}
								onClick={() => onChange(rows.filter((_, i) => i !== index))}
							>
								<IconTrash className="size-4" aria-hidden="true" />
							</Button>
						</li>
					))}
				</ul>
			)}

			{error ? (
				<p id={errorId} role="alert" className="text-destructive text-sm">
					{error}
				</p>
			) : null}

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
