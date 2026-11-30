/**
 * How the operative limit of a neutral work restriction (#2115) is worded, for planners and at clock-out:
 * never the law or the reason. Client-safe.
 */
import type { Translate } from "@/lib/organization-action/action-error-message";
import type { WorkRestrictionLimit } from "./types";

const LIMIT_TEXTS = {
	no_work: ["common.workRestriction.noWork", "no work may be planned in this period"],
	max_daily_hours: ["common.workRestriction.maxDailyHours", "at most {hours} hours on a day"],
	max_14_day_hours: [
		"common.workRestriction.max14DayHours",
		"at most {hours} hours in 14 consecutive days",
	],
	min_rest: ["common.workRestriction.minRest", "at least {hours} hours of uninterrupted rest"],
	no_evening_work: ["common.workRestriction.noEveningWork", "no work after 20:00"],
	no_night_work: ["common.workRestriction.noNightWork", "no work between 22:00 and 06:00"],
	no_sunday_holiday_work: [
		"common.workRestriction.noSundayHolidayWork",
		"no work on Sundays and public holidays",
	],
	monthly_average: [
		"common.workRestriction.monthlyAverage",
		"no more than the contractual weekly hours on monthly average",
	],
} as const satisfies Record<WorkRestrictionLimit, readonly [key: string, defaultValue: string]>;

/** The limit in the reader's language; its hours from `limitMinutes`. */
export function workRestrictionLimitText(
	restriction: WorkRestrictionLimit,
	limitMinutes: number,
	t: Translate,
	locale: string,
): string {
	const [key, text] = LIMIT_TEXTS[restriction];
	return t(key, text, {
		hours: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(limitMinutes / 60),
	});
}

/** The limit in English, for a message no reader's language is known for. */
export function workRestrictionLimitInEnglish(
	restriction: WorkRestrictionLimit,
	limitMinutes: number,
): string {
	return LIMIT_TEXTS[restriction][1].replace("{hours}", String(limitMinutes / 60));
}
