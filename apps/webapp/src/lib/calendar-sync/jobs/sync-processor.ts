/**
 * Calendar Sync Job Processor
 *
 * Processes background jobs for syncing absences to external calendars.
 * Triggered when an absence is approved, updated, or cancelled.
 */

import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import {
	absenceCategory,
	absenceEntry,
	calendarConnection,
	employee,
	syncedAbsence,
} from "@/db/schema";
import { createLogger } from "@/lib/logger";
import type { CalendarSyncJobData, JobResult } from "@/lib/queue";
import { mapAbsenceToCalendarEvent } from "../domain/event-mapper";
import {
	type CalendarSyncSettings,
	isProviderEnabled,
	loadCalendarSyncSettings,
} from "../organization-settings";
import { generateZ8EventId, getCalendarProvider, isTokenExpired } from "../providers";
import { getCalendarTokens, storeCalendarTokens } from "../token-store";

const logger = createLogger("CalendarSyncProcessor");

// ============================================
// JOB PROCESSOR
// ============================================

/**
 * Process a calendar sync job
 */
export async function processCalendarSyncJob(data: CalendarSyncJobData): Promise<JobResult> {
	const { organizationId, absenceId, employeeId, action } = data;

	logger.info({ organizationId, absenceId, employeeId, action }, "Processing calendar sync job");

	try {
		// An employee can connect one calendar per provider
		const connections = await db.query.calendarConnection.findMany({
			where: and(
				eq(calendarConnection.organizationId, organizationId),
				eq(calendarConnection.employeeId, employeeId),
				eq(calendarConnection.isActive, true),
				eq(calendarConnection.pushEnabled, true),
			),
		});

		if (connections.length === 0) {
			return {
				success: true,
				message: "No calendar connection found, skipping sync",
			};
		}

		// The organization can turn the sync or a provider off. Events that are already in a
		// calendar are still removed when the absence is.
		const settings = await loadCalendarSyncSettings(db, organizationId);
		const targets =
			action === "delete"
				? connections
				: connections.filter(
						(connection) =>
							settings.autoSyncOnApproval && isProviderEnabled(settings, connection.provider),
					);
		if (targets.length === 0) {
			return {
				success: true,
				message: "Calendar sync is turned off by the organization, skipping sync",
			};
		}

		const results: JobResult[] = [];
		for (const connection of targets) {
			results.push(await syncConnection(data, connection, settings));
		}
		// A calendar that already has the event is skipped on a retry, so one failure repeats the job.
		return results.find((result) => !result.success) ?? results[0];
	} catch (error) {
		return failedJob(data, error);
	}
}

async function syncConnection(
	data: CalendarSyncJobData,
	connection: typeof calendarConnection.$inferSelect,
	settings: CalendarSyncSettings,
): Promise<JobResult> {
	const { absenceId, action } = data;
	try {
		switch (action) {
			case "create":
				return await handleCreate(data, connection, settings);
			case "update":
				return await handleUpdate(data, connection, settings);
			case "delete":
				return await handleDelete(absenceId, connection);
			default:
				return {
					success: false,
					error: `Unknown action: ${action}`,
				};
		}
	} catch (error) {
		return failedJob(data, error);
	}
}

function failedJob(data: CalendarSyncJobData, error: unknown): JobResult {
	const { organizationId, absenceId, employeeId, action } = data;
	logger.error(
		{ organizationId, absenceId, employeeId, action, error },
		"Calendar sync job failed",
	);
	return {
		success: false,
		error: error instanceof Error ? error.message : "Unknown error",
	};
}

// ============================================
// ACTION HANDLERS
// ============================================

async function loadAbsence({ organizationId, employeeId, absenceId }: CalendarSyncJobData) {
	return db
		.select({
			absence: absenceEntry,
			category: absenceCategory,
			employee: employee,
			user: user,
		})
		.from(absenceEntry)
		.innerJoin(absenceCategory, eq(absenceEntry.categoryId, absenceCategory.id))
		.innerJoin(employee, eq(absenceEntry.employeeId, employee.id))
		.innerJoin(user, eq(employee.userId, user.id))
		.where(
			and(
				eq(absenceEntry.id, absenceId),
				eq(absenceEntry.organizationId, organizationId),
				eq(absenceEntry.employeeId, employeeId),
				eq(absenceCategory.organizationId, organizationId),
				eq(employee.organizationId, organizationId),
			),
		)
		.limit(1)
		.then((rows) => rows[0]);
}

