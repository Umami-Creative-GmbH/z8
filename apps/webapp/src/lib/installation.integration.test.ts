/** PostgreSQL contract for the active users of the Fair Usage Policy (#2382). */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { countActiveUsers } from "./installation";

// Far from the instants other suites use, so only this suite's sessions count.
const NOW = parseInstant("2031-05-02T12:00:00Z");
const RECENT = "2031-05-01T12:00:00Z";

describe("countActiveUsers", () => {
	let fixture: LifecycleDatabaseFixture;
	const userIds: string[] = [];

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});

	afterAll(async () => {
		await fixture?.pool.query(`delete from "user" where id = any($1)`, [userIds]);
		await fixture?.close();
	});

	async function seedUser(input: { banned?: boolean; banExpires?: string } = {}) {
		const id = randomUUID();
		await fixture.pool.query(
			`insert into "user" (id, name, email, banned, ban_expires, created_at, updated_at)
			 values ($1, 'Active', $2, $3, $4, $5, $5)`,
			[id, `${id}@active.test`, input.banned ?? null, input.banExpires ?? null, RECENT],
		);
		userIds.push(id);
		return id;
	}

	async function seedSession(userId: string, updatedAt = RECENT) {
		await fixture.pool.query(
			`insert into session (id, token, user_id, expires_at, created_at, updated_at)
			 values ($1, $1, $2, '2031-06-01T00:00:00Z', $3, $3)`,
			[randomUUID(), userId, updatedAt],
		);
	}

	async function linkEmployee(userId: string, isActive: boolean) {
		await fixture.pool.query(
			`insert into employee (id, user_id, organization_id, role, is_active, updated_at)
			 values ($1, $2, $3, 'employee', $4, $5)`,
			[randomUUID(), userId, await fixture.createOrganization(), isActive, RECENT],
		);
	}

	/** How many users the sessions seeded by `seed` add to the count. */
	async function added(seed: () => Promise<void>) {
		const before = await countActiveUsers(NOW);
		await seed();
		return (await countActiveUsers(NOW)) - before;
	}

	it("counts a user with several sessions once, exactly from 24 hours ago", async () => {
		const user = await seedUser();
		expect(await added(() => seedSession(user, "2031-05-01T11:59:59Z"))).toBe(0);
		expect(await added(() => seedSession(user))).toBe(1);
		expect(await added(() => seedSession(user))).toBe(0);
	});

	it("counts a user without an employee record", async () => {
		const user = await seedUser({ banned: false });
		expect(await added(() => seedSession(user))).toBe(1);
	});

	it("does not count a banned user, until the ban expires", async () => {
		const permanent = await seedUser({ banned: true });
		const temporary = await seedUser({ banned: true, banExpires: "2031-05-02T12:00:01Z" });
		const expired = await seedUser({ banned: true, banExpires: "2031-05-02T12:00:00Z" });
		expect(await added(() => seedSession(permanent))).toBe(0);
		expect(await added(() => seedSession(temporary))).toBe(0);
		expect(await added(() => seedSession(expired))).toBe(1);
	});

	it("does not count a user whose employee records are all inactive", async () => {
		const deactivated = await seedUser();
		await linkEmployee(deactivated, false);
		await linkEmployee(deactivated, false);
		expect(await added(() => seedSession(deactivated))).toBe(0);
	});

	it("counts a user who is still active in another organization once", async () => {
		const user = await seedUser();
		await linkEmployee(user, false);
		await linkEmployee(user, true);
		await linkEmployee(user, true);
		expect(await added(() => seedSession(user))).toBe(1);
	});

	it("does not count an employee whose departure is due but not yet processed", async () => {
		const leaving: SeededEmployee = await fixture.seedEmployee();
		await fixture.pool.query(
			`insert into employee_departure
			 (organization_id, employee_id, employment_period_id, mode, last_working_day, timezone,
			  cutoff_at, created_by, request_id, request_fingerprint, revision, status)
			 values ($1, $2, $3, 'scheduled', '2031-05-01', 'UTC', '2031-05-02T00:00:00Z', $4,
			         gen_random_uuid(), 'test', 1, 'pending')`,
			[fixture.organizationId, leaving.employeeId, leaving.employmentPeriodId, fixture.ownerUserId],
		);
		expect(await added(() => seedSession(leaving.userId))).toBe(0);
	});
});
