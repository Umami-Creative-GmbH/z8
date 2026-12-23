import type { DBAdapter } from "@better-auth/core/db/adapter";
import { admin as adminPlugin } from "better-auth/plugins/admin";
import { organization as organizationPlugin } from "better-auth/plugins/organization";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	events: [] as string[],
	protect: vi.fn(),
	acquireUsers: vi.fn(),
	revoke: vi.fn(),
	postCommit: vi.fn(),
	createRollouts: vi.fn(),
	joinedOn: [] as unknown[],
	failJoining: false,
	currentSlug: "org",
	beforeUpdate: vi.fn(),
}));

vi.mock("@/lib/authorization/authorization-mutation", () => ({
	protectAuthorizationMutation: mocks.protect,
}));
vi.mock("@/lib/time-tracking/work-transaction", () => ({
	acquireExclusiveUserConfigurationAccessGuards: mocks.acquireUsers,
}));
vi.mock("@/lib/approvals/workflow/organization-rollout", () => ({
	createOrganizationApprovalRollouts: mocks.createRollouts,
}));
vi.mock("@/lib/organization/tracking-setup", () => ({
	createOrganizationTrackingSettings: vi.fn(),
}));
vi.mock("./member-removal-cleanup", () => ({
	revokeRemovedMemberAccessInTransaction: mocks.revoke,
	completeRemovedMemberCleanupPostCommit: mocks.postCommit,
}));

const {
	createCoordinatedOrganizationHooks,
	handleCoordinatedAuthRequest,
	isCoordinatedAuthMutationPath,
	recordMemberRemovalActor,
} = await import("./auth-mutation-coordination");
const {
	captureAuthTransactions,
	runCoordinatedAuthMutation,
	UncoordinatedAuthMutationError,
} = await import("./auth-transaction");

const organization = {
	id: "org-1",
	name: "Org",
	slug: "org",
	createdAt: new Date(),
};
const user = { id: "actor", email: "actor@example.test" } as never;
const member = {
	id: "member-1",
	organizationId: "org-1",
	userId: "target",
	role: "member",
	createdAt: new Date(),
};

/** A Better Auth adapter whose transactions run on a captured fake drizzle transaction. */
function coordinatedAuth() {
	const transaction = { marker: "tx" };
	const outcome = { committed: 0, rolledBack: 0 };
	const database = captureAuthTransactions({
		async transaction<T>(callback: (tx: typeof transaction) => Promise<T>) {
			try {
				const result = await callback(transaction);
				outcome.committed += 1;
				mocks.events.push("commit");
				return result;
			} catch (error) {
				outcome.rolledBack += 1;
				throw error;
			}
		},
	});
	const adapter = {
		transaction: <T>(callback: (trx: unknown) => Promise<T>) =>
			database.transaction(() => callback({})),
	} as unknown as DBAdapter;
	return { transaction, outcome, context: { adapter } };
}

