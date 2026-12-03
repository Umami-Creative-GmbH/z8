import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StubCaller } from "@/test/organization-action";
import { AVATAR_LOOKUP_LIMIT } from "./avatar-directory";

const mocks = vi.hoisted(() => ({
	caller: null as StubCaller | null,
	readAvatarIdentities: vi.fn(async (_database: unknown, _input: unknown) => ({})),
	scopedDb: { name: "scoped-db" },
}));

vi.mock("@/lib/effect/runtime", async () => {
	const { runtimeModuleOver } = await import("@/test/effect-runtime");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return runtimeModuleOver(organizationActionStubLayer(() => mocks.caller, { db: mocks.scopedDb }));
});
vi.mock("./avatar-identities", () => ({ readAvatarIdentities: mocks.readAvatarIdentities }));

const { resolveAvatarIdentities } = await import("./actions");

const orgMember: StubCaller = {
	userId: "user-1",
	activeOrganizationId: "org-1",
	membershipRole: "member",
	employee: { id: "employee-1", role: "employee", former: false },
};

describe("resolveAvatarIdentities", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.caller = null;
	});

	it("reads the ids in the caller's active organization for any member", async () => {
		mocks.caller = orgMember;
		const found = { "user-2": { userId: "user-2", image: "https://cdn.example.test/2.webp" } };
		mocks.readAvatarIdentities.mockResolvedValueOnce(found);

		await expect(resolveAvatarIdentities(["user-2", "employee-9"])).resolves.toEqual({
			success: true,
			data: found,
		});
		expect(mocks.readAvatarIdentities).toHaveBeenCalledWith(mocks.scopedDb, {
			organizationId: "org-1",
			ids: ["user-2", "employee-9"],
		});
	});

	it("answers no ids without reading", async () => {
		mocks.caller = orgMember;

		await expect(resolveAvatarIdentities([])).resolves.toEqual({ success: true, data: {} });
		expect(mocks.readAvatarIdentities).not.toHaveBeenCalled();
	});

	it.each([
		["a former employee", { ...orgMember, employee: { ...orgMember.employee!, former: true } }],
		["a pending membership", { ...orgMember, membershipRole: null }],
		["a signed-out caller", null],
		["a caller without an active organization", { ...orgMember, activeOrganizationId: null }],
	])("refuses %s", async (_case, caller) => {
		mocks.caller = caller;

		await expect(resolveAvatarIdentities(["user-2"])).resolves.toMatchObject({ success: false });
		expect(mocks.readAvatarIdentities).not.toHaveBeenCalled();
	});

	it.each([
		["more ids than one lookup carries", Array.from({ length: AVATAR_LOOKUP_LIMIT + 1 }, String)],
		["an empty id", [""]],
		["an overlong id", ["x".repeat(200)]],
	])("refuses %s", async (_case, ids) => {
		mocks.caller = orgMember;

		await expect(resolveAvatarIdentities(ids)).resolves.toMatchObject({ success: false });
		expect(mocks.readAvatarIdentities).not.toHaveBeenCalled();
	});
});
