/**
 * PostgreSQL contract for who may create ICS feeds (#2470): a personal feed is open to every
 * employee, a team feed to the people who manage that team, and neither while the organization
 * has turned it off.
 */
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const ORG = "t2470-org";
const OTHER_ORG = "t2470-other";
const BASE_URL = "https://app.example.test";
const TEAMS = {
	managed: "24700000-0000-4000-8000-000000000001",
	unmanaged: "24700000-0000-4000-8000-000000000002",
	foreign: "24700000-0000-4000-8000-000000000003",
} as const;
const EMPLOYEES = {
	employee: "24700000-0000-4000-8000-000000000011",
	manager: "24700000-0000-4000-8000-000000000012",
	owner: "24700000-0000-4000-8000-000000000013",
} as const;
type Person = keyof typeof EMPLOYEES;

const session = vi.hoisted(() => ({ userId: "" }));

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("@/lib/app-url", () => ({ getDefaultAppBaseUrl: () => "https://app.example.test" }));
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: session.userId, email: `${session.userId}@example.test`, role: "user" },
				session: { id: "s", userId: session.userId, activeOrganizationId: "t2470-org" },
			}),
		},
	},
}));

const feeds = await import("./ics-feeds/route");
const feedById = await import("./ics-feeds/[id]/route");
const regenerate = await import("./ics-feeds/[id]/regenerate/route");
const admin = integrationAdminPool();

const signIn = (person: Person) => {
	session.userId = `t2470-${person}`;
};
const create = (body: Record<string, unknown>) =>
	feeds.POST(
		new NextRequest(`${BASE_URL}/api/calendar/ics-feeds`, {
			method: "POST",
			body: JSON.stringify(body),
		}),
	);
const createTeamFeed = (team: keyof typeof TEAMS) =>
	create({ feedType: "team", teamId: TEAMS[team] });
const listed = async () => {
	const response = await feeds.GET(new NextRequest(`${BASE_URL}/api/calendar/ics-feeds`));
	const { feeds: rows } = (await response.json()) as { feeds: Array<{ teamId?: string }> };
	return rows.map((row) => row.teamId ?? "personal").sort();
};
const byId = (id: string) => ({ params: Promise.resolve({ id }) });

async function cleanup() {
	// Deleting the organizations first cascades to their rows; an organization that stays must
	// keep its owner.
	await admin.query("delete from ics_feed where organization_id = any($1)", [[ORG, OTHER_ORG]]);
	await admin.query("delete from organization where id = any($1)", [[ORG, OTHER_ORG]]);
	await admin.query(`delete from "user" where id like 't2470-%'`);
}

beforeEach(async () => {
	await cleanup();
	await admin.query(
		"insert into organization (id, name, slug, created_at) values ($1, $1, $1, now()), ($2, $2, $2, now())",
		[ORG, OTHER_ORG],
	);
	for (const [person, employeeId] of Object.entries(EMPLOYEES)) {
		const userId = `t2470-${person}`;
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at) values ($1, $1, $2, now(), now())`,
			[userId, `${userId}@example.test`],
		);
		await admin.query(
			"insert into member (id, organization_id, user_id, role, status, created_at) values ($1, $2, $1, $3, 'approved', now())",
			[userId, ORG, person === "owner" ? "owner" : "member"],
		);
		await admin.query(
			"insert into employee (id, user_id, organization_id, role, updated_at) values ($1, $2, $3, $4, now())",
			[employeeId, userId, ORG, person === "manager" ? "manager" : "employee"],
		);
	}
	await admin.query(
		`insert into team (id, organization_id, name, updated_at)
		 values ($1, $4, 'Managed', now()), ($2, $4, 'Unmanaged', now()), ($3, $5, 'Foreign', now())`,
		[TEAMS.managed, TEAMS.unmanaged, TEAMS.foreign, ORG, OTHER_ORG],
	);
	await admin.query(
		`insert into team_permissions (employee_id, organization_id, team_id, can_manage_team_members, granted_by, updated_at)
		 values ($1, $2, $3, true, $4, now())`,
		[EMPLOYEES.manager, ORG, TEAMS.managed, EMPLOYEES.owner],
	);
});
afterAll(cleanup);

describe("ICS feed permissions (#2470)", () => {
	it("gives an employee without a team a personal feed, but no team feed", async () => {
		signIn("employee");

		expect((await create({ feedType: "user" })).status).toBe(200);
		expect((await createTeamFeed("managed")).status).toBe(403);
		expect(await listed()).toEqual(["personal"]);
	});

	it("lets a manager create feeds only for the teams they manage", async () => {
		signIn("manager");

		expect((await createTeamFeed("managed")).status).toBe(200);
		expect((await createTeamFeed("unmanaged")).status).toBe(403);
	});

	it("shows and changes a team feed only for the people who manage the team", async () => {
		signIn("owner");
		const { id } = (await (await createTeamFeed("unmanaged")).json()) as { id: string };
		expect((await createTeamFeed("managed")).status).toBe(200);
		expect(await listed()).toEqual([TEAMS.managed, TEAMS.unmanaged].sort());

		signIn("manager");
		expect(await listed()).toEqual([TEAMS.managed]);
		const request = () => new NextRequest(`${BASE_URL}/api/calendar/ics-feeds/${id}`);
		expect((await regenerate.POST(request(), byId(id))).status).toBe(403);
		expect((await feedById.DELETE(request(), byId(id))).status).toBe(404);
	});

	it("never reaches a team of another organization", async () => {
		signIn("owner");

		expect((await createTeamFeed("foreign")).status).toBe(404);
	});

	it("refuses new feeds and addresses, but not deleting, once they are turned off", async () => {
		signIn("owner");
		const { id } = (await (await create({ feedType: "user" })).json()) as { id: string };
		await admin.query(
			`insert into organization_calendar_settings (organization_id, ics_feeds_enabled, team_ics_feeds_enabled, updated_at)
			 values ($1, false, false, now())`,
			[ORG],
		);
		const request = () => new NextRequest(`${BASE_URL}/api/calendar/ics-feeds/${id}`);

		for (const refused of [
			await create({ feedType: "user" }),
			await createTeamFeed("managed"),
			await regenerate.POST(request(), byId(id)),
		]) {
			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ code: "feeds_disabled" });
		}
		expect((await feedById.DELETE(request(), byId(id))).status).toBe(200);
	});
});
