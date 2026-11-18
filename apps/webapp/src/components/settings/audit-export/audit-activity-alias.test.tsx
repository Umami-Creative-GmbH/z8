import { beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ guard: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/auth-helpers", () => ({ requireOrgAdminSettingsAccess: boundary.guard }));
vi.mock("@/lib/navigation/locale-redirect", () => ({ redirectWithLocale: boundary.redirect }));

import { AuditActivityAlias } from "./audit-activity-alias";

beforeEach(() => vi.clearAllMocks());
it("retains filter arrivals while attaching only activity after the original admin guard", async () => {
	await AuditActivityAlias({
		searchParams: Promise.resolve({
			tab: "keys",
			search: "changed",
			startDate: "2026-10-25",
			entityType: "employee",
		}),
	});
	expect(boundary.guard).toHaveBeenCalledOnce();
	expect(boundary.redirect).toHaveBeenCalledWith(
		"/settings/audit-export?tab=activity&search=changed&startDate=2026-10-25&entityType=employee",
	);
});
it("preserves a refused guard's redirect without reaching the audit destination", async () => {
	boundary.guard.mockRejectedValueOnce(new Error("localized settings refusal"));
	await expect(AuditActivityAlias({})).rejects.toThrow("localized settings refusal");
	expect(boundary.redirect).not.toHaveBeenCalled();
});
