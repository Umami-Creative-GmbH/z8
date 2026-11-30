import type { useTranslate } from "@tolgee/react";
import type {
	StatutoryComplianceDomain,
	StatutoryComplianceFinding,
} from "@/lib/scheduling/compliance/types";
import type { TimeFormat } from "@/lib/user-preferences/time-format";
import { minijobWarningText } from "./minijob-warning-text";
import { onCallWarningText } from "./on-call-warning-text";
import { shortTermWarningText } from "./short-term-warning-text";
import { workingStudentWarningText } from "./working-student-warning-text";
import { youthProtectionWarningText } from "./youth-protection-warning-text";

type Translate = ReturnType<typeof useTranslate>["t"];

/** The statutory area a finding belongs to, as planners read it. */
export function statutoryDomainLabel(domain: StatutoryComplianceDomain, t: Translate): string {
	switch (domain) {
		case "minijob":
			return t("scheduling:scheduling.statutory.domain.minijob", "Minijob limit");
		case "short_term":
			return t("scheduling:scheduling.statutory.domain.shortTerm", "Short-term employment limit");
		case "working_student":
			return t("scheduling:scheduling.statutory.domain.workingStudent", "Working student limit");
		case "on_call":
			return t("scheduling:scheduling.statutory.domain.onCall", "On-call work (§ 12 TzBfG)");
		case "youth_protection":
			return t(
				"scheduling:scheduling.statutory.domain.youthProtection",
				"Youth protection (JArbSchG)",
			);
		case "apprenticeship":
			return t(
				"scheduling:scheduling.statutory.domain.apprenticeship",
				"Apprentice release (BBiG)",
			);
		case "arbzg_working_time":
			return t(
				"scheduling:scheduling.statutory.domain.arbzgWorkingTime",
				"Working-time average (§ 3 ArbZG)",
			);
		case "work_restriction":
			return t("scheduling:scheduling.statutory.domain.workRestriction", "Work restriction");
	}
}

/**
 * A neutral work restriction (#2115): that the work conflicts with one, and its operative limit.
 * Never the law or the reason, whoever reads it.
 */
function workRestrictionWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale: string,
): string | null {
	if (finding.domain !== "work_restriction") return null;
	const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
		(finding.summary.limit?.value ?? 0) / 60,
	);
	switch (finding.restriction) {
		case "no_work":
			return t(
				"scheduling:scheduling.statutory.workRestriction.noWork",
				"Conflicts with a work restriction: no work may be planned in this period",
			);
		case "max_daily_hours":
			return t(
				"scheduling:scheduling.statutory.workRestriction.maxDailyHours",
				"Conflicts with a work restriction: at most {hours} hours on a day",
				{ hours },
			);
		case "max_14_day_hours":
			return t(
				"scheduling:scheduling.statutory.workRestriction.max14DayHours",
				"Conflicts with a work restriction: at most {hours} hours in 14 consecutive days",
				{ hours },
			);
		case "min_rest":
			return t(
				"scheduling:scheduling.statutory.workRestriction.minRest",
				"Conflicts with a work restriction: at least {hours} hours of uninterrupted rest",
				{ hours },
			);
		case "no_evening_work":
			return t(
				"scheduling:scheduling.statutory.workRestriction.noEveningWork",
				"Conflicts with a work restriction: no work after 20:00",
			);
		case "no_night_work":
			return t(
				"scheduling:scheduling.statutory.workRestriction.noNightWork",
				"Conflicts with a work restriction: no work between 22:00 and 06:00",
			);
		case "no_sunday_holiday_work":
			return t(
				"scheduling:scheduling.statutory.workRestriction.noSundayHolidayWork",
				"Conflicts with a work restriction: no work on Sundays and public holidays",
			);
		case "monthly_average":
			return t(
				"scheduling:scheduling.statutory.workRestriction.monthlyAverage",
				"Conflicts with a work restriction: no more than the contractual weekly hours on monthly average",
			);
		default:
			return t(
				"scheduling:scheduling.statutory.workRestriction.generic",
				"Conflicts with a work restriction",
			);
	}
}

/**
 * Wage-free warning text for a statutory finding in Scheduling and Staffing. Monitors with a more
 * specific message add a `case` on `finding.statutoryKind` here (#1989–#1993). Earnings-derived
 * findings (Minijob) arrive with their tier only, so they read "approaching" or "exceeded".
 * `dayShownBeside`: the reader sees the finding's day or week next to the text, which then
 * leaves it out where it can.
 */
export function statutoryWarningText(
	finding: StatutoryComplianceFinding,
	t: Translate,
	locale = "en",
	timeFormat?: TimeFormat,
	options: { readonly dayShownBeside?: boolean } = {},
): string {
	const specific =
		workRestrictionWarningText(finding, t, locale) ?? // #2115
		minijobWarningText(finding, t) ?? // #1989
		shortTermWarningText(finding, t) ?? // #1990
		workingStudentWarningText(finding, t) ?? // #1991
		onCallWarningText(finding, t) ?? // #1992
		youthProtectionWarningText(finding, t, locale, timeFormat, options); // #1993
	if (specific) return specific;
	const area = statutoryDomainLabel(finding.domain, t);
	if (finding.summary.usedPercent !== undefined) {
		return t(
			"scheduling:scheduling.statutory.warningPercent",
			"{area}: {percent} % of the statutory limit",
			{ area, percent: finding.summary.usedPercent },
		);
	}
	switch (finding.summary.tier) {
		case "exceeded":
			return t(
				"scheduling:scheduling.statutory.warningExceeded",
				"{area}: statutory limit exceeded",
				{
					area,
				},
			);
		case "warning":
		case "critical":
			return t(
				"scheduling:scheduling.statutory.warningApproaching",
				"{area}: approaching the statutory limit",
				{ area },
			);
		default:
			return t("scheduling:scheduling.statutory.warning", "{area}: statutory limit at risk", {
				area,
			});
	}
}
