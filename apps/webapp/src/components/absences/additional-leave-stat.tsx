"use client";

import { useTranslate } from "@tolgee/react";
import type { AdditionalLeave } from "@/lib/absences/severe-disability/additional-leave";

/**
 * The "Additional leave (§ 208 SGB IX)" figure of the admin balance (#2139). The server sends it
 * only to the employee and permission holders. A line fully offset by days HR stated were already
 * granted (#2140) shows a muted 0, with the stated days for a holder, or only that part is
 * included for anyone else.
 */
export function AdditionalLeaveStat({ additionalLeave }: { additionalLeave: AdditionalLeave }) {
	const { t } = useTranslate();
	const { days, alreadyGrantedDays, partlyAlreadyGranted } = additionalLeave;
	return (
		<div className="space-y-1">
			<div className="text-sm text-muted-foreground">
				{t("settings.vacation.employees.detail.additionalLeave", "Additional leave (§ 208 SGB IX)")}
			</div>
			<div
				className={`text-2xl font-bold tabular-nums ${days > 0 ? "text-success" : "text-muted-foreground"}`}
			>
				{days > 0 ? `+${days}` : days}
			</div>
			{alreadyGrantedDays ? (
				<div className="text-xs text-muted-foreground">
					{t(
						"settings.vacation.employees.detail.additionalLeaveAlreadyGranted",
						"{days} days already included in the allowance or adjustments",
						{ days: alreadyGrantedDays },
					)}
				</div>
			) : partlyAlreadyGranted ? (
				<div className="text-xs text-muted-foreground">
					{t(
						"settings.vacation.employees.detail.additionalLeavePartlyGranted",
						"Part of it is already included in the allowance or adjustments",
					)}
				</div>
			) : null}
		</div>
	);
}
