/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OrganizationSwitcher } from "@/components/organization-switcher";
import {
	OrganizationContextProvider,
	useOrganization,
} from "@/components/providers/organization-context-provider";
import { getResolvedSettingsVisibility } from "@/components/settings/settings-config";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { UserOrganization } from "@/lib/auth-helpers";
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
vi.mock("@/lib/fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/fetch")>()),
	fetchApi: fixture.fetchContext,
}));
vi.mock("@/components/organization/create-organization-dialog", () => ({
	CreateOrganizationDialog: () => null,
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

afterEach(() => {
	fixture.session.data.session.activeOrganizationId = "org-a";
	fixture.fetchContext.mockClear();
	vi.unstubAllGlobals();
});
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

it.each(["available", "unavailable"])(
	"recovers from a failed organization switch when the current display is %s",
	async (display) => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const admin = organizationDisplay("admin", Date.now() - 1000);
		const currentOrganization: UserOrganization = {
			id: "org-a",
			name: "Alpha",
			slug: "alpha",
			logo: null,
			memberRole: "admin",
			hasEmployeeRecord: true,
			shiftsEnabled: false,
			projectsEnabled: false,
			surchargesEnabled: false,
			demoDataEnabled: false,
			worksCouncilEnabled: false,
			billableTimeEnabled: false,
			personnelFilesEnabled: false,
			equipmentEnabled: false,
		};
		const switchResponse = Promise.withResolvers<Response>();
		const switchRequest = vi.fn().mockReturnValueOnce(switchResponse.promise);
		vi.stubGlobal("fetch", switchRequest);
		vi.stubGlobal("matchMedia", () => ({
			matches: false,
			addEventListener() {},
			removeEventListener() {},
		}));
		if (display === "available") {
			fixture.fetchContext.mockResolvedValueOnce({
				user: { id: "actor-a" },
				session: { activeOrganizationId: "org-a" },
				employee: admin.employee,
				organizationSettings: admin.organizationSettings,
			});
		} else {
			fixture.fetchContext.mockRejectedValueOnce(new Error("Display unavailable"));
		}
		const user = userEvent.setup();
		render(
			<QueryClientProvider client={client}>
				<OrganizationContextProvider initialContext={admin}>
					<SidebarProvider>
						<OrganizationSwitcher
							currentOrganization={currentOrganization}
							organizations={[
								currentOrganization,
								{ ...currentOrganization, id: "org-b", name: "Beta", slug: "beta" },
							]}
						/>
					</SidebarProvider>
					<SettingsLanding
						readId="current-admin-read"
						userId="actor-a"
						sessionId="login-a"
						organizationId="org-a"
						employeeId="employee-a"
						employeeRole="admin"
						accountName="Fixture account"
						organizationName="Alpha"
						{...getResolvedSettingsVisibility({ accessTier: "orgAdmin" })}
					/>
				</OrganizationContextProvider>
			</QueryClientProvider>,
		);
		const switcher = screen.getByRole("button", { name: "Switch Organization: Alpha" });
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		await user.click(switcher);
		await user.click(await screen.findByRole("menuitem", { name: /Beta/ }));
		expect(switchRequest).toHaveBeenCalledWith("/api/organizations/switch", expect.anything());
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();

		await act(async () =>
			switchResponse.resolve(Response.json({ error: "Unavailable" }, { status: 503 })),
		);
		expect(fixture.fetchContext).toHaveBeenCalledWith("/api/auth/context", expect.anything());
		if (display === "available") {
			expect(await screen.findByRole("link", { name: /Employees/ })).toBeTruthy();
		} else {
			expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
			expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		}
		expect(switcher).toHaveProperty("disabled", false);
	},
);
