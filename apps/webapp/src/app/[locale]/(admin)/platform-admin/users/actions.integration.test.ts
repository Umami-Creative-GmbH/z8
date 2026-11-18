/** Public actions against the gated disposable PostgreSQL database; auth request/store are boundaries. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const authBoundary = vi.hoisted(() => ({ session: vi.fn(), invalidateSessions: vi.fn() }));
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: { getSession: authBoundary.session },
		$context: Promise.resolve({
			internalAdapter: { deleteUserSessions: authBoundary.invalidateSessions },
		}),
	},
}));
vi.mock("@/lib/queue", () => ({ addOrganizationDeletionNotificationJob: vi.fn() }));

import {
	banUserAction,
	listUserSessionsAction,
	listUsersAction,
	revokeAllUserSessionsAction,
	revokeSessionAction,
	unbanUserAction,
} from "./actions";

const prefix = `r1851-${randomUUID()}`;
const org = `${prefix}-org`;
const otherOrg = `${prefix}-other`;
const admin = `${prefix}-actor`;
const target = `${prefix}-0`;
const pool = () => integrationAdminPool();
beforeAll(async () => {
	await pool().query(
		`INSERT INTO organization(id,name,slug,created_at) VALUES ($1,'R059 synthetic',$1,now()),($2,'Other scope',$2,now())`,
		[org, otherOrg],
	);
	await pool().query(
		`INSERT INTO "user"(id,name,email,role,email_verified) VALUES ($1,'Actor',$2,'admin',true)`,
		[admin, `${admin}@example.test`],
	);
	for (let i = 0; i < 23; i++) {
		const id = `${prefix}-${i}`;
		await pool().query(
			`INSERT INTO "user"(id,name,email,banned,created_at) VALUES($1,'Account',$2,$3,$4)`,
			[
				id,
				`${id}@example.test`,
				i >= 21,
				new Date(`2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`),
			],
		);
		await pool().query(
			`INSERT INTO member(id,organization_id,user_id,role,status,created_at) VALUES($1,$2,$3,$4,'approved',now())`,
			[randomUUID(), org, id, i === 0 ? "owner" : "member"],
		);
	}
	await pool().query(`INSERT INTO "user"(id,name,email) VALUES($1,'Outside filter',$2)`, [
		`${prefix}-outside`,
		`${prefix}-outside@example.test`,
	]);
	await pool().query(
		`INSERT INTO member(id,organization_id,user_id,role,status,created_at) VALUES($1,$2,$3,'admin','approved',now())`,
		[randomUUID(), otherOrg, `${prefix}-outside`],
	);
});
beforeEach(() => {
	authBoundary.session.mockResolvedValue({
		user: { id: admin, role: "admin", email: "synthetic-actor@example.test" },
		session: { id: "synthetic-request", activeOrganizationId: otherOrg },
	});
	authBoundary.invalidateSessions.mockResolvedValue(undefined);
});
afterAll(async () => {
	await pool().query(`DELETE FROM platform_admin_audit_log WHERE admin_user_id=$1`, [admin]);
	await pool().query(`DELETE FROM organization WHERE id=ANY($1::text[])`, [[org, otherOrg]]);
	await pool().query(`DELETE FROM "user" WHERE id LIKE $1`, [`${prefix}%`]);
});

describe("R059 canonical actions", () => {
	it("retains organization/search/status filtering over all server pages and exact totals", async () => {
		const first = await listUsersAction(
			{ search: prefix, organizationId: org, status: "all" },
			1,
			20,
		);
		const second = await listUsersAction(
			{ search: prefix, organizationId: org, status: "all" },
			2,
			20,
		);
		if (!first.success || !second.success) throw Error("Canonical list failed");
		expect(first.data.total).toBe(23);
		expect(first.data.totalPages).toBe(2);
		expect(first.data.data).toHaveLength(20);
		expect(second.data.data).toHaveLength(3);
		expect(new Set([...first.data.data, ...second.data.data].map((row) => row.id)).size).toBe(23);
		expect(
			first.data.data.every((row) =>
				row.organizations.every((membership) => membership.id === org),
			),
		).toBe(true);
		const active = await listUsersAction(
			{ search: prefix, organizationId: org, status: "active" },
			1,
			20,
		);
		const banned = await listUsersAction(
			{ search: prefix, organizationId: org, status: "banned" },
			1,
			20,
		);
		if (!active.success || !banned.success) throw Error("Canonical status list failed");
		expect(active.data.total).toBe(21);
		expect(banned.data.total).toBe(2);
	});
	it.each(["owner", "admin", "manager", "member"])(
		"refuses every action for organization %s without platform authority",
		async (organizationRole) => {
			authBoundary.session.mockResolvedValue({
				user: { id: target, role: "user", email: "synthetic@example.test" },
				session: { id: "synthetic-request", activeOrganizationId: org },
				member: { role: organizationRole },
			});
			for (const result of await Promise.all([
				listUsersAction({}, 1, 20),
				listUserSessionsAction(target),
				banUserAction(target, "Must refuse", null),
				unbanUserAction(target),
				revokeSessionAction("unrelated-session"),
				revokeAllUserSessionsAction(target),
			])) {
				expect(result).toMatchObject({ success: false, code: "AuthorizationError" });
			}
			const row = await pool().query(`SELECT banned FROM "user" WHERE id=$1`, [target]);
			expect(row.rows[0].banned).toBeFalsy();
		},
	);
	it("persists exact ban reason and expiry, invokes canonical invalidation, then clears both on unban", async () => {
		const result = await banUserAction(target, "Synthetic evidence", "2027-01-02T13:45:00Z");
		expect(result.success).toBe(true);
		expect(authBoundary.invalidateSessions).toHaveBeenCalledWith(target);
		const banned = await listUsersAction({ search: `${target}@`, organizationId: org }, 1, 20);
		if (!banned.success) throw Error("Ban readback failed");
		expect(banned.data.data[0]).toMatchObject({
			banned: true,
			banReason: "Synthetic evidence",
			banExpires: new Date("2027-01-02T13:45:00Z"),
		});
		expect((await unbanUserAction(target)).success).toBe(true);
		const restored = await listUsersAction({ search: `${target}@`, organizationId: org }, 1, 20);
		if (!restored.success) throw Error("Unban readback failed");
		expect(restored.data.data[0]).toMatchObject({
			banned: false,
			banReason: null,
			banExpires: null,
		});
	});
	it("revokes only the selected session, then all remaining target sessions with persisted list readback", async () => {
		for (let i = 0; i < 2; i++)
			await pool().query(
				`INSERT INTO session(id,user_id,token,expires_at,created_at,updated_at) VALUES($1,$2,$3,'2027-01-01T00:00:00Z',now(),now())`,
				[`${prefix}-session-${i}`, target, randomUUID()],
			);
		expect((await revokeSessionAction(`${prefix}-session-0`)).success).toBe(true);
		const one = await listUserSessionsAction(target);
		if (!one.success) throw Error("Session readback failed");
		expect(one.data.map((entry) => Object.keys(entry).sort())).toEqual([
			["createdAt", "expiresAt", "id", "ipAddress", "userAgent"],
		]);
		expect(one.data.map((entry) => entry.id)).toEqual([`${prefix}-session-1`]);
		expect(await revokeAllUserSessionsAction(target)).toMatchObject({ success: true, data: 1 });
		expect(await listUserSessionsAction(target)).toEqual({ success: true, data: [] });
	});
});
