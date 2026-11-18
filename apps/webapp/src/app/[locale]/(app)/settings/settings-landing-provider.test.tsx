/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { Activity, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import {
	OrganizationContextProvider,
	useOrganization,
} from "@/components/providers/organization-context-provider";
import { getResolvedSettingsVisibility } from "@/components/settings/settings-config";
import type { OrganizationDisplayContext } from "@/lib/auth/organization-display-context";
import { SettingsLanding } from "./settings-landing";

const fixture = vi.hoisted(() => ({
	session: {
		data: {
			user: { id: "actor-a" },
			session: { id: "login-a", activeOrganizationId: "org-a" },
		},
		isPending: false,
		isRefetching: false,
		error: null,
	},
	fetchContext: vi.fn(() => new Promise(() => {})),
}));

vi.mock("@/lib/auth-client", () => ({ useSession: () => fixture.session }));
vi.mock("@/lib/fetch", () => ({ ApiError: Error, fetchApi: fixture.fetchContext }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
	Link: ({ href, children }: { href: string; children: ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));

function organizationDisplay(
	role: "admin" | "employee",
	updatedAt: number,
): OrganizationDisplayContext {
	return {
		userId: "actor-a",
		organizationId: "org-a",
		employee: { employeeId: "employee-a", organizationId: "org-a", role },
		organizationSettings: {
			organizationId: "org-a",
			shiftsEnabled: false,
			projectsEnabled: false,
			surchargesEnabled: false,
			demoDataEnabled: false,
			worksCouncilEnabled: false,
			billableTimeEnabled: false,
			personnelFilesEnabled: false,
			equipmentEnabled: false,
			timezone: "UTC",
			deletedAt: null,
		},
		updatedAt,
	};
}

function DisplayStatus() {
	const { isLoading } = useOrganization();
	return <output aria-label="Organization display">{isLoading ? "Pending" : "Settled"}</output>;
}

it("keeps a retired directory hidden after an organization round trip under Activity", () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const timestamp = Date.now();
	const admin = organizationDisplay("admin", timestamp);
	const member = organizationDisplay("employee", timestamp + 1);
	const tree = (mode: "hidden" | "visible", bootstrap = admin, readId = "admin-read") => (
		<QueryClientProvider client={client}>
			<OrganizationContextProvider initialContext={bootstrap}>
				<DisplayStatus />
				<Activity mode={mode}>
					<SettingsLanding
						readId={readId}
						userId="actor-a"
						sessionId="login-a"
						organizationId="org-a"
						employeeId="employee-a"
						employeeRole={bootstrap.employee?.role ?? null}
						accountName="Fixture account"
						organizationName="Fixture organization"
						{...getResolvedSettingsVisibility({
							accessTier: bootstrap === admin ? "orgAdmin" : "member",
						})}
					/>
				</Activity>
			</OrganizationContextProvider>
		</QueryClientProvider>
	);
	const view = render(tree("visible"));
	expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
	view.rerender(tree("hidden"));

	fixture.session.data.session.activeOrganizationId = "org-b";
	view.rerender(tree("hidden"));
	expect(screen.getByLabelText("Organization display").textContent).toBe("Pending");
	expect(fixture.fetchContext).toHaveBeenCalledTimes(1);

	fixture.session.data.session.activeOrganizationId = "org-a";
	view.rerender(tree("visible"));
	expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
	expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

	view.rerender(tree("visible", member, "member-read"));
	expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
	expect(screen.getByRole("link", { name: /Profile/ })).toBeTruthy();
});
