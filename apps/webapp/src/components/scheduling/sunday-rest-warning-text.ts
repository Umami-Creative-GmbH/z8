import type { useTranslate } from "@tolgee/react";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * Planner text for adult ArbZG § 11 Sunday rest findings (#2123) in Scheduling and Staffing; null
 * for any other finding. Days only. A provisional finding says from which day no roster exists.
 */
export function sundayRestWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale = "en",
): string | null {
	if (finding.statutoryKind !== "arbzg_free_sundays_annual") return null;
	const worked = finding.summary.used?.value ?? 0;
	const workable = finding.summary.limit?.value ?? 0;
	const text =
		finding.summary.tier === "exceeded"
			? t(
					"scheduling:scheduling.statutory.sundayRest.annualUnreachable",
					"Free Sundays {year}: {worked} Sundays worked or planned, at most {workable} allow the annual minimum of free Sundays (§ 11 Abs. 1 ArbZG)",
					{ year: finding.subjectKey, worked, workable },
				)
			: t(
					"scheduling:scheduling.statutory.sundayRest.annualAtRisk",
					"Free Sundays {year}: {worked} of {workable} Sundays that can be worked are worked or planned",
					{ year: finding.subjectKey, worked, workable },
				);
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
