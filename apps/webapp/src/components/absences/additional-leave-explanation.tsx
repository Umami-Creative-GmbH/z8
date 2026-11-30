"use client";
import { useTolgee, useTranslate } from "@tolgee/react";
import type { AdditionalLeave } from "@/lib/absences/severe-disability/additional-leave";

/**
 * The "Additional leave (§ 208 SGB IX)" line of a vacation balance (#2139). The server sets
 * `additionalLeave` only for the employee and holders of the severe disability permission, so
 * everyone else sees no line, only the totals that include it.
 */
export function AdditionalLeaveExplanation({
	additionalLeave,
	className,
}: {
	additionalLeave?: AdditionalLeave;
	className?: string;
}) {
	const { t } = useTranslate();
	const tolgee = useTolgee(["language"]);
	if (!additionalLeave) return null;
	const days = new Intl.NumberFormat(tolgee.getLanguage() || "en").format(additionalLeave.days);
	return (
		<p className={className ?? "text-xs text-muted-foreground"}>
			{t(
				"common:vacationBalance.additionalLeave",
				"Additional leave (§ 208 SGB IX): {days} days included",
				{ days },
			)}
		</p>
	);
}
