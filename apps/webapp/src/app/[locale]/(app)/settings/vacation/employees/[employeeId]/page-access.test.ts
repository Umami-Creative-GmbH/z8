import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	requireUser: vi.fn(),
	getCurrentSettingsAccess: vi.fn(),
	holdsSevereDisabilityPermission: vi.fn(),
	redirectWithLocale: vi.fn((path: string) => {
		throw new Error(`REDIRECT:${path}`);
	}),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/auth-helpers", () => ({
	requireUser: mocks.requireUser,
	getCurrentSettingsAccess: mocks.getCurrentSettingsAccess,
}));
vi.mock("@/lib/absences/severe-disability/access", () => ({
	holdsSevereDisabilityPermission: mocks.holdsSevereDisabilityPermission,
}));
vi.mock("@/lib/navigation/locale-redirect", () => ({
	redirectWithLocale: mocks.redirectWithLocale,
}));

const { resolveEmployeeVacationPageView } = await import("./page-access");

function caller(settingsAccess: string | null, organizationId = "org-1") {
	return {
		userId: "user-1",
		organizationId,
		employee: null,
		membershipRole: "member",
		settingsAccess,
	};
}

describe("resolveEmployeeVacationPageView (#2138)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({ session: { activeOrganizationId: "org-1" } });
		mocks.holdsSevereDisabilityPermission.mockResolvedValue(false);
	});

	it("opens the whole allowance editor to an org admin", async () => {
		mocks.getCurrentSettingsAccess.mockResolvedValue(caller("orgAdmin"));
		await expect(resolveEmployeeVacationPageView()).resolves.toEqual({
			view: "allowance",
			organizationId: "org-1",
		});
	});

	it("opens only the severe disability card to a non-admin holder of the permission", async () => {
		mocks.getCurrentSettingsAccess.mockResolvedValue(caller("scopedManager"));
		mocks.holdsSevereDisabilityPermission.mockResolvedValue(true);

		await expect(resolveEmployeeVacationPageView()).resolves.toEqual({
			view: "severeDisabilityOnly",
			organizationId: "org-1",
		});
		expect(mocks.holdsSevereDisabilityPermission).toHaveBeenCalledWith(expect.anything(), {
			organizationId: "org-1",
			userId: "user-1",
		});
	});

	it("redirects a manager or member without the permission", async () => {
		for (const access of ["scopedManager", "member"]) {
			mocks.getCurrentSettingsAccess.mockResolvedValue(caller(access));
			await expect(resolveEmployeeVacationPageView(), access).rejects.toThrow("REDIRECT:/settings");
		}
	});

	it("redirects without settings access or outside the session's organization", async () => {
		mocks.holdsSevereDisabilityPermission.mockResolvedValue(true);
		mocks.getCurrentSettingsAccess.mockResolvedValue(null);
		await expect(resolveEmployeeVacationPageView()).rejects.toThrow("REDIRECT:/settings");
		mocks.getCurrentSettingsAccess.mockResolvedValue(caller("orgAdmin", "org-2"));
		await expect(resolveEmployeeVacationPageView()).rejects.toThrow("REDIRECT:/settings");
	});
});
