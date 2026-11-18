import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import {
	getApprovalEscalationOverview,
	updateApprovalEscalationPolicy,
} from "../approval-escalation/actions";
import {
	getApprovalPolicies,
	getEmployeeGroups,
	upsertApprovalPolicy,
	upsertEmployeeGroup,
} from "./actions";

const request = vi.hoisted(() => ({
	current: null as null | {
		user: { id: string; name: string; email: string };
		session: { id: string; userId: string; activeOrganizationId: string };
	},
}));
vi.mock("@/lib/auth/request-session", () => ({ getRequestSession: async () => request.current }));
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);

describe("approval settings public policy and group actions", () => {
	let fixture: LifecycleDatabaseFixture;
	let otherOrg: string;
	let otherOwner: string;
	let member: string;
	function signIn(userId = fixture.ownerUserId, organizationId = fixture.organizationId) {
		request.current = {
			user: { id: userId, name: "Synthetic actor", email: `${userId}@example.test` },
			session: { id: "1753-session", userId, activeOrganizationId: organizationId },
		};
	}
	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
		otherOrg = await fixture.createOrganization();
		otherOwner = (await fixture.seedEmployee({ organizationId: otherOrg, role: "owner" })).userId;
		member = (await fixture.seedEmployee()).userId;
	});
	afterAll(async () => fixture?.close());

	it("creates and edits a policy through public readback with its group condition and stages intact", async () => {
		signIn();
		expect(
			await upsertEmployeeGroup({
				name: "Operations",
				description: "Routing cohort",
				isActive: true,
				employeeIds: [fixture.employeeId],
			}),
		).toMatchObject({ success: true });
		const groups = await getEmployeeGroups();
		if (!groups.success) throw new Error("Expected authorized groups");
		expect(groups.data).toHaveLength(1);
		const input = {
			name: "Operations review",
			description: "Sensitive requests",
			isActive: true,
			priority: 10,
			conditions: [
				{
					conditionType: "employee_group" as const,
					operator: "equals" as const,
					value: groups.data[0].id,
				},
			],
			stages: [
				{
					id: "stage-1",
					stepOrder: 1,
					label: "Manager review",
					approverType: "direct_manager" as const,
					fallbackBehavior: "fail" as const,
				},
			],
		};
		expect(await upsertApprovalPolicy(input)).toMatchObject({ success: true });
		const listed = await getApprovalPolicies();
		if (!listed.success) throw new Error("Expected authorized policies");
		expect(listed.data).toHaveLength(1);
		const id = listed.data[0].id;
		expect(await upsertApprovalPolicy({ ...input, id, name: "Operations approval" })).toMatchObject(
			{ success: true },
		);
		const saved = await getApprovalPolicies();
		expect(saved).toMatchObject({
			success: true,
			data: [
				{
					id,
					name: "Operations approval",
					conditions: [{ employeeGroupId: groups.data[0].id }],
					stages: [{ label: "Manager review", fallbackBehavior: "fail" }],
				},
			],
		});
		signIn(otherOwner, otherOrg);
		expect(await getApprovalPolicies()).toEqual({ success: true, data: [] });
		expect(await upsertApprovalPolicy({ ...input, id })).toMatchObject({ success: false });
	});
	it("refuses a member and a signed-out caller without widening organization scope", async () => {
		signIn(member);
		expect(await getApprovalPolicies()).toMatchObject({ success: false });
		expect(await getEmployeeGroups()).toMatchObject({ success: false });
		expect(await getApprovalEscalationOverview()).toMatchObject({ success: false });
		request.current = null;
		expect(await getApprovalPolicies()).toMatchObject({ success: false });
	});
	it("reads and saves escalation through its canonical management action and revision", async () => {
		signIn();
		const initial = await getApprovalEscalationOverview();
		if (!initial.success) throw new Error("Expected approval manager access");
		expect(
			await updateApprovalEscalationPolicy({
				enabled: false,
				expectedRevision: initial.data.policy.revision,
				responseWindowHours: 36,
				reason: "Synthetic settings contract",
			}),
		).toMatchObject({ success: true });
		const saved = await getApprovalEscalationOverview();
		expect(saved).toMatchObject({
			success: true,
			data: {
				policy: { enabled: false, responseWindowHours: 36 },
				revisions: expect.arrayContaining([
					expect.objectContaining({ reason: "Synthetic settings contract" }),
				]),
			},
		});
	});
});
