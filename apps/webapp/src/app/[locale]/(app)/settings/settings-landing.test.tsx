/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getResolvedSettingsVisibility } from "@/components/settings/settings-config";
import type { SettingsAccessTier } from "@/lib/settings-access";
import { SettingsLanding } from "./settings-landing";

const mocks = vi.hoisted(() => ({
	session: {
		data: {
			user: { id: "actor-a" },
			session: { id: "login-a", activeOrganizationId: "org-a" },
		},
		isPending: false,
	},
	scope: {
		userId: "actor-a",
		activeOrganizationId: "org-a",
		employeeId: "employee-a" as string | null,
		role: "admin" as "admin" | "employee" | null,
		isLoading: false,
		refetch: vi.fn(async () => {}),
		error: null as string | null,
	},
	settings: { organizationId: "org-a", isHydrated: true, projectsEnabled: true },
	refresh: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/lib/auth-client", () => ({ useSession: () => mocks.session }));
vi.mock("@/hooks/use-organization", () => ({ useOrganization: () => mocks.scope }));
vi.mock("@/stores/organization-settings-store", () => ({
	useOrganizationSettings: () => mocks.settings,
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: mocks.refresh }),
	Link: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
		<a href={`/de${href}`} {...props}>
			{children}
		</a>
	),
}));

function landing(
	readId = "read-a",
	sessionId = "login-a",
	accessTier: SettingsAccessTier = "orgAdmin",
) {
	return (
		<SettingsLanding
			readId={readId}
			userId="actor-a"
			sessionId={sessionId}
			organizationId="org-a"
			employeeId="employee-a"
			employeeRole={accessTier === "orgAdmin" ? "admin" : "employee"}
			accountName="Fixture account"
			organizationName="Fixture organization"
			{...getResolvedSettingsVisibility({
				accessTier,
				featureFlags: { projectsEnabled: true },
			})}
		/>
	);
}

