"use client";

import { IconAlertCircle, IconCircleCheck } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import type { OwnCalendarConnectionsData } from "@/app/[locale]/(app)/settings/calendar-connections/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { ConnectionError, ConnectionResult } from "@/lib/calendar-sync/connection-result";
import { PersonalFeedCard, TeamFeedsCard } from "./calendar-feeds-cards";
import { CalendarProvidersCard } from "./calendar-providers-card";

type Translate = ReturnType<typeof useTranslate>["t"];

function connectionErrorText(t: Translate, error: ConnectionError): string {
	switch (error) {
		case "cancelled":
			return t(
				"settings.calendarConnections.result.cancelled",
				"The calendar was not connected because access was not allowed.",
			);
		case "expired":
			return t(
				"settings.calendarConnections.result.expired",
				"Connecting took too long. Start again.",
			);
		case "not_allowed":
			return t(
				"settings.calendarConnections.result.notAllowed",
				"The calendar was not connected because you do not have access to this organization.",
			);
		case "not_available":
			return t(
				"settings.calendarConnections.result.notAvailable",
				"Your organization does not offer this calendar.",
			);
		case "failed":
			return t(
				"settings.calendarConnections.result.failed",
				"The calendar could not be connected. Try again.",
			);
	}
}

/** The employee's own calendar connections and ICS feeds (#2470). */
export function CalendarConnectionsPanel({
	data,
	result,
}: {
	data: OwnCalendarConnectionsData;
	/** How the last attempt to connect ended, if the employee just came back from it. */
	result: ConnectionResult | null;
}) {
	const { t } = useTranslate();
	// The address keeps saying "connected" after a disconnect, so check that it still holds.
	const justConnected =
		result !== null &&
		"connected" in result &&
		data.providers.some((row) => row.provider === result.connected && row.connection);

	return (
		<div className="space-y-6">
			{justConnected ? (
				<Alert role="status">
					<IconCircleCheck className="size-4" aria-hidden="true" />
					<AlertDescription>
						{t("settings.calendarConnections.result.connected", "Your calendar is connected.")}
					</AlertDescription>
				</Alert>
			) : null}
			{result !== null && "error" in result ? (
				<Alert variant="destructive">
					<IconAlertCircle className="size-4" aria-hidden="true" />
					<AlertDescription>{connectionErrorText(t, result.error)}</AlertDescription>
				</Alert>
			) : null}
			<CalendarProvidersCard providers={data.providers} />
			<PersonalFeedCard personalFeed={data.personalFeed} />
			<TeamFeedsCard teamFeeds={data.teamFeeds} />
		</div>
	);
}
