/**
 * Calendar Sync Module
 *
 * Provides calendar interoperability features:
 * - ICS feeds (per-user, per-team)
 * - Pushing approved absences to Google Calendar and Microsoft 365
 */

// Domain (pure functions)
export {
	generateAbsenceUID,
	generateICS,
	mapAbsenceStatusToICS,
	mapAbsencesToICSEvents,
	mapAbsenceToCalendarEvent,
	mapAbsenceToICSEvent,
} from "./domain";

// Providers
export {
	getCalendarProvider,
	getSupportedProviders,
	type ICalendarProvider,
	isProviderSupported,
} from "./providers";
// Types
export * from "./types";
