"use client";

import { useTranslate } from "@tolgee/react";
import { useDisplayContext } from "@/hooks/use-display-context";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";

/**
 * How the leave notice views (#2082-#2086) show dates, instants and an author who no longer
 * exists, in the viewer's display context.
 */
export function useLeaveNoticeFormat() {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	return {
		/** An organization-local calendar date (`YYYY-MM-DD`). */
		date: (value: string) =>
			formatPlainDate(parsePlainDate(value), displayContext.locale, "dateMedium"),
		/** A recorded instant. */
		instant: (value: Date) =>
			formatInstant(instantFromDate(new Date(value)), displayContext, "dateTimeMedium"),
		deletedUser: t("settings.vacation.leaveNotices.deletedUser", "a deleted user"),
	};
}
