"use client";

import { IconLock } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import type { DateRange } from "@/app/[locale]/(app)/scheduling/types";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Button } from "@/components/ui/button";
import type { ScheduleStatutoryFindings } from "@/lib/statutory/scheduling/findings-list";
import { StatutoryFindingsList } from "./statutory-findings-list";

interface PublishBlockedDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	statutoryFindings: ScheduleStatutoryFindings | null;
	dateRange: DateRange;
}

/**
 * The publish block's refusal (#2026), naming no law (#2115): which employee, which limit and which day blocks
 * publishing, so the planner knows what to change. Every blocking finding concerns a planned
 * shift, so each links to the employee's shifts, also one the calendar has not loaded yet (e.g.
 * another planner's new draft).
 */
export function PublishBlockedDialog({
	open,
	onOpenChange,
	statutoryFindings,
	dateRange,
}: PublishBlockedDialogProps) {
	const { t } = useTranslate();
	if (!statutoryFindings) {
		return null;
	}

	return (
		<ActionPanel open={open} onOpenChange={onOpenChange}>
			<ActionPanelContent>
				<ActionPanelHeader>
					<ActionPanelTitle className="flex items-center gap-2">
						<IconLock className="size-5 text-destructive" aria-hidden="true" />
						{t("scheduling:scheduling.statutory.findings.blockedTitle", "Publishing refused")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"scheduling.scheduler.publish.limitsBlocked",
							"Some shifts break a statutory limit or conflict with a work restriction. Change or reassign the shifts before publishing; some statutory limits allow an acknowledged sector exception.",
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>

				<ActionPanelBody>
					<StatutoryFindingsList
						findings={statutoryFindings}
						dateRange={dateRange}
						onShiftLinkClick={() => onOpenChange(false)}
						label={t(
							"scheduling:scheduling.statutory.findings.blockingListLabel",
							"Findings that block publishing",
						)}
					/>
				</ActionPanelBody>

				<ActionPanelFooter>
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
						{t("scheduling:scheduling.statutory.findings.close", "Close")}
					</Button>
				</ActionPanelFooter>
			</ActionPanelContent>
		</ActionPanel>
	);
}