/** The event as the organization wants it to read, for a new event and for a changed one. */
function toCalendarEvent(
	organizationId: string,
	absence: NonNullable<Awaited<ReturnType<typeof loadAbsence>>>,
	settings: CalendarSyncSettings,
) {
	return mapAbsenceToCalendarEvent(
		{
			id: absence.absence.id,
			employeeId: absence.absence.employeeId,
			startDate: absence.absence.startDate,
			startPeriod: absence.absence.startPeriod,
			endDate: absence.absence.endDate,
			endPeriod: absence.absence.endPeriod,
			status: absence.absence.status as "pending" | "approved" | "rejected",
			notes: absence.absence.notes,
			sickDetail: absence.absence.sickDetail,
			category: {
				id: absence.category.id,
				name: absence.category.name,
				type: absence.category.type,
				color: absence.category.color,
				countsAgainstVacation: absence.category.countsAgainstVacation,
			},
			approvedBy: absence.absence.approvedBy,
			approvedAt: absence.absence.approvedAt,
			rejectionReason: absence.absence.rejectionReason,
			createdAt: absence.absence.createdAt,
		},
		{
			organizationId,
			employeeName: absence.user.name,
			titleTemplate: settings.eventTitleTemplate,
			descriptionTemplate: settings.eventDescriptionTemplate,
		},
	);
}

async function handleCreate(
	data: CalendarSyncJobData,
	connection: typeof calendarConnection.$inferSelect,
	settings: CalendarSyncSettings,
): Promise<JobResult> {
	const { organizationId, absenceId } = data;
	const absence = await loadAbsence(data);
	if (!absence) {
		return {
			success: false,
			error: "Absence not found",
		};
	}

	// Check if already synced
	const existingSync = await db.query.syncedAbsence.findFirst({
		where: and(
			eq(syncedAbsence.absenceEntryId, absenceId),
			eq(syncedAbsence.calendarConnectionId, connection.id),
		),
	});

	if (existingSync && existingSync.syncStatus === "synced") {
		return {
			success: true,
			message: "Already synced",
		};
	}

	// Ensure tokens are valid
	const credentials = await ensureValidCredentials(connection);
	if (!credentials) {
		return {
			success: false,
			error: "Failed to refresh tokens",
		};
	}

	// Map absence to calendar event
	const eventToCreate = toCalendarEvent(organizationId, absence, settings);
	eventToCreate.idempotencyKey = generateZ8EventId({
		organizationId,
		calendarConnectionId: connection.id,
		absenceId,
	});

	// Create event in external calendar
	const provider = getCalendarProvider(connection.provider);
	const createEffect = provider.createEvent(credentials, connection.calendarId, eventToCreate);

	const result = await Effect.runPromise(createEffect);

	// Record sync in database
	const syncedAt = new Date();
	await db
		.insert(syncedAbsence)
		.values({
			absenceEntryId: absenceId,
			calendarConnectionId: connection.id,
			externalEventId: result.id,
			externalCalendarId: connection.calendarId,
			externalEventEtag: result.etag,
			syncStatus: "synced",
			lastAction: "create",
			lastSyncedAt: syncedAt,
			syncError: null,
			updatedAt: syncedAt,
		})
		.onConflictDoUpdate({
			target: [syncedAbsence.absenceEntryId, syncedAbsence.calendarConnectionId],
			set: {
				externalEventId: result.id,
				externalCalendarId: connection.calendarId,
				externalEventEtag: result.etag,
				syncStatus: "synced",
				lastAction: "create",
				lastSyncedAt: syncedAt,
				syncError: null,
				updatedAt: syncedAt,
			},
		});

	// Update connection last sync time
	await db
		.update(calendarConnection)
		.set({
			lastSyncAt: new Date(),
			lastSyncError: null,
			consecutiveFailures: 0,
		})
		.where(eq(calendarConnection.id, connection.id));

	logger.info(
		{ absenceId, externalEventId: result.id, provider: connection.provider },
		"Created calendar event",
	);

	return {
		success: true,
		message: "Event created in external calendar",
		data: { externalEventId: result.id },
	};
}

async function handleUpdate(
	data: CalendarSyncJobData,
	connection: typeof calendarConnection.$inferSelect,
	settings: CalendarSyncSettings,
): Promise<JobResult> {
	const { organizationId, absenceId } = data;
	// Get sync record
	const syncRecord = await db.query.syncedAbsence.findFirst({
		where: and(
			eq(syncedAbsence.absenceEntryId, absenceId),
			eq(syncedAbsence.calendarConnectionId, connection.id),
		),
	});

	if (!syncRecord || syncRecord.syncStatus === "deleted") {
		// No existing sync, create instead
		return handleCreate(data, connection, settings);
	}

	const absence = await loadAbsence(data);
	if (!absence) {
		return {
			success: false,
			error: "Absence not found",
		};
	}

	// Ensure tokens are valid
	const credentials = await ensureValidCredentials(connection);
	if (!credentials) {
		return {
			success: false,
			error: "Failed to refresh tokens",
		};
	}

	// Update event in external calendar
	const provider = getCalendarProvider(connection.provider);
	const event = toCalendarEvent(organizationId, absence, settings);
	const updateEffect = provider.updateEvent(credentials, connection.calendarId, {
		id: syncRecord.externalEventId,
		title: event.title,
		description: event.description,
		startDate: event.startDate,
		endDate: event.endDate,
		status: absence.absence.status === "rejected" ? "cancelled" : "confirmed",
	});

	await Effect.runPromise(updateEffect);

	// Update sync record
	await db
		.update(syncedAbsence)
		.set({
			lastAction: "update",
			lastSyncedAt: new Date(),
			syncError: null,
			updatedAt: new Date(),
		})
		.where(eq(syncedAbsence.id, syncRecord.id));

	// Update connection last sync time
	await db
		.update(calendarConnection)
		.set({
			lastSyncAt: new Date(),
			lastSyncError: null,
			consecutiveFailures: 0,
		})
		.where(eq(calendarConnection.id, connection.id));

	logger.info(
		{ absenceId, externalEventId: syncRecord.externalEventId, provider: connection.provider },
		"Updated calendar event",
	);

	return {
		success: true,
		message: "Event updated in external calendar",
	};
}