function hooks() {
	return createCoordinatedOrganizationHooks({
		beforeUpdateOrganization: mocks.beforeUpdate,
		findOrganizationSlug: async () => mocks.currentSlug,
		beforeCreateInvitation: vi.fn(),
		joinOnAcceptedInvitation: vi.fn(async (transaction: unknown) => {
			mocks.events.push("join-accepted");
			mocks.joinedOn.push(transaction);
			return async () => {
				mocks.events.push("after-accept");
			};
		}),
		joinOnAddedMember: vi.fn(async (transaction: unknown) => {
			if (mocks.failJoining) throw new Error("joining failed");
			mocks.events.push("join-added");
			mocks.joinedOn.push(transaction);
			return async () => {
				mocks.events.push("after-add");
			};
		}),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.events.length = 0;
	mocks.joinedOn.length = 0;
	mocks.failJoining = false;
	mocks.currentSlug = "org";
	mocks.revoke.mockImplementation(async () => {
		mocks.events.push("revoke");
		return { accessRestored: false, sessionTokens: ["token-1"] };
	});
	mocks.postCommit.mockImplementation(async () => {
		mocks.events.push("post-commit");
	});
});

describe("coordinated organization hooks", () => {
	it("protects the member's user in the role update's own transaction", async () => {
		const auth = coordinatedAuth();
		await runCoordinatedAuthMutation(auth.context, () =>
			hooks().beforeUpdateMemberRole!({
				member,
				newRole: "admin",
				user,
				organization,
			}),
		);

		expect(mocks.protect).toHaveBeenCalledExactlyOnceWith(auth.transaction, {
			organizationId: "org-1",
			userIds: ["target"],
		});
	});

	it.each([
		[
			"beforeUpdateMemberRole",
			{ member, newRole: "admin", user, organization },
		],
		["beforeRemoveMember", { member, user, organization }],
		["beforeAddMember", { member, user, organization }],
		["beforeAcceptInvitation", { invitation: {}, user, organization }],
		["beforeDeleteOrganization", { organization, user }],
		["afterRemoveMember", { member, user, organization }],
		[
			"beforeCreateOrganization",
			{ organization: { name: "Org", slug: "org" }, user },
		],
		["afterCreateOrganization", { organization, member, user }],
		["afterAddMember", { member, user, organization }],
		["afterAcceptInvitation", { invitation: {}, member, user, organization }],
	] as const)(
		"fails closed when %s runs outside a coordinated transaction",
		async (name, data) => {
			const hook = hooks()[name] as (input: unknown) => Promise<unknown>;

			await expect(hook(data)).rejects.toBeInstanceOf(
				UncoordinatedAuthMutationError,
			);
			expect(mocks.protect).not.toHaveBeenCalled();
			expect(mocks.revoke).not.toHaveBeenCalled();
			expect(mocks.createRollouts).not.toHaveBeenCalled();
		},
	);

	it("creates the organization's approval rollout rows in its creation transaction", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		mocks.createRollouts.mockImplementation(async () => {
			mocks.events.push("rollouts");
		});
		await runCoordinatedAuthMutation(auth.context, async () => {
			await organizationHooks.beforeCreateOrganization!({
				organization: { name: "Org", slug: "org" },
				user,
			});
			await organizationHooks.afterCreateOrganization!({
				organization,
				member,
				user,
			});
			mocks.events.push("creation-end");
		});

		expect(mocks.createRollouts).toHaveBeenCalledExactlyOnceWith(
			auth.transaction,
			"org-1",
		);
		expect(mocks.events).toEqual(["rollouts", "creation-end", "commit"]);
	});

	it("rolls back the organization when its rollout rows cannot be written", async () => {
		const auth = coordinatedAuth();
		mocks.createRollouts.mockRejectedValueOnce(
			new Error("rollout write failed"),
		);

		await expect(
			runCoordinatedAuthMutation(auth.context, () =>
				hooks().afterCreateOrganization!({ organization, member, user }),
			),
		).rejects.toThrow("rollout write failed");
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });
	});

	it("protects the removed, added and accepting users and the deleted organization", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		await runCoordinatedAuthMutation(auth.context, async () => {
			await organizationHooks.beforeRemoveMember!({
				member,
				user,
				organization,
			});
			await organizationHooks.beforeAddMember!({ member, user, organization });
			await organizationHooks.beforeAcceptInvitation!({
				invitation: {} as never,
				user,
				organization,
			});
			await organizationHooks.beforeDeleteOrganization!({ organization, user });
		});

		expect(mocks.protect.mock.calls).toEqual([
			[auth.transaction, { organizationId: "org-1", userIds: ["target"] }],
			[auth.transaction, { organizationId: "org-1", userIds: ["target"] }],
			[auth.transaction, { organizationId: "org-1", userIds: ["actor"] }],
			[auth.transaction, { organizationId: "org-1", organizationWide: true }],
		]);
	});

	it("revokes access in the removal transaction and clears sessions and seats after commit", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		await runCoordinatedAuthMutation(auth.context, async () => {
			await organizationHooks.beforeRemoveMember!({
				member,
				user,
				organization,
			});
			await organizationHooks.afterRemoveMember!({
				member,
				user,
				organization,
			});
			mocks.events.push("removal-end");
		});

		expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(
			auth.transaction,
			"target",
			"org-1",
			{},
		);
		expect(mocks.postCommit).toHaveBeenCalledExactlyOnceWith({
			organizationId: "org-1",
			sessionTokens: ["token-1"],
		});
		expect(mocks.events).toEqual([
			"revoke",
			"removal-end",
			"commit",
			"post-commit",
		]);
	});

	it("audits the removal's side effects under the admin who requested it (#1014)", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		await runCoordinatedAuthMutation(auth.context, async () => {
			recordMemberRemovalActor(auth.transaction, "admin-1");
			await organizationHooks.beforeRemoveMember!({
				member,
				user,
				organization,
			});
			await organizationHooks.afterRemoveMember!({
				member,
				user,
				organization,
			});
		});

		expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(
			auth.transaction,
			"target",
			"org-1",
			{
				actorUserId: "admin-1",
			},
		);
	});

	it("joins in the membership's transaction and runs joining's after-commit step after the commit", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		await runCoordinatedAuthMutation(auth.context, async () => {
			await organizationHooks.afterAddMember!({ member, user, organization });
			await organizationHooks.afterAcceptInvitation!({
				invitation: {} as never,
				member,
				user,
				organization,
			});
			mocks.events.push("membership-end");
		});

		expect(mocks.joinedOn).toEqual([auth.transaction, auth.transaction]);
		expect(mocks.events).toEqual([
			"join-added",
			"join-accepted",
			"membership-end",
			"commit",
			"after-add",
			"after-accept",
		]);
	});

	it("rolls the membership back when joining fails", async () => {
		const auth = coordinatedAuth();
		mocks.failJoining = true;

		await expect(
			runCoordinatedAuthMutation(auth.context, () =>
				hooks().afterAddMember!({ member, user, organization }),
			),
		).rejects.toThrow("joining failed");
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });
		expect(mocks.events).not.toContain("after-add");
	});

	it("rolls back the removal when in-transaction access revocation fails", async () => {
		const auth = coordinatedAuth();
		const organizationHooks = hooks();
		mocks.revoke.mockRejectedValueOnce(new Error("revocation failed"));

		await expect(
			runCoordinatedAuthMutation(auth.context, async () => {
				await organizationHooks.beforeRemoveMember!({
					member,
					user,
					organization,
				});
				await organizationHooks.afterRemoveMember!({
					member,
					user,
					organization,
				});
			}),
		).rejects.toThrow("revocation failed");
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });
		expect(mocks.postCommit).not.toHaveBeenCalled();
	});

	it("rolls back a removal whose member was not guarded before the delete", async () => {
		const auth = coordinatedAuth();

		await expect(
			runCoordinatedAuthMutation(auth.context, () =>
				hooks().afterRemoveMember!({ member, user, organization }),
			),
		).rejects.toBeInstanceOf(UncoordinatedAuthMutationError);
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });
		expect(mocks.revoke).not.toHaveBeenCalled();
	});
});

