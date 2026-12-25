import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StubCaller } from "@/test/organization-action";

const mocks = vi.hoisted(() => ({
	caller: null as StubCaller | null,
	settings: undefined as Record<string, boolean> | undefined,
	scope: "all" as "all" | ReadonlySet<string>,
	feeds: [] as unknown[],
	connections: [] as unknown[],
}));

vi.mock("@/lib/calendar-sync/providers", () => ({
	isProviderSupported: (provider: string) => provider === "google",
}));
vi.mock("@/lib/calendar-sync/team-feed-scope", async () => {
	const { Effect } = await import("effect");
	return {
		coversTeam: (scope: "all" | ReadonlySet<string>, teamId: string) =>
			scope === "all" || scope.has(teamId),
		loadTeamFeedScope: () => Effect.succeed(mocks.scope),
	};
});
vi.mock("@/lib/effect/runtime", async () => {
	const { runtimeModuleOver } = await import("@/test/effect-runtime");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return runtimeModuleOver(
		organizationActionStubLayer(() => mocks.caller, {
			db: {
				query: {
					organizationCalendarSettings: { findFirst: async () => mocks.settings },
					calendarConnection: { findMany: async () => mocks.connections },
					icsFeed: { findMany: async () => mocks.feeds },
					team: {
						findMany: async () => [
							{ id: "team-b", name: "Workshop" },
							{ id: "team-a", name: "Office" },
						],
					},
				},
			},
		}),
	);
});

const { getOwnCalendarConnectionsAction } = await import("./actions");

const orgMember: StubCaller = {
	userId: "user-1",
	activeOrganizationId: "org-1",
	membershipRole: "member",
	employee: { id: "employee-1", role: "employee", former: false },
};

const feed = (id: string, target: { employeeId: string } | { teamId: string }) => ({
	id,
	feedType: "employeeId" in target ? "user" : "team",
	employeeId: null,
	teamId: null,
	includePending: false,
	lastUsedAt: null,
	secretDigest: "digest-never-shown",
	...target,
});

async function load() {
	const result = await getOwnCalendarConnectionsAction();
	if (!result.success) throw new Error(result.error);
	return result.data;
}

describe("own calendar connections (#2470)", () => {
	beforeEach(() => {
		mocks.caller = orgMember;
		mocks.settings = undefined;
		mocks.scope = new Set<string>();
		mocks.feeds = [];
		mocks.connections = [];
	});

	it("offers a provider only when it is set up and the organization allows it", async () => {
		expect((await load()).providers).toMatchObject([
			{ provider: "google", available: true },
			{ provider: "microsoft365", available: false },
		]);

		mocks.settings = { googleEnabled: false };
		expect((await load()).providers[0].available).toBe(false);
	});

	it("shows the employee their own feed only, without its secret", async () => {
		mocks.feeds = [
			feed("other", { employeeId: "employee-2" }),
			feed("own", { employeeId: "employee-1" }),
			feed("team", { teamId: "team-a" }),
		];

		const data = await load();

		expect(data.personalFeed.feed?.id).toBe("own");
		expect(data.teamFeeds).toEqual({ enabled: true, feeds: [], teamsWithoutFeed: [] });
		expect(JSON.stringify(data)).not.toContain("digest-never-shown");
	});

	it("shows a manager the feeds of their teams and the teams without one", async () => {
		mocks.scope = "all";
		mocks.feeds = [feed("team", { teamId: "team-b" })];

		expect((await load()).teamFeeds).toMatchObject({
			feeds: [{ id: "team", teamName: "Workshop" }],
			teamsWithoutFeed: [{ id: "team-a", name: "Office" }],
		});

		mocks.scope = new Set(["team-a"]);
		expect((await load()).teamFeeds).toMatchObject({
			feeds: [],
			teamsWithoutFeed: [{ id: "team-a" }],
		});
	});

	it("never passes the provider's error text on", async () => {
		mocks.connections = [
			{
				id: "connection-1",
				provider: "google",
				providerAccountId: "ada@example.com",
				pushEnabled: true,
				lastSyncAt: null,
				lastSyncError: "Token refresh failed",
			},
		];

		const [google] = (await load()).providers;

		expect(google.connection).toEqual({
			id: "connection-1",
			account: "ada@example.com",
			pushEnabled: true,
			lastSyncAt: null,
			needsAttention: true,
		});
	});

	it("needs an employee profile", async () => {
		mocks.caller = { ...orgMember, membershipRole: "owner", employee: null };

		await expect(getOwnCalendarConnectionsAction()).resolves.toMatchObject({
			success: false,
			refusal: "employee_profile_required",
		});
	});

	it("refuses a pending membership", async () => {
		mocks.caller = { ...orgMember, membershipRole: null };

		await expect(getOwnCalendarConnectionsAction()).resolves.toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
	});
});
