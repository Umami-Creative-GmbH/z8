import type { useTranslate } from "@tolgee/react";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * A neutral clock-out warning (#2115, #2117): that the work conflicts with a work restriction, and
 * the operative limit. Never the law or the reason.
 */
export function workRestrictionWarningMessage(
	warning: Pick<ComplianceWarning, "restriction" | "limitValue">,
	t: Translate,
	locale: string,
): string {
	const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
		warning.limitValue / 60,
	);
	switch (warning.restriction) {
		case "max_daily_hours":
			return t(
				"timeTracking.compliance.workRestrictionMaxDailyHours",
				"This work conflicts with a work restriction: at most {hours} hours on a day.",
				{ hours },
			);
		case "max_14_day_hours":
			return t(
				"timeTracking.compliance.workRestrictionMax14DayHours",
				"This work conflicts with a work restriction: at most {hours} hours in 14 consecutive days.",
				{ hours },
			);
		case "min_rest":
			return t(
				"timeTracking.compliance.workRestrictionMinRest",
				"This work conflicts with a work restriction: at least {hours} hours of uninterrupted rest.",
				{ hours },
			);
		case "no_evening_work":
			return t(
				"timeTracking.compliance.workRestrictionNoEveningWork",
				"This work conflicts with a work restriction: no work after 20:00.",
			);
		case "no_night_work":
			return t(
				"timeTracking.compliance.workRestrictionNoNightWork",
				"This work conflicts with a work restriction: no work between 22:00 and 06:00.",
			);
		case "no_sunday_holiday_work":
			return t(
				"timeTracking.compliance.workRestrictionNoSundayHolidayWork",
				"This work conflicts with a work restriction: no work on Sundays and public holidays.",
			);
		case "monthly_average":
			return t(
				"timeTracking.compliance.workRestrictionMonthlyAverage",
				"This work conflicts with a work restriction: no more than the contractual weekly hours on monthly average.",
			);
		case "no_work":
		case undefined:
			return t(
				"timeTracking.compliance.workRestriction",
				"This work conflicts with a work restriction: no work may be planned in this period.",
			);
	}
}