describe("reserved organization slugs", () => {
	const reserved = {
		body: { code: "ORGANIZATION_SLUG_RESERVED" },
		status: "BAD_REQUEST",
	};
	const update = (data: { name?: string; slug?: string }) =>
		hooks().beforeUpdateOrganization!({ organization: data, user, member });

	it.each([
		"www",
		"docs",
		"argocd",
		"ui",
		"app",
		"api",
		"admin",
		"auth",
		"login",
		"mail",
		"smtp",
		"status",
		"staging",
		"telemetry",
		"insights",
		"compliance",
		"cdn",
		"assets",
		"Docs",
		"ARGOCD",
		" docs ",
		"orgid-6f7267",
		"OrgId-anything",
	])("refuses to create an organization or change its slug to %j", async (slug) => {
		const auth = coordinatedAuth();
		await expect(
			runCoordinatedAuthMutation(auth.context, () =>
				hooks().beforeCreateOrganization!({
					organization: { name: "Org", slug },
					user,
				}),
			),
		).rejects.toMatchObject(reserved);
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });

		await expect(update({ slug })).rejects.toMatchObject(reserved);
	});

	it.each(["acme", "docs-team", "my-app", "orgid", "organization"])(
		"accepts the free slug %j",
		async (slug) => {
			const auth = coordinatedAuth();
			await runCoordinatedAuthMutation(auth.context, () =>
				hooks().beforeCreateOrganization!({
					organization: { name: "Org", slug },
					user,
				}),
			);
			await update({ slug });
			expect(auth.outcome.committed).toBe(1);
		},
	);

	it("lets an organization that already has a reserved slug save other changes", async () => {
		mocks.currentSlug = "docs";

		await update({ name: "Renamed" });
		await update({ name: "Renamed", slug: "docs" });
		await update({ slug: "acme" });

		expect(mocks.beforeUpdate).toHaveBeenCalledTimes(3);
		await expect(update({ slug: "Docs" })).rejects.toMatchObject(reserved);
		await expect(update({ slug: "api" })).rejects.toMatchObject(reserved);
	});
});

