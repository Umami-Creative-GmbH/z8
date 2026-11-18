import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapSessionUserToAuthContextUser } from "./auth/auth-context-user";

describe("mapSessionUserToAuthContextUser", () => {
	it("exposes trimmed first and last names while preserving the existing name", () => {
		expect(
			mapSessionUserToAuthContextUser({
				id: "user_123",
				email: "ada@example.com",
				name: "Ada Lovelace",
				firstName: "  Ada ",
				lastName: " Lovelace  ",
				canCreateOrganizations: true,
			}),
		).toMatchObject({
			id: "user_123",
			email: "ada@example.com",
			name: "Ada Lovelace",
			firstName: "Ada",
			lastName: "Lovelace",
			canCreateOrganizations: true,
		});
	});

	it("drops blank structured names and keeps compatibility defaults", () => {
		expect(
			mapSessionUserToAuthContextUser({
				id: "user_456",
				email: "grace@example.com",
				name: "Grace Hopper",
				firstName: "  ",
				lastName: undefined,
			}),
		).toMatchObject({
			name: "Grace Hopper",
			firstName: undefined,
			lastName: undefined,
			canCreateOrganizations: false,
		});
	});
});

const mockState = vi.hoisted(() => ({
	selectResults: [] as unknown[][],
	getSession: vi.fn(),
	connection: vi.fn(async () => undefined),
	canAccessOrganization: vi.fn(async () => true),
}));

vi.mock("@/lib/organization-mfa/organization-access", () => ({
	canAccessOrganization: mockState.canAccessOrganization,
}));

function queryBuilder(result: unknown[]) {
	const builder = Object.assign(Promise.resolve(result), {
		from: vi.fn(() => builder),
		innerJoin: vi.fn(() => builder),
		where: vi.fn(() => builder),
		limit: vi.fn(async () => result),
	});
	return builder;
}

vi.mock("next/headers", () => ({
	headers: vi.fn(async () => new Headers()),
}));

vi.mock("next/server", () => ({
	connection: mockState.connection,
}));

vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: mockState.getSession,
		},
	},
}));

vi.mock("@/db", () => ({
	db: {
		select: vi.fn(() => queryBuilder(mockState.selectResults.shift() ?? [])),
	},
}));

const { getPrincipalContext, getSettingsAccessInputForUser, isOrgAdminCasl } =
	await import("./auth-helpers");

describe("SSO-required organization authorization boundaries", () => {
	beforeEach(() => {
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1", role: "admin" },
			session: {
				id: "session-1",
				userId: "user-1",
				activeOrganizationId: "org-1",
			},
		});
		mockState.canAccessOrganization.mockResolvedValue(false);
		mockState.selectResults = [
			[{ id: "member-1", role: "owner" }],
			[{ id: "employee-1", role: "admin", isActive: true }],
		];
	});

	it("does not expose active org context or platform-admin abilities without SSO proof", async () => {
		const { getAuthContext } = await import("./auth-helpers");
		expect(await getAuthContext()).toBeNull();
		expect(await getPrincipalContext()).toBeNull();
	});

	it("denies membership and admin/owner checks for a nonactive SSO organization", async () => {
		const { verifyOrgMembership, getVerifiedOrgContext } = await import(
			"./auth-helpers"
		);
		expect(await verifyOrgMembership("org-other")).toMatchObject({
			isValid: false,
		});
		expect(await getVerifiedOrgContext("org-other")).toBeNull();
		expect(await isOrgAdminCasl("org-other")).toBe(false);
	});

	it("no longer exports isOrgOwnerCasl", async () => {
		const helpers = await import("./auth-helpers");
		expect(helpers).not.toHaveProperty("isOrgOwnerCasl");
	});

	it("does not derive settings authorization from membership alone", async () => {
		expect(
			await getSettingsAccessInputForUser("user-1", "org-other"),
		).toMatchObject({ membershipRole: null, employeeRole: null });
	});

	it("does not turn a quarantined platform-admin session into unrestricted global abilities", async () => {
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1", role: "admin" },
			session: {
				id: "session-1",
				userId: "user-1",
				activeOrganizationId: null,
			},
			ssoRequired: true,
		});
		expect(await getPrincipalContext()).toBeNull();
	});
});

beforeEach(() => {
	mockState.canAccessOrganization.mockResolvedValue(true);
});

