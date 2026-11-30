import type { useTranslate } from "@tolgee/react";
import type { DayOfWeek } from "@/lib/contracts/types";

/** The localized name of a weekday, for the contract editors. */
export function dayOfWeekLabel(day: DayOfWeek, t: ReturnType<typeof useTranslate>["t"]): string {
	switch (day) {
		case "monday":
			return t("settings.contracts.days.monday", "Monday");
		case "tuesday":
			return t("settings.contracts.days.tuesday", "Tuesday");
		case "wednesday":
			return t("settings.contracts.days.wednesday", "Wednesday");
		case "thursday":
			return t("settings.contracts.days.thursday", "Thursday");
		case "friday":
			return t("settings.contracts.days.friday", "Friday");
		case "saturday":
			return t("settings.contracts.days.saturday", "Saturday");
		case "sunday":
			return t("settings.contracts.days.sunday", "Sunday");
	}
}