describe("coordinated auth HTTP mutations", () => {
	const organizationEndpoints = organizationPlugin().endpoints;
	const adminEndpoints = adminPlugin().endpoints;

	it.each([
		organizationEndpoints.createOrganization.path,
		organizationEndpoints.updateMemberRole.path,
		organizationEndpoints.removeMember.path,
		organizationEndpoints.leaveOrganization.path,
		organizationEndpoints.acceptInvitation.path,
		organizationEndpoints.deleteOrganization.path,
		adminEndpoints.setRole.path,
		adminEndpoints.banUser.path,
		adminEndpoints.unbanUser.path,
		adminEndpoints.adminUpdateUser.path,
		adminEndpoints.removeUser.path,
	])("coordinates %s", (path) => {
		expect(isCoordinatedAuthMutationPath(path)).toBe(true);
	});

	it("resolves every coordinated endpoint to an HTTP path", () => {
		expect(organizationEndpoints.updateMemberRole.path).toBe(
			"/organization/update-member-role",
		);
		expect(organizationEndpoints.createOrganization.path).toBe(
			"/organization/create",
		);
		expect(
			isCoordinatedAuthMutationPath("/organization/get-full-organization"),
		).toBe(false);
	});

	it("passes other requests through without a transaction", async () => {
		const auth = coordinatedAuth();
		const response = await handleCoordinatedAuthRequest(
			auth.context,
			new Request("https://app.test/api/auth/get-session"),
			async () => new Response("ok"),
		);

		expect(await response.text()).toBe("ok");
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 0 });
	});

	it("commits a successful coordinated request", async () => {
		const auth = coordinatedAuth();
		const response = await handleCoordinatedAuthRequest(
			auth.context,
			new Request("https://app.test/api/auth/organization/update-member-role", {
				method: "POST",
			}),
			async () => Response.json({ ok: true }),
		);

		expect(response.status).toBe(200);
		expect(auth.outcome).toEqual({ committed: 1, rolledBack: 0 });
	});

	it("rolls back a failed coordinated request and still returns its response", async () => {
		const auth = coordinatedAuth();
		const response = await handleCoordinatedAuthRequest(
			auth.context,
			new Request("https://app.test/api/auth/organization/leave/", {
				method: "POST",
			}),
			async () => Response.json({ code: "FORBIDDEN" }, { status: 403 }),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ code: "FORBIDDEN" });
		expect(auth.outcome).toEqual({ committed: 0, rolledBack: 1 });
	});
});