describe("getAuthContext", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.selectResults = [];
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1", role: "user" },
			session: { id: "session-1", activeOrganizationId: "org-1" },
		});
	});

	it("does not start the session query until the request connection opens", async () => {
		// Runtime prefetches prerender with request data but must not start I/O;
		// connection() hangs there, so the session query must wait behind it.
		let openConnection: () => void = () => {};
		mockState.connection.mockReturnValueOnce(
			new Promise<undefined>((resolve) => {
				openConnection = () => resolve(undefined);
			}),
		);
		const { getAuthContext } = await import("./auth-helpers");

		const pending = getAuthContext();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockState.getSession).not.toHaveBeenCalled();

		openConnection();
		await pending;
		expect(mockState.getSession).toHaveBeenCalledTimes(1);
	});

	it("binds settings access to the login that produced the authenticated context", async () => {
		mockState.selectResults = [
			[{ id: "member-1" }],
			[],
			[{ role: "owner" }],
			[],
		];
		const { getCurrentSettingsRouteContext } = await import("./auth-helpers");

		expect(await getCurrentSettingsRouteContext()).toMatchObject({
			accessTier: "orgAdmin",
			sessionId: "session-1",
			authContext: {
				user: { id: "user-1" },
				session: { activeOrganizationId: "org-1" },
				employee: null,
			},
		});
		expect(mockState.getSession).toHaveBeenCalledTimes(1);
	});

	it("does not load CASL permissions for a different login or organization than the admitted scope", async () => {
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1", role: "admin" },
			session: { id: "session-2", activeOrganizationId: "org-1" },
		});
		const { getAbility } = await import("./auth-helpers");
		const scope = { userId: "user-1", sessionId: "session-1", organizationId: "org-1" };

		expect(await getAbility(scope)).toBeNull();
		expect(
			await getAbility({ ...scope, sessionId: "session-2", organizationId: "org-2" }),
		).toBeNull();
		expect(mockState.canAccessOrganization).not.toHaveBeenCalled();

		const ability = await getAbility({ ...scope, sessionId: "session-2" });
		expect(ability?.can("manage", "Approval")).toBe(true);
		expect(mockState.canAccessOrganization).toHaveBeenCalledOnce();
	});

	it("requires current membership before exposing an employee", () => {
		const source = readFileSync(
			fileURLToPath(new URL("./auth-helpers.ts", import.meta.url)),
			"utf8",
		);
		const body = source.slice(
			source.indexOf("const getAuthContextWithSession"),
			source.indexOf("/**\n * Require authenticated user"),
		);

		expect(body).toContain("memberRecord");
		expect(body).toContain("memberRecord && employeeRecord");
	});

	it("requires approved membership in every organization membership helper", () => {
		const source = readFileSync(
			fileURLToPath(new URL("./auth-helpers.ts", import.meta.url)),
			"utf8",
		);

		for (const marker of [
			"export async function verifyOrgMembership",
			"export async function getSettingsAccessInputForUser",
			"export async function isOrgAdminCasl",
		]) {
			const start = source.indexOf(marker);
			const nextExport = source.indexOf("export ", start + marker.length);
			const body = source.slice(
				start,
				nextExport === -1 ? undefined : nextExport,
			);
			expect(body).toContain('eq(member.status, "approved")');
		}

		const settingsAccessBody = source.slice(
			source.indexOf("export async function getSettingsAccessInputForUser"),
			source.indexOf("export async function getSettingsAccessTierForUser"),
		);
		expect(settingsAccessBody).toContain(
			"membershipRecord && !employeeIsInactive",
		);
	});
});

describe("getPrincipalContext", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.selectResults = [];
		mockState.getSession.mockResolvedValue({
			user: { id: "user-1", role: "user" },
			session: { activeOrganizationId: "org-1" },
		});
	});

	it("loads assigned custom role permissions into the principal", async () => {
		mockState.selectResults = [
			[{ id: "member-1", organizationId: "org-1", role: "member" }],
			[
				{
					employee: {
						id: "employee-1",
						organizationId: "org-1",
						role: "employee",
						teamId: null,
					},
					hasOrganizationAccess: true,
				},
			],
			[],
			[
				{
					roleId: "role-1",
					roleName: "Works Council Reviewer",
					baseTier: "employee",
					action: "read",
					subject: "WorksCouncil",
				},
				{
					roleId: "role-1",
					roleName: "Works Council Reviewer",
					baseTier: "employee",
					action: "export",
					subject: "WorksCouncil",
				},
			],
			[],
		];

		const principal = await getPrincipalContext();

		expect(principal?.customRoles).toEqual([
			{
				roleId: "role-1",
				roleName: "Works Council Reviewer",
				baseTier: "employee",
				permissions: [
					{ action: "read", subject: "WorksCouncil" },
					{ action: "export", subject: "WorksCouncil" },
				],
			},
		]);
	});

	it("drops employee authorization when organization membership is removed", async () => {
		mockState.selectResults = [
			[],
			[
				{
					employee: {
						id: "employee-1",
						organizationId: "org-1",
						role: "admin",
						teamId: null,
					},
					hasOrganizationAccess: true,
				},
			],
		];

		const principal = await getPrincipalContext();

		expect(principal?.orgMembership).toBeNull();
		expect(principal?.employee).toBeNull();
		expect(principal?.permissions.orgWide).toBeNull();
		expect(principal?.customRoles).toEqual([]);
	});
});

