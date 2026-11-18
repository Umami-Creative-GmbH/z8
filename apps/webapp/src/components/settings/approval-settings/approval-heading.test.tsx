/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import AliasPage from "@/app/[locale]/(app)/settings/approval-escalation/page";
import { SiteHeader } from "@/components/site-header";
import { ApprovalPoliciesLoading } from "./approval-settings-loading";

vi.mock("@/lib/auth-helpers", () => ({ getAbility: vi.fn(), getAuthContext: vi.fn() }));
vi.mock("@/lib/navigation/locale-redirect", () => ({ redirectWithLocale: vi.fn() }));

let pathname = "/";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string) => fallback,
	}),
}));

vi.mock("@/navigation", () => ({
	usePathname: () => pathname,
}));

vi.mock("@/components/providers/user-preferences-provider", () => ({
	useTimeFormat: () => "24h",
	useUserTimezone: () => "Europe/Berlin",
}));

vi.mock("@/components/header-refresh-button", () => ({
	HeaderRefreshButton: ({ children }: { children?: ReactNode }) => (
		<button type="button">{children ?? "Refresh data"}</button>
	),
}));

vi.mock("@/components/header-timezone-control", () => ({
	HeaderTimezoneControl: ({ trigger }: { trigger?: ReactElement }) =>
		trigger ?? <button type="button">Timezone</button>,
}));

vi.mock("@/components/notifications", () => ({
	NotificationBell: () => <button type="button">Notifications</button>,
}));

vi.mock("@/components/theme-toggle", () => ({
	ThemeToggle: ({ trigger }: { trigger?: ReactElement }) =>
		trigger ?? <button type="button">Toggle theme</button>,
}));

vi.mock("@/components/time-tracking/time-clock-popover", () => ({
	TimeClockPopover: () => <button type="button">Clock In</button>,
}));

vi.mock("@/components/ui/sidebar", () => ({
	SidebarTrigger: () => <button type="button">Toggle sidebar</button>,
}));

vi.mock("@/components/dashboard/dashboard-header-customize", () => ({
	DashboardHeaderCustomize: ({ trigger }: { trigger?: ReactElement }) =>
		trigger ?? <button type="button">Customize dashboard</button>,
}));

it("provides one approval settings heading while checking admission", () => {
	pathname = "/en/settings/approval-policies";
	render(
		<>
			<SiteHeader />
			<ApprovalPoliciesLoading />
		</>,
	);
	expect(screen.getAllByRole("heading", { level: 1 }).map((n) => n.textContent)).toEqual([
		"Approval Policies",
	]);
});
it("provides one heading in the actual redirect alias's admission fallback", () => {
	pathname = "/de/settings/approval-escalation";
	const page = render(
		<>
			<SiteHeader />
			{AliasPage().props.fallback}
		</>,
	);
	expect(page.getAllByRole("heading", { level: 1 }).map((n) => n.textContent)).toEqual([
		"Approval Policies",
	]);
	page.unmount();
});
it.each([
	"/en/settings/approval-policies/unconverted",
	"/de/settings/approval-escalation/unconverted",
])("retains the shell heading for %s", (path) => {
	pathname = path;
	const page = render(<SiteHeader />);
	expect(page.getAllByRole("heading", { level: 1 })).toHaveLength(1);
	page.unmount();
});
