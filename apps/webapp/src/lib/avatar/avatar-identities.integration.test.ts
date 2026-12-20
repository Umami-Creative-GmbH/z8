/**
 * Whose avatar an id shows, against PostgreSQL: a person is found by their user
 * id and by their employee id, with their uploaded picture, and only inside the
 * organization asked about.
 *
 * Local contract: bun run --filter webapp test:integration
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

vi.mock("server-only", () => ({}));

const { db } = await import("@/db");
const { readAvatarIdentities } = await import("./avatar-identities");

const ORG = "tavatar-org";
const OTHER_ORG = "tavatar-other-org";
const SEEDED_AT = new Date("2026-06-01T00:00:00Z");

const ids = {
	ada: "ea7a7a40-0000-4000-8000-000000000001",
	grace: "ea7a7a40-0000-4000-8000-000000000002",
	leaver: "ea7a7a40-0000-4000-8000-000000000003",
	adaElsewhere: "ea7a7a40-0000-4000-8000-000000000004",
	outsider: "ea7a7a40-0000-4000-8000-000000000005",
	nobody: "ea7a7a40-0000-4000-8000-00000000000f",
} as const;

const ADA_PICTURE = "https://cdn.example.test/avatars/tavatar-ada/1.webp";
const OUTSIDER_PICTURE = "https://cdn.example.test/avatars/tavatar-outsider/1.webp";

const admin = integrationAdminPool();

async function cleanup() {
	await admin.query("delete from organization where id = any($1::text[])", [[ORG, OTHER_ORG]]);
	await admin.query('delete from "user" where id like $1', ["tavatar-%"]);
}

async function seedUser(userId: string, image: string | null) {
	await admin.query(
		'insert into "user" (id,name,email,image,created_at,updated_at) values ($1,$1,$2,$3,$4,$4)',
		[userId, `${userId}@example.test`, image, SEEDED_AT],
	);
}

async function seedMember(userId: string, organizationId: string, role = "member") {
	await admin.query(
		"insert into member (id,organization_id,user_id,role,status,created_at) values ($1,$2,$3,$4,'approved',$5)",
		[`tavatar-member-${organizationId}-${userId}`, organizationId, userId, role, SEEDED_AT],
	);
}

async function seedEmployee(input: {
	id: string;
	userId: string;
	organizationId?: string;
	isActive?: boolean;
}) {
	const organizationId = input.organizationId ?? ORG;
	await seedMember(input.userId, organizationId);
	await admin.query(
		"insert into employee (id,user_id,organization_id,role,is_active,updated_at) values ($1,$2,$3,'employee',$4,$5)",
		[input.id, input.userId, organizationId, input.isActive ?? true, SEEDED_AT],
	);
}

async function seed() {
	await cleanup();
	await admin.query(
		`insert into organization (id, name, slug, timezone, created_at)
		 values ($1, $1, $1, 'Europe/Berlin', $3), ($2, $2, $2, 'UTC', $3)`,
		[ORG, OTHER_ORG, SEEDED_AT],
	);
	await seedUser("tavatar-ada", ADA_PICTURE);
	await seedUser("tavatar-grace", null);
	await seedUser("tavatar-leaver", null);
	await seedUser("tavatar-owner", null);
	await seedUser("tavatar-outsider", OUTSIDER_PICTURE);
	await seedEmployee({ id: ids.ada, userId: "tavatar-ada" });
	await seedEmployee({ id: ids.grace, userId: "tavatar-grace" });
	await seedEmployee({ id: ids.leaver, userId: "tavatar-leaver", isActive: false });
	// An owner without an employee record.
	await seedMember("tavatar-owner", ORG, "owner");
	// Ada also works for another organization.
	await seedEmployee({ id: ids.adaElsewhere, userId: "tavatar-ada", organizationId: OTHER_ORG });
	await seedEmployee({ id: ids.outsider, userId: "tavatar-outsider", organizationId: OTHER_ORG });
}

describe("avatar identities on PostgreSQL", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

	beforeAll(seed);
	afterAll(cleanup);

	const read = (wanted: string[], organizationId = ORG) =>
		readAvatarIdentities(db, { organizationId, ids: wanted });

	it("finds a person by their user id and by their employee id, with their picture", async () => {
		const ada = { userId: "tavatar-ada", image: ADA_PICTURE };

		expect(await read(["tavatar-ada", ids.ada])).toEqual({ "tavatar-ada": ada, [ids.ada]: ada });
	});

	it("answers only under the ids it was asked for", async () => {
		expect(await read([ids.ada])).toEqual({
			[ids.ada]: { userId: "tavatar-ada", image: ADA_PICTURE },
		});
	});

	it("finds a person without a picture, so their fallback is seeded by their user id", async () => {
		expect(await read([ids.grace])).toEqual({
			[ids.grace]: { userId: "tavatar-grace", image: null },
		});
	});

	it("finds an inactive employee and a member without an employee record", async () => {
		expect(await read([ids.leaver, "tavatar-owner"])).toEqual({
			[ids.leaver]: { userId: "tavatar-leaver", image: null },
			"tavatar-owner": { userId: "tavatar-owner", image: null },
		});
	});

	it("leaves out people of another organization", async () => {
		expect(await read([ids.outsider, "tavatar-outsider", ids.adaElsewhere])).toEqual({});
		expect(await read([ids.outsider], OTHER_ORG)).toEqual({
			[ids.outsider]: { userId: "tavatar-outsider", image: OUTSIDER_PICTURE },
		});
	});

	it("leaves out ids that name no one, whatever their shape", async () => {
		expect(await read([ids.nobody, "tavatar-nobody", "not a uuid", ids.ada])).toEqual({
			[ids.ada]: { userId: "tavatar-ada", image: ADA_PICTURE },
		});
	});

	it("reads nothing for no ids", async () => {
		expect(await read([])).toEqual({});
	});
});