function renderDirectory(content: ReactNode) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(content, {
		wrapper: ({ children }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
}

beforeEach(() => {
	mocks.session.isPending = false;
	mocks.session.data.user.id = "actor-a";
	mocks.session.data.session.id = "login-a";
	mocks.session.data.session.activeOrganizationId = "org-a";
	mocks.scope = {
		userId: "actor-a",
		activeOrganizationId: "org-a",
		employeeId: "employee-a",
		role: "admin",
		isLoading: false,
		refetch: vi.fn(async () => {}),
		error: null,
	};
	mocks.settings = { organizationId: "org-a", isHydrated: true, projectsEnabled: true };
	mocks.refresh.mockClear();
});

describe("Settings landing public directory", () => {
	it("keeps feature-disabled destinations unavailable without inventing an enable action", () => {
		mocks.settings.projectsEnabled = false;
		renderDirectory(landing());
		expect(screen.getByText("Projects", { selector: "span" })).toBeTruthy();
		expect(screen.queryByRole("link", { name: /^Projects/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /enable/i })).toBeNull();
	});

	it("does not revive an old directory when Activity returns in another organization", () => {
		const view = renderDirectory(<Activity mode="visible">{landing()}</Activity>);
		view.rerender(<Activity mode="hidden">{landing()}</Activity>);
		mocks.session.data.session.activeOrganizationId = "org-b";
		mocks.scope.activeOrganizationId = "org-b";
		mocks.settings.organizationId = "org-b";
		view.rerender(<Activity mode="visible">{landing()}</Activity>);
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
	});

	it("leads with account and organization context and opens existing localized destinations", async () => {
		renderDirectory(landing());
		expect(screen.getByText("Fixture account")).toBeTruthy();
		expect(screen.getByText("Fixture organization")).toBeTruthy();
		const user = userEvent.setup();
		const search = screen.getByRole("searchbox", { name: "Search settings" });
		await user.type(search, "profile");
		expect(screen.getByRole("link", { name: /Profile/ }).getAttribute("href")).toBe(
			"/de/settings/profile",
		);
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		await user.clear(search);
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
	});

	it("distinguishes no eligible settings from a search with no matches", async () => {
		renderDirectory(
			<SettingsLanding
				readId="empty"
				userId="actor-a"
				sessionId="login-a"
				organizationId="org-a"
				employeeId="employee-a"
				employeeRole="admin"
				accountName="Fixture account"
				organizationName="Fixture organization"
				visibleSettings={[]}
				visibleGroups={[]}
			/>,
		);
		expect(screen.getByRole("status").textContent).toContain("No settings are available");
		expect(screen.queryByRole("searchbox")).toBeNull();
	});

	it("hides retained destinations while the session is pending", () => {
		const view = renderDirectory(landing());
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		mocks.session.isPending = true;
		view.rerender(landing());
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
	});

	it.each(["session", "display"])(
		"retains the local search when the same-scope %s read settles",
		async (read) => {
			const view = renderDirectory(landing());
			await userEvent
				.setup()
				.type(screen.getByRole("searchbox", { name: "Search settings" }), "profile");
			mocks.session.isPending = read === "session";
			mocks.scope.isLoading = read === "display";
			view.rerender(landing());
			expect(screen.queryByRole("searchbox", { name: "Search settings" })).toBeNull();
			mocks.session.isPending = false;
			mocks.scope.isLoading = false;
			view.rerender(landing());
			expect(
				(screen.getByRole("searchbox", { name: "Search settings" }) as HTMLInputElement).value,
			).toBe("profile");
			expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		},
	);

	it("never reopens an admin directory when a replacement session resolves as a member", () => {
		const view = renderDirectory(landing());
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		mocks.session.data.session.id = "login-b";
		mocks.session.isPending = true;
		view.rerender(landing());
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();

		mocks.session.isPending = false;
		view.rerender(landing());
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		mocks.scope.role = "employee";
		view.rerender(landing());
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

		view.rerender(landing("member-read", "login-b", "member"));
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
		expect(screen.getByRole("link", { name: /Profile/ })).toBeTruthy();
	});

	it("does not reopen either retired server read when the original session returns", () => {
		const view = renderDirectory(landing());
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		mocks.session.data.session.id = "login-b";
		view.rerender(landing());
		expect(screen.queryAllByRole("link")).toHaveLength(0);
		view.rerender(landing("another-admin-read"));
		expect(screen.queryAllByRole("link")).toHaveLength(0);

		mocks.session.data.session.id = "login-a";
		view.rerender(landing());
		expect(screen.queryAllByRole("link")).toHaveLength(0);
		view.rerender(landing("another-admin-read"));
		expect(screen.queryAllByRole("link")).toHaveLength(0);
		view.rerender(landing("fresh-admin-read"));
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
	});

	it("preserves access decided by membership for an owner without an employee record", () => {
		const owner = landing("owner-read").props;
		mocks.scope.employeeId = null;
		mocks.scope.role = null;
		renderDirectory(<SettingsLanding {...owner} employeeId={null} employeeRole={null} />);
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
	});

	it("does not retire an owner directory before the organization settings store hydrates", () => {
		mocks.scope.employeeId = null;
		mocks.scope.role = null;
		mocks.settings = { organizationId: null, isHydrated: false, projectsEnabled: false };
		const owner = () => (
			<SettingsLanding {...landing("owner-read").props} employeeId={null} employeeRole={null} />
		);
		const view = renderDirectory(owner());
		expect(screen.getByRole("status", { name: "Loading settings" })).toBeTruthy();

		mocks.settings = { organizationId: "org-a", isHydrated: true, projectsEnabled: true };
		view.rerender(owner());
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
	});

	it.each(["settled", "pending"])(
		"keeps a directory withdrawn across organization remounts when the destination display is %s",
		(display) => {
			const oldAdminDirectory = landing("retired-admin-read");
			const organizationView = (organizationId: string, content = oldAdminDirectory) => (
				<section key={organizationId}>{content}</section>
			);
			const view = renderDirectory(organizationView("org-a"));
			expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();

			mocks.session.data.session.activeOrganizationId = "org-b";
			mocks.scope.isLoading = display === "pending";
			if (!mocks.scope.isLoading) {
				mocks.scope.activeOrganizationId = "org-b";
				mocks.settings.organizationId = "org-b";
			}
			view.rerender(organizationView("org-b"));
			expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();

			mocks.session.data.session.activeOrganizationId = "org-a";
			mocks.scope.activeOrganizationId = "org-a";
			mocks.scope.isLoading = false;
			mocks.settings.organizationId = "org-a";
			view.rerender(organizationView("org-a"));
			expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
			expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

			mocks.scope.role = "employee";
			view.rerender(organizationView("org-a", landing("fresh-member-read", "login-a", "member")));
			expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
			expect(screen.getByRole("link", { name: /Profile/ })).toBeTruthy();
		},
	);

	it.each(["organization", "actor", "employee", "role", "store", "error"])(
		"retires an old directory after %s changes, including return to A",
		async (change) => {
			const view = renderDirectory(landing());
			if (change === "organization") mocks.session.data.session.activeOrganizationId = "org-b";
			if (change === "actor") mocks.session.data.user.id = "actor-b";
			if (change === "employee") mocks.scope.employeeId = "employee-b";
			if (change === "role") mocks.scope.role = "employee";
			if (change === "store") mocks.settings.organizationId = "org-b";
			if (change === "error") mocks.scope.error = "Read failed";
			view.rerender(landing());
			expect(screen.queryAllByRole("link")).toHaveLength(0);
			mocks.session.data.session.activeOrganizationId = "org-a";
			mocks.session.data.user.id = "actor-a";
			mocks.scope.employeeId = "employee-a";
			mocks.scope.role = "admin";
			mocks.settings.organizationId = "org-a";
			mocks.scope.error = null;
			view.rerender(landing());
			expect(screen.queryAllByRole("link")).toHaveLength(0);
			await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
			expect(mocks.refresh).toHaveBeenCalledOnce();
			view.rerender(landing("new-server-read"));
			expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		},
	);
});
