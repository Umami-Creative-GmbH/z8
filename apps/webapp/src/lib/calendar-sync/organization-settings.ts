import { eq } from "drizzle-orm";
import { organizationCalendarSettings } from "@/db/schema";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { CalendarProvider } from "./types";

/** What an organization allows its employees to do with calendar sync, and how synced events read. */
export interface CalendarSyncSettings {
	googleEnabled: boolean;
	microsoft365Enabled: boolean;
	icsFeedsEnabled: boolean;
	teamIcsFeedsEnabled: boolean;
	autoSyncOnApproval: boolean;
	/** Null uses the default title. */
	eventTitleTemplate: string | null;
	/** Null uses the default description. */
	eventDescriptionTemplate: string | null;
}

/** The organization's calendar settings; everything is on until an admin turns it off. */
export async function loadCalendarSyncSettings(
	db: Pick<DatabaseClient, "query">,
	organizationId: string,
): Promise<CalendarSyncSettings> {
	const settings = await db.query.organizationCalendarSettings.findFirst({
		where: eq(organizationCalendarSettings.organizationId, organizationId),
	});
	return {
		googleEnabled: settings?.googleEnabled ?? true,
		microsoft365Enabled: settings?.microsoft365Enabled ?? true,
		icsFeedsEnabled: settings?.icsFeedsEnabled ?? true,
		teamIcsFeedsEnabled: settings?.teamIcsFeedsEnabled ?? true,
		autoSyncOnApproval: settings?.autoSyncOnApproval ?? true,
		eventTitleTemplate: settings?.eventTitleTemplate ?? null,
		eventDescriptionTemplate: settings?.eventDescriptionTemplate ?? null,
	};
}

export function isProviderEnabled(
	settings: CalendarSyncSettings,
	provider: CalendarProvider,
): boolean {
	switch (provider) {
		case "google":
			return settings.googleEnabled;
		case "microsoft365":
			return settings.microsoft365Enabled;
		default:
			return false;
	}
}

export function isFeedTypeEnabled(
	settings: CalendarSyncSettings,
	feedType: "user" | "team",
): boolean {
	return feedType === "team" ? settings.teamIcsFeedsEnabled : settings.icsFeedsEnabled;
}
