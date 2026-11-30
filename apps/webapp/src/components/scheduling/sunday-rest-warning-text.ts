import type { useTranslate } from "@tolgee/react";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * Planner text for adult ArbZG § 11 Sunday rest findings (#2123, #2124, #2126) in Scheduling and Staffing;
 * null for any other finding. Days only. A provisional annual finding says from which day no
 * roster exists; a provisional replacement finding names the first day without a roster it rests on
 * (Scheduling may cover days after it, and it may lie before the worked day's window).
 */
export function sundayRestWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale = "en",
): string | null {
	if (
		finding.statutoryKind === "arbzg_sunday_replacement_missing" ||
		finding.statutoryKind === "arbzg_holiday_replacement_missing"
	) {
		return replacementWarningText(finding, t, locale);
	}
	if (finding.statutoryKind === "arbzg_replacement_rest_adjacency") {
		return replacementRestWarningText(finding, t, locale);
	}
	if (finding.statutoryKind !== "arbzg_free_sundays_annual") return null;
	const worked = finding.summary.used?.value ?? 0;
	const workable = finding.summary.limit?.value ?? 0;
	const text =
		finding.summary.tier === "exceeded"
			? t(
					"scheduling:scheduling.statutory.sundayRest.annualUnreachable",
					"Free Sundays {year}: {worked} Sundays worked or planned, at most {workable} allow the annual minimum of free Sundays ({reference})",
					{ year: finding.subjectKey, worked, workable, reference: finding.legalReference },
				)
			: t(
					"scheduling:scheduling.statutory.sundayRest.annualAtRisk",
					"Free Sundays {year}: {worked} of {workable} Sundays that can be worked are worked or planned",
					{ year: finding.subjectKey, worked, workable },
				);
	return provisionalText(finding, text, t, locale);
}

/** A worked Sunday or public holiday without its own replacement rest day (§ 11 Abs. 3 ArbZG). */
function replacementWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale: string,
): string {
	const worked = formatPlainDate(parsePlainDate(finding.subjectKey), locale, "dateMedium");
	const sunday = finding.statutoryKind === "arbzg_sunday_replacement_missing";
	if (finding.provisional) {
		const text = sunday
			? t(
					"scheduling:scheduling.statutory.sundayRest.sundayReplacementUnplanned",
					"Sunday {date} worked: no replacement rest day planned yet",
					{ date: worked },
				)
			: t(
					"scheduling:scheduling.statutory.sundayRest.holidayReplacementUnplanned",
					"Public holiday {date} worked: no replacement rest day planned yet",
					{ date: worked },
				);
		return replacementProvisionalText(finding, text, t, locale);
	}
	return sunday
		? t(
				"scheduling:scheduling.statutory.sundayRest.sundayReplacementMissing",
				"Sunday {date} worked: no free Monday–Saturday is left as its replacement rest day ({reference})",
				{ date: worked, reference: finding.legalReference },
			)
		: t(
				"scheduling:scheduling.statutory.sundayRest.holidayReplacementMissing",
				"Public holiday {date} worked: no free Monday–Saturday is left as its replacement rest day ({reference})",
				{ date: worked, reference: finding.legalReference },
			);
}

/** A worked day without a replacement day that has the daily rest beside it (§ 11 Abs. 4 ArbZG). */
function replacementRestWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale: string,
): string {
	const day = parsePlainDate(finding.subjectKey);
	const values = {
		date: formatPlainDate(day, locale, "dateMedium"),
		hours: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
			(finding.summary.limit?.value ?? 0) / 60,
		),
		reference: finding.legalReference,
	};
	const sunday = day.dayOfWeek === 7;
	if (finding.provisional) {
		const text = sunday
			? t(
					"scheduling:scheduling.statutory.sundayRest.sundayReplacementRestUnplanned",
					"Sunday {date} worked: no replacement rest day with {hours} hours of uninterrupted rest directly before or after it is planned yet",
					values,
				)
			: t(
					"scheduling:scheduling.statutory.sundayRest.holidayReplacementRestUnplanned",
					"Public holiday {date} worked: no replacement rest day with {hours} hours of uninterrupted rest directly before or after it is planned yet",
					values,
				);
		return replacementProvisionalText(finding, text, t, locale);
	}
	return sunday
		? t(
				"scheduling:scheduling.statutory.sundayRest.sundayReplacementRestMissing",
				"Sunday {date} worked: no replacement rest day with {hours} hours of uninterrupted rest directly before or after it is left ({reference})",
				values,
			)
		: t(
				"scheduling:scheduling.statutory.sundayRest.holidayReplacementRestMissing",
				"Public holiday {date} worked: no replacement rest day with {hours} hours of uninterrupted rest directly before or after it is left ({reference})",
				values,
			);
}

function replacementProvisionalText(
	finding: StatutoryComplianceFinding,
	text: string,
	t: Translate,
	locale: string,
): string {
	if (!finding.evidence) return text;
	return t(
		"scheduling:scheduling.statutory.sundayRest.replacementProvisional",
		"{text} (provisional: rests on days without a roster, the first on {date})",
		{
			text,
			date: formatPlainDate(parsePlainDate(finding.evidence.endExclusive), locale, "dateMedium"),
		},
	);
}

function provisionalText(
	finding: StatutoryComplianceFinding,
	text: string,
	t: Translate,
	locale: string,
): string {
	if (!finding.provisional || !finding.evidence) return text;
	return t(
		"scheduling:scheduling.statutory.sundayRest.provisional",
		"{text} (provisional: no roster from {date})",
		{
			text,
			date: formatPlainDate(parsePlainDate(finding.evidence.endExclusive), locale, "dateMedium"),
		},
	);
}