describe("getSettingsAccessInputForUser", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.selectResults = [];
	});

	it("queries the employee without an active filter so inactivity remains explicit", async () => {
		const source = readFileSync(
			fileURLToPath(new URL("./auth-helpers.ts", import.meta.url)),
			"utf8",
		);
		const body = source.slice(
			source.indexOf("export async function getSettingsAccessInputForUser"),
			source.indexOf("export async function getSettingsAccessTierForUser"),
		);

		// Selected, not filtered: a due departure counts as inactive, and an
		// inactive profile must never fall back to member-only access.
		expect(body).toContain("isActive: employeeHasOrganizationAccess()");
		expect(body).not.toContain("eq(employee.isActive, true)");
	});

	it.each(["owner", "admin"])(
		"preserves approved %s bootstrap access when no employee exists",
		async (role) => {
			mockState.selectResults = [[{ role }], []];

			await expect(
				getSettingsAccessInputForUser("user-1", "org-1"),
			).resolves.toEqual({
				activeOrganizationId: "org-1",
				membershipRole: role,
				employeeRole: null,
			});
		},
	);

	it.each(["pending", "rejected"])(
		"does not expose org-admin access for %s membership",
		async () => {
			mockState.selectResults = [[], [{ role: "admin", isActive: true }]];

			await expect(
				getSettingsAccessInputForUser("user-1", "org-1"),
			).resolves.toEqual({
				activeOrganizationId: "org-1",
				membershipRole: null,
				employeeRole: null,
			});
		},
	);

	it("suppresses membership and employee roles for an explicitly inactive employee", async () => {
		mockState.selectResults = [
			[{ role: "owner" }],
			[{ role: "admin", isActive: false }],
		];

		await expect(
			getSettingsAccessInputForUser("user-1", "org-1"),
		).resolves.toEqual({
			activeOrganizationId: "org-1",
			membershipRole: null,
			employeeRole: null,
		});
	});

	it("preserves approved membership and active manager access", async () => {
		mockState.selectResults = [
			[{ role: "member" }],
			[{ role: "manager", isActive: true }],
		];

		await expect(
			getSettingsAccessInputForUser("user-1", "org-1"),
		).resolves.toEqual({
			activeOrganizationId: "org-1",
			membershipRole: "member",
			employeeRole: "manager",
		});
	});
});

describe("isOrgAdminCasl explicit organization suspension", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockState.selectResults = [];
	});

	it.each([
		["scheduled export", null],
		["payroll export", "org-other"],
		["audit export", null],
	] as const)(
		"denies an inactive approved admin for the %s caller when the active organization is %s",
		async (_caller, activeOrganizationId) => {
			mockState.getSession.mockResolvedValue({
				user: { id: "user-1", role: "user" },
				session: { activeOrganizationId },
			});
			mockState.selectResults = [[{ role: "admin" }], [{ isActive: false }]];

			await expect(isOrgAdminCasl("org-1")).resolves.toBe(false);
		},
	);

	it.each([
		["an active employee", [{ isActive: true }]],
		["a bootstrap admin without an employee", []],
	] as const)(
		"allows approved admin access with %s",
		async (_case, employeeRows) => {
			mockState.getSession.mockResolvedValue({
				user: { id: "user-1", role: "user" },
				session: { activeOrganizationId: "org-other" },
			});
			mockState.selectResults = [[{ role: "member,admin" }], [...employeeRows]];

			await expect(isOrgAdminCasl("org-1")).resolves.toBe(true);
		},
	);
});
