"use server";

import { and, eq, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { calendarConnection, icsFeed, team } from "@/db/schema";
import {
	isFeedTypeEnabled,
	isProviderEnabled,
	loadCalendarSyncSettings,
} from "@/lib/calendar-sync/organization-settings";
import { isProviderSupported } from "@/lib/calendar-sync/providers";
import { coversTeam, loadTeamFeedScope } from "@/lib/calendar-sync/team-feed-scope";
import { ValidationError } from "@/lib/effect/errors";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";

export type ConnectableProvider = "google" | "microsoft365";

export interface OwnCalendarConnection {
	id: string;
	account: string;
	pushEnabled: boolean;
	/** ISO instant; null until the first absence was added. */
	lastSyncAt: string | null;
	needsAttention: boolean;
}

export interface OwnCalendarProvider {
	provider: ConnectableProvider;
	/** Whether the organization allows it and this installation is set up for it. */
	available: boolean;
	connection: OwnCalendarConnection | null;
}

export interface CalendarFeed {
	id: string;
	includePending: boolean;
	/** ISO instant; null while no calendar app has fetched the feed. */
	lastUsedAt: string | null;
}

export interface OwnCalendarConnectionsData {
	providers: OwnCalendarProvider[];
	personalFeed: { enabled: boolean; feed: CalendarFeed | null };
	teamFeeds: {
		enabled: boolean;
		feeds: Array<CalendarFeed & { teamName: string }>;
		/** Teams the viewer manages that have no feed yet. */
		teamsWithoutFeed: Array<{ id: string; name: string }>;
	};
}

const PROVIDERS: readonly ConnectableProvider[] = ["google", "microsoft365"];

const toFeed = (feed: typeof icsFeed.$inferSelect): CalendarFeed => ({
	id: feed.id,
	includePending: feed.includePending,
	lastUsedAt: feed.lastUsedAt?.toISOString() ?? null,
});

/**
 * The signed-in employee's calendar connections and ICS feeds, with the feeds of
 * the teams they manage. Never carries a feed address: it is shown only when a
 * feed is created or renewed.
 */
export const getOwnCalendarConnectionsAction = organizationAction(
	{ name: "calendarConnections.own", requires: "member", schema: noInput },
	({ actor, organizationId }) =>
		Effect.gen(function* () {
			const self = actor.employee;
			if (!self) {
				return yield* Effect.fail(
					new ValidationError({
						message: "An employee profile in this organization is required.",
						refusal: "employee_profile_required",
					}),
				);
			}
			const dbService = yield* DatabaseService;
			const { db } = dbService;
			const scope = yield* loadTeamFeedScope({
				userId: actor.userId,
				organizationId,
				settingsAccess: actor.settingsAccess,
				employee: self,
			});
			const [settings, connections, feeds, teams] = yield* dbService.query(
				"calendarConnections.own",
				() =>
					Promise.all([
						loadCalendarSyncSettings(db, organizationId),
						db.query.calendarConnection.findMany({
							where: and(
								eq(calendarConnection.organizationId, organizationId),
								eq(calendarConnection.employeeId, self.id),
								eq(calendarConnection.isActive, true),
							),
						}),
						db.query.icsFeed.findMany({
							where: and(eq(icsFeed.organizationId, organizationId), isNull(icsFeed.revokedAt)),
						}),
						db.query.team.findMany({
							where: eq(team.organizationId, organizationId),
							columns: { id: true, name: true },
						}),
					]),
			);

			const personal = feeds.find(
				(feed) => feed.feedType === "user" && feed.employeeId === self.id,
			);
			const managedTeams = teams
				.filter((row) => coversTeam(scope, row.id))
				.sort((left, right) => left.name.localeCompare(right.name));
			const teamFeeds = new Map(
				feeds.flatMap((feed) =>
					feed.feedType === "team" && feed.teamId ? [[feed.teamId, feed] as const] : [],
				),
			);

			return {
				providers: PROVIDERS.map((provider) => {
					const connection = connections.find((row) => row.provider === provider);
					return {
						provider,
						available: isProviderSupported(provider) && isProviderEnabled(settings, provider),
						connection: connection
							? {
									id: connection.id,
									account: connection.providerAccountId,
									pushEnabled: connection.pushEnabled,
									lastSyncAt: connection.lastSyncAt?.toISOString() ?? null,
									needsAttention: connection.lastSyncError !== null,
								}
							: null,
					};
				}),
				personalFeed: {
					enabled: isFeedTypeEnabled(settings, "user"),
					feed: personal ? toFeed(personal) : null,
				},
				teamFeeds: {
					enabled: isFeedTypeEnabled(settings, "team"),
					feeds: managedTeams.flatMap((row) => {
						const feed = teamFeeds.get(row.id);
						return feed ? [{ ...toFeed(feed), teamName: row.name }] : [];
					}),
					teamsWithoutFeed: managedTeams.filter((row) => !teamFeeds.has(row.id)),
				},
			} satisfies OwnCalendarConnectionsData;
		}),
);
