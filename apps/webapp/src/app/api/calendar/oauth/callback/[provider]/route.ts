/**
 * Calendar OAuth Callback
 *
 * Handles the OAuth callback from calendar providers.
 * Exchanges the authorization code for tokens and stores the connection.
 *
 * GET /api/calendar/oauth/callback/google
 * GET /api/calendar/oauth/callback/microsoft365
 */

import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { type NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { calendarConnection, employee } from "@/db/schema";
import { env } from "@/env";
import { getDefaultAppBaseUrl } from "@/lib/app-url";
import { getVerifiedOrgContext } from "@/lib/auth-helpers";
import {
	getCalendarProvider,
	isProviderSupported,
} from "@/lib/calendar-sync/providers";
import {
	CALENDAR_CONNECTIONS_PATH,
	type ConnectionError,
} from "@/lib/calendar-sync/connection-result";
import {
	isProviderEnabled,
	loadCalendarSyncSettings,
} from "@/lib/calendar-sync/organization-settings";
import { storeCalendarTokens } from "@/lib/calendar-sync/token-store";
import type { CalendarProvider } from "@/lib/calendar-sync/types";

// ============================================
// TYPES
// ============================================

interface StatePayload {
	employeeId: string;
	organizationId: string;
	token: string;
	timestamp: number;
}

interface SignedState {
	payload: string;
	signature: string;
}

// Maximum age for state token (10 minutes)
const STATE_MAX_AGE_MS = 10 * 60 * 1000;

// ============================================
// ROUTE HANDLER
// ============================================

async function handleCalendarOAuthCallback(
	request: NextRequest,
	{ params }: { params: Promise<{ provider: string }> },
) {
	const { provider: providerParam } = await params;

	// Validate provider
	if (providerParam !== "google" && providerParam !== "microsoft365") {
		return redirectWithError("not_available");
	}

	const provider = providerParam as CalendarProvider;

	if (!isProviderSupported(provider)) {
		return redirectWithError("not_available");
	}

	try {
		// Get query parameters
		const searchParams = request.nextUrl.searchParams;
		const code = searchParams.get("code");
		const state = searchParams.get("state");
		const error = searchParams.get("error");

		// Check for OAuth error
		if (error) {
			return redirectWithError(error === "access_denied" ? "cancelled" : "failed");
		}

		// Validate required parameters
		if (!code || !state) {
			return redirectWithError("failed");
		}

		// Parse and verify signed state
		let statePayload: StatePayload;
		try {
			const signedState = JSON.parse(
				Buffer.from(state, "base64url").toString(),
			) as SignedState;

			// Verify HMAC signature
			const secret = env.BETTER_AUTH_SECRET;
			if (!secret) {
				throw new Error(
					"BETTER_AUTH_SECRET is required for OAuth state verification",
				);
			}

			const expectedSignature = crypto
				.createHmac("sha256", secret)
				.update(signedState.payload)
				.digest("hex");

			// Use timing-safe comparison to prevent timing attacks
			const isValid = crypto.timingSafeEqual(
				Buffer.from(signedState.signature),
				Buffer.from(expectedSignature),
			);

			if (!isValid) {
				return redirectWithError("failed");
			}

			statePayload = JSON.parse(signedState.payload);

			// Verify timestamp is not too old (prevent replay attacks)
			if (Date.now() - statePayload.timestamp > STATE_MAX_AGE_MS) {
				return redirectWithError("expired");
			}
		} catch (e) {
			console.error("Invalid calendar OAuth state:", e);
			return redirectWithError("failed");
		}

		const actor = await getVerifiedOrgContext(statePayload.organizationId);
		if (!actor || actor.employeeId !== statePayload.employeeId)
			return redirectWithError("not_allowed");

		// An admin may have turned the provider off since the connection was started.
		const settings = await loadCalendarSyncSettings(
			db,
			statePayload.organizationId,
		);
		if (!isProviderEnabled(settings, provider))
			return redirectWithError("not_available");

		// Build redirect URI (must match the one used to initiate)
		const baseUrl = getDefaultAppBaseUrl();
		const redirectUri = `${baseUrl}/api/calendar/oauth/callback/${provider}`;

		// Validate employee and exchange tokens in parallel (independent operations)
		const calendarProvider = getCalendarProvider(provider);
		const [emp, tokens] = await Promise.all([
			db.query.employee.findFirst({
				where: and(
					eq(employee.id, statePayload.employeeId),
					eq(employee.organizationId, statePayload.organizationId),
				),
			}),
			Effect.runPromise(
				calendarProvider.exchangeCodeForTokens({ code, state }, redirectUri),
			),
		]);

		if (!emp) {
			return redirectWithError("not_allowed");
		}

		// Check if connection already exists
		const existingConnection = await db.query.calendarConnection.findFirst({
			where: and(
				eq(calendarConnection.employeeId, statePayload.employeeId),
				eq(calendarConnection.provider, provider),
			),
		});

		if (existingConnection) {
			// Store tokens in Vault
			await storeCalendarTokens(
				statePayload.organizationId,
				existingConnection.id,
				{
					accessToken: tokens.accessToken,
					refreshToken: tokens.refreshToken,
				},
			);

			// Update existing connection (sentinel values in DB)
			await db
				.update(calendarConnection)
				.set({
					accessToken: "vault:managed",
					refreshToken: tokens.refreshToken ? "vault:managed" : null,
					expiresAt: tokens.expiresAt,
					scope: tokens.scope,
					providerAccountId: tokens.providerAccountId,
					isActive: true,
					lastSyncError: null,
					consecutiveFailures: 0,
					updatedAt: new Date(),
				})
				.where(
					and(
						eq(calendarConnection.id, existingConnection.id),
						eq(calendarConnection.organizationId, statePayload.organizationId),
					),
				);
		} else {
			// Create new connection first to get the ID
			const [newConnection] = await db
				.insert(calendarConnection)
				.values({
					employeeId: statePayload.employeeId,
					organizationId: statePayload.organizationId,
					provider,
					providerAccountId: tokens.providerAccountId,
					accessToken: "vault:managed",
					refreshToken: tokens.refreshToken ? "vault:managed" : null,
					expiresAt: tokens.expiresAt,
					scope: tokens.scope,
					calendarId: "primary", // Default to primary calendar
					isActive: true,
					pushEnabled: true,
					updatedAt: new Date(),
				})
				.returning({ id: calendarConnection.id });

			// Store tokens in Vault
			await storeCalendarTokens(statePayload.organizationId, newConnection.id, {
				accessToken: tokens.accessToken,
				refreshToken: tokens.refreshToken,
			});
		}

		// Redirect to settings page with success message
		return NextResponse.redirect(
			`${baseUrl}${CALENDAR_CONNECTIONS_PATH}?connected=${provider}`,
		);
	} catch (error) {
		console.error("Error completing calendar OAuth:", error);
		return redirectWithError("failed");
	}
}

export { handleCalendarOAuthCallback as GET };

// ============================================
// HELPERS
// ============================================

function redirectWithError(error: ConnectionError): NextResponse {
	return NextResponse.redirect(
		`${getDefaultAppBaseUrl()}${CALENDAR_CONNECTIONS_PATH}?error=${error}`,
	);
}