async function handleDelete(
	absenceId: string,
	connection: typeof calendarConnection.$inferSelect,
): Promise<JobResult> {
	// Get sync record
	const syncRecord = await db.query.syncedAbsence.findFirst({
		where: and(
			eq(syncedAbsence.absenceEntryId, absenceId),
			eq(syncedAbsence.calendarConnectionId, connection.id),
		),
	});

	if (!syncRecord || syncRecord.syncStatus === "deleted") {
		return {
			success: true,
			message: "No sync record found or already deleted",
		};
	}

	// Ensure tokens are valid
	const credentials = await ensureValidCredentials(connection);
	if (!credentials) {
		return {
			success: false,
			error: "Failed to refresh tokens",
		};
	}

	// Delete event from external calendar
	const provider = getCalendarProvider(connection.provider);
	const deleteEffect = provider.deleteEvent(
		credentials,
		connection.calendarId,
		syncRecord.externalEventId,
	);

	try {
		await Effect.runPromise(deleteEffect);
	} catch (error) {
		// If event not found, that's OK - it's already deleted
		if (!(error instanceof Error) || !error.message.includes("NOT_FOUND")) {
			throw error;
		}
	}

	// Update sync record
	await db
		.update(syncedAbsence)
		.set({
			syncStatus: "deleted",
			lastAction: "delete",
			lastSyncedAt: new Date(),
			syncError: null,
			updatedAt: new Date(),
		})
		.where(eq(syncedAbsence.id, syncRecord.id));

	logger.info(
		{ absenceId, externalEventId: syncRecord.externalEventId, provider: connection.provider },
		"Deleted calendar event",
	);

	return {
		success: true,
		message: "Event deleted from external calendar",
	};
}

// ============================================
// TOKEN MANAGEMENT
// ============================================

async function ensureValidCredentials(connection: typeof calendarConnection.$inferSelect): Promise<{
	accessToken: string;
	refreshToken: string | null;
	expiresAt: Date | null;
	scope: string | null;
} | null> {
	// Read tokens from Vault (falls back to DB for unmigrated connections)
	const tokens = await getCalendarTokens(
		connection.organizationId,
		connection.id,
		connection.accessToken,
		connection.refreshToken,
	);

	if (!tokens.accessToken) {
		return null;
	}

	if (!isTokenExpired(connection.expiresAt)) {
		return {
			accessToken: tokens.accessToken,
			refreshToken: tokens.refreshToken,
			expiresAt: connection.expiresAt,
			scope: connection.scope,
		};
	}

	if (!tokens.refreshToken) {
		logger.warn({ connectionId: connection.id }, "Token expired and no refresh token available");
		return null;
	}

	try {
		const provider = getCalendarProvider(connection.provider);
		const refreshResult = await Effect.runPromise(provider.refreshAccessToken(tokens.refreshToken));

		// Store refreshed tokens in Vault
		await storeCalendarTokens(connection.organizationId, connection.id, {
			accessToken: refreshResult.accessToken,
			refreshToken: refreshResult.refreshToken ?? tokens.refreshToken,
		});

		// Update expiry in database (tokens stay as sentinel values)
		await db
			.update(calendarConnection)
			.set({
				accessToken: "vault:managed",
				expiresAt: refreshResult.expiresAt,
				refreshToken: "vault:managed",
				updatedAt: new Date(),
			})
			.where(eq(calendarConnection.id, connection.id));

		return {
			accessToken: refreshResult.accessToken,
			refreshToken: refreshResult.refreshToken ?? tokens.refreshToken,
			expiresAt: refreshResult.expiresAt,
			scope: connection.scope,
		};
	} catch (error) {
		logger.error({ connectionId: connection.id, error }, "Failed to refresh tokens");

		// Mark connection as having an error
		await db
			.update(calendarConnection)
			.set({
				lastSyncError: "Token refresh failed",
				consecutiveFailures: connection.consecutiveFailures + 1,
			})
			.where(eq(calendarConnection.id, connection.id));

		return null;
	}
}
