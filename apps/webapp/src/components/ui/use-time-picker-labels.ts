"use client";

import { useTranslate } from "@tolgee/react";
import type { LabelsOptions } from "timepicker-ui";

/**
 * Every text and screen reader name the clock picker can show with `TimeInput`'s options. It has no
 * seconds, range, time zone, clear button or keyboard view, so their labels are left out.
 */
export function useTimePickerLabels(dayPeriods: { AM: string; PM: string }): LabelsOptions {
	const { t } = useTranslate();
	const selected = (period: string) =>
		t("common.timeInput.periodSelected", "{period} selected", { period });

	return {
		am: dayPeriods.AM,
		pm: dayPeriods.PM,
		clockTitle: t("common.timeInput.title", "Select time"),
		hour: t("common.timeInput.hour", "Hour"),
		minute: t("common.timeInput.minute", "Minute"),
		cancel: t("common.cancel", "Cancel"),
		ok: t("common.timeInput.confirm", "OK"),
		timeFields: t("common.timeInput.timeFields", "Time"),
		period: t("common.timeInput.period", "Period"),
		clock: t("common.timeInput.clock", "Clock"),
		// The picker fills in the numbers, so its own placeholders pass through the translation.
		valueText: t("common.timeInput.valueOfCount", "{value} of {count}", {
			value: "{value}",
			count: "{count}",
		}),
		announceAmSelected: selected(dayPeriods.AM),
		announcePmSelected: selected(dayPeriods.PM),
		invalidTimeFormat: t("common.timeInput.invalidFormat", "Invalid time format"),
	};
}
