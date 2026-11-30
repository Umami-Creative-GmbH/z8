"use client";

import { useTranslate } from "@tolgee/react";
import { cn } from "@/lib/utils";

/**
 * What the employer confirms with `arbzg_night_worker` (#2129): a night worker in the sense of
 * § 2 Abs. 5 ArbZG, never a single night shift. It shortens the working-time average to the
 * night-worker window (§ 6 Abs. 2 ArbZG).
 */
export function NightWorkerNote({ id, className }: { id?: string; className?: string }) {
	const { t } = useTranslate();
	return (
		<p id={id} className={cn("text-muted-foreground text-xs", className)}>
			{t(
				"settings.contracts.arbzgNightWorker.shiftNote",
				"Confirm this only for employees who regularly work nights (shift work with night shifts, or night work on at least 48 days a year), not for a single night shift. Their working-time average is judged over 4 weeks; a 4-week window without a shift with more than two hours between 23:00 and 06:00 is judged over the standard 24 weeks.",
			)}
		</p>
	);
}
