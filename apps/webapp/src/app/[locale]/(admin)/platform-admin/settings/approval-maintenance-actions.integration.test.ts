import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import { forceDeleteApprovalAction } from "./approval-maintenance-actions";
import {
	readMaintenanceFixture,
	seedMaintenanceFixture,
} from "./approval-maintenance.test-fixture";

// Request/session is the system boundary here. This is not a live-browser auth command.
const request = vi.hoisted(() => ({
	user: { id: "", email: "fixture@example.test", role: "admin", banned: false },
}));
vi.mock("@/lib/auth/request-session", () => ({
	getRequestSession: async () => ({ user: request.user }),
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/queue", () => ({ addOrganizationDeletionNotificationJob: vi.fn() }));

const organizationId = process.env.R057_TARGET_ORG ?? "";
beforeAll(async () => {
	const result = await integrationAdminPool().query(
		"select u.id from member m join \"user\" u on u.id=m.user_id join organization o on o.id=m.organization_id where m.organization_id=$1 and u.role='admin' and o.name='R057 owned maintenance fixture'",
		[organizationId],
	);
	if (!result.rows[0])
		throw Error("Own publicly initialized platform administrator prerequisite required");
	request.user.id = result.rows[0].id;
});
beforeEach(() => {
	request.user.role = "admin";
	request.user.banned = false;
});

describe("canonical settings maintenance action on guarded PostgreSQL", () => {
	it("deletes explicitly linked approval records, preserves source identity/dates/status and writes the exact audit target", async () => {
		const target = await seedMaintenanceFixture(organizationId);
		const before = await readMaintenanceFixture(target);
		const result = await forceDeleteApprovalAction({
			organizationId,
			approvalId: target.approvalId,
		});
		expect(result.success).toBe(true);
		if (!result.success) throw Error("Expected deletion");
		expect(result.data.workflows).toEqual([target.approvalId]);
		expect(result.data.legacyRequests).toEqual([target.legacyId]);
		const after = await readMaintenanceFixture(target);
		expect(after).toEqual({
			source: [{ ...before.source[0], approval_workflow_id: null }],
			workflow: [],
			legacy: [],
			stages: [],
		});
		const audit = await integrationAdminPool().query(
			"select target_id,metadata from platform_admin_audit_log where admin_user_id=$1 and action='force_delete_approval' and target_id=$2",
			[request.user.id, target.approvalId],
		);
		expect(audit.rows).toHaveLength(1);
		expect(JSON.parse(audit.rows[0].metadata).organizationId).toBe(organizationId);
	});
	it("refuses an ambiguous ID in both stores without removing the graph", async () => {
		const target = await seedMaintenanceFixture(organizationId, true);
		const before = await readMaintenanceFixture(target);
		expect(
			await forceDeleteApprovalAction({ organizationId, approvalId: target.approvalId }),
		).toMatchObject({ success: false, code: "APPROVAL_AMBIGUOUS" });
		expect(await readMaintenanceFixture(target)).toEqual(before);
	});
	it("refuses the wrong organization without removing the graph", async () => {
		const target = await seedMaintenanceFixture(organizationId);
		const before = await readMaintenanceFixture(target);
		expect(
			await forceDeleteApprovalAction({
				organizationId: "r057-no-such-owned-target",
				approvalId: target.approvalId,
			}),
		).toMatchObject({ success: false, code: "APPROVAL_NOT_FOUND" });
		expect(await readMaintenanceFixture(target)).toEqual(before);
	});
	it.each(["owner", "manager", "employee"])(
		"refuses global %s despite a valid target",
		async (role) => {
			request.user.role = role;
			expect(
				await forceDeleteApprovalAction({
					organizationId,
					approvalId: "10000000-0000-4000-8000-000000000001",
				}),
			).toMatchObject({ success: false, code: "UNAUTHORIZED" });
		},
	);
	it("refuses a banned platform admin", async () => {
		request.user.banned = true;
		expect(
			await forceDeleteApprovalAction({
				organizationId,
				approvalId: "10000000-0000-4000-8000-000000000001",
			}),
		).toMatchObject({ success: false, code: "UNAUTHORIZED" });
	});
	it("refuses malformed UUIDs at the public action boundary", async () => {
		expect(
			await forceDeleteApprovalAction({ organizationId, approvalId: "invalid" }),
		).toMatchObject({ success: false, code: "INVALID_INPUT" });
	});
});
