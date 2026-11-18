/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getResolvedSettingsVisibility } from "@/components/settings/settings-config";
import { SettingsLanding } from "./settings-landing";

const mocks = vi.hoisted(() => ({
	session: {
		data: { user: { id: "actor-a" }, session: { activeOrganizationId: "org-a" } },
		isPending: false,
	},
	scope: {
		userId: "actor-a",
		activeOrganizationId: "org-a",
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

function landing(readId = "read-a") {
	return (
		<SettingsLanding
			readId={readId}
			userId="actor-a"
			organizationId="org-a"
			accountName="Fixture account"
			organizationName="Fixture organization"
			{...getResolvedSettingsVisibility({
				accessTier: "orgAdmin",
				featureFlags: { projectsEnabled: true },
			})}
		/>
	);
}

beforeEach(() => {
	mocks.session.isPending = false;
	mocks.session.data.user.id = "actor-a";
	mocks.session.data.session.activeOrganizationId = "org-a";
	mocks.scope = {
		userId: "actor-a",
		activeOrganizationId: "org-a",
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
		render(landing());
		expect(screen.getByText("Projects", { selector: "span" })).toBeTruthy();
		expect(screen.queryByRole("link", { name: /^Projects/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /enable/i })).toBeNull();
	});

	it("does not revive an old directory when Activity returns in another organization", () => {
		const view = render(<Activity mode="visible">{landing()}</Activity>);
		view.rerender(<Activity mode="hidden">{landing()}</Activity>);
		mocks.session.data.session.activeOrganizationId = "org-b";
		mocks.scope.activeOrganizationId = "org-b";
		mocks.settings.organizationId = "org-b";
		view.rerender(<Activity mode="visible">{landing()}</Activity>);
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
	});

	it("leads with account and organization context and opens existing localized destinations", async () => {
		render(landing());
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
		render(
			<SettingsLanding
				readId="empty"
				userId="actor-a"
				organizationId="org-a"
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
		const view = render(landing());
		expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		mocks.session.isPending = true;
		view.rerender(landing());
		expect(screen.queryByRole("link")).toBeNull();
		expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
	});

	it("retains the local search when a same-scope pending session settles", async () => {
		const view = render(landing());
		await userEvent
			.setup()
			.type(screen.getByRole("searchbox", { name: "Search settings" }), "profile");
		mocks.session.isPending = true;
		view.rerender(landing());
		mocks.session.isPending = false;
		view.rerender(landing());
		expect(
			(screen.getByRole("searchbox", { name: "Search settings" }) as HTMLInputElement).value,
		).toBe("profile");
		expect(screen.queryByRole("link", { name: /Employees/ })).toBeNull();
	});

	it.each(["organization", "actor", "store", "error"])(
		"retires an old directory after %s changes, including return to A",
		async (change) => {
			const view = render(landing());
			if (change === "organization") mocks.session.data.session.activeOrganizationId = "org-b";
			if (change === "actor") mocks.session.data.user.id = "actor-b";
			if (change === "store") mocks.settings.organizationId = "org-b";
			if (change === "error") mocks.scope.error = "Read failed";
			view.rerender(landing());
			expect(screen.queryByRole("link")).toBeNull();
			mocks.session.data.session.activeOrganizationId = "org-a";
			mocks.session.data.user.id = "actor-a";
			mocks.settings.organizationId = "org-a";
			mocks.scope.error = null;
			view.rerender(landing());
			expect(screen.queryByRole("link")).toBeNull();
			await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
			expect(mocks.refresh).toHaveBeenCalledOnce();
			view.rerender(landing("new-server-read"));
			expect(screen.getByRole("link", { name: /Employees/ })).toBeTruthy();
		},
	);
});
