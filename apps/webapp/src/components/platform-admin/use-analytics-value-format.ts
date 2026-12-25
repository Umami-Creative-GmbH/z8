"use client";

import { useTranslate } from "@tolgee/react";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";

export type AnalyticsValueFormat = (value: number | null, kind?: "currency") => string;

/** Formats a platform analytics count or euro amount in the app's language. */
export function useAnalyticsValueFormat(): AnalyticsValueFormat {
	const { t } = useTranslate();
	const locale = useFormattingLocale();

	return (value, kind) => {
		if (value === null) {
			return t("admin:admin.analytics.values.notAvailable", "Not available");
		}
		if (kind !== "currency") return new Intl.NumberFormat(locale).format(value);

		// Yearly kiosk seats cost €1.50, so MRR can carry cents (#886): show them instead of rounding.
		const fractionDigits = Number.isInteger(value) ? 0 : 2;
		return new Intl.NumberFormat(locale, {
			style: "currency",
			currency: "EUR",
			minimumFractionDigits: fractionDigits,
			maximumFractionDigits: fractionDigits,
		}).format(value);
	};
}
