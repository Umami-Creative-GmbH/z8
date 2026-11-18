import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const admission = vi.hoisted(() => ({
	actor: { id: "", email: "synthetic@example.test", role: "admin", banned: false },
	sessionId: "current-synthetic-session",
}));
vi.mock("@/lib/auth/request-session", () => ({
	getRequestSession: async () => ({ user: admission.actor, session: { id: admission.sessionId } }),
}));
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
// This route's only outbound queue boundary. Real delivery is not asserted.
vi.mock("@/lib/queue", () => ({ addOrganizationDeletionNotificationJob: vi.fn() }));

import {
	deleteOrganizationAction,
	listOrganizationsAction,
	suspendOrganizationAction,
	unsuspendOrganizationAction,
} from "./actions";

const prefix = `r056-${randomUUID()}`;
const ids = ["suspend", "grace", "immediate"].map((suffix) => `${prefix}-${suffix}`);
beforeAll(async () => {
	admission.actor.id = `${prefix}-admin`;
	const pool = integrationAdminPool();
	await pool.query(
		'insert into "user" (id,name,email,role,email_verified) values ($1,$2,$3,$4,true)',
		[admission.actor.id, "Synthetic platform administrator", `${prefix}@example.test`, "admin"],
	);
	for (const id of ids)
		await pool.query("insert into organization (id,name,slug,created_at) values ($1,$1,$1,now())", [
			id,
		]);
});
afterAll(async () => {
	const pool = integrationAdminPool();
	await pool.query("delete from platform_admin_audit_log where admin_user_id=$1", [
		admission.actor.id,
	]);
	await pool.query("delete from organization where id=any($1::text[])", [ids]);
	await pool.query('delete from "user" where id=$1', [admission.actor.id]);
});
describe("canonical platform organization actions with PostgreSQL", () => {
	it("refuses reads and commands captured under a replaced session for the same operator", async () => {
		const retired = "retired-synthetic-session";
		const refused = { success: false, code: "AuthorizationError" };
		expect(await listOrganizationsAction({ search: ids[0] }, 1, 20, retired)).toMatchObject(
			refused,
		);
		expect(await deleteOrganizationAction(ids[0], true, true, retired)).toMatchObject(refused);
		const current = await listOrganizationsAction({ search: ids[0] }, 1, 20, admission.sessionId);
		expect(current.success && current.data.data[0]).toMatchObject({ id: ids[0], deletedAt: null });
		const { rows } = await integrationAdminPool().query(
			"select 1 from platform_admin_audit_log where target_id=$1 and action='delete_org'",
			[ids[0]],
		);
		expect(rows).toHaveLength(0);
	});

	it("persists the exact suspension reason and reads unsuspension back through the list", async () => {
		expect(
			(
				await suspendOrganizationAction(
					ids[0],
					"Dedicated synthetic suspension reason",
					admission.sessionId,
				)
			).success,
		).toBe(true);
		const suspended = await listOrganizationsAction({ search: ids[0] }, 1, 20, admission.sessionId);
		expect(suspended.success && suspended.data.data[0]).toMatchObject({
			id: ids[0],
			isSuspended: true,
			suspendedReason: "Dedicated synthetic suspension reason",
		});
		expect((await unsuspendOrganizationAction(ids[0], admission.sessionId)).success).toBe(true);
		const active = await listOrganizationsAction({ search: ids[0] }, 1, 20, admission.sessionId);
		expect(active.success && active.data.data[0]).toMatchObject({
			isSuspended: false,
			suspendedReason: null,
		});
	});
	it.each([
		[1, false],
		[2, true],
	] as const)(
		"persists target %s deletion with immediate=%s and notifications off",
		async (index, immediate) => {
			expect(
				(await deleteOrganizationAction(ids[index], immediate, true, admission.sessionId)).success,
			).toBe(true);
			const read = await listOrganizationsAction(
				{ search: ids[index], status: "deleted" },
				1,
				20,
				admission.sessionId,
			);
			expect(read.success && read.data.data[0]).toMatchObject({
				id: ids[index],
				deletedAt: expect.any(Date),
			});
			const { rows } = await integrationAdminPool().query(
				"select metadata from platform_admin_audit_log where target_id=$1 and action='delete_org'",
				[ids[index]],
			);
			expect(JSON.parse(rows[0].metadata)).toMatchObject({ immediate, skipNotification: true });
		},
	);
	it.each(["user", "banned"])("refuses %s actors before listing or mutating", async (variant) => {
		admission.actor.role = variant === "user" ? "user" : "admin";
		admission.actor.banned = variant === "banned";
		try {
			expect((await listOrganizationsAction({}, 1, 20, admission.sessionId)).success).toBe(false);
			expect(
				(await suspendOrganizationAction(ids[0], "Must not write", admission.sessionId)).success,
			).toBe(false);
		} finally {
			admission.actor.role = "admin";
			admission.actor.banned = false;
		}
	});
});
