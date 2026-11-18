/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	pending: false,
	actor: "actor",
	org: "org",
	listeners: new Set<
		(value: {
			isPending: boolean;
			data: { user: { id: string }; session: { activeOrganizationId: string } };
		}) => void
	>(),
	refresh: vi.fn(),
	refetch: vi.fn(),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_: string, fallback: string) => fallback }),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/components/providers/organization-context-provider", () => ({
	useOrganization: () => ({
		userId: state.actor,
		activeOrganizationId: state.org,
		isLoading: false,
		error: null,
		refetch: state.refetch,
	}),
}));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => ({
		isPending: state.pending,
		data: { user: { id: state.actor }, session: { activeOrganizationId: state.org } },
	}),
	authClient: {
		$store: {
			atoms: {
				session: {
					subscribe: (fn: typeof state.listeners extends Set<infer T> ? T : never) => {
						state.listeners.add(fn);
						return () => state.listeners.delete(fn);
					},
				},
			},
		},
	},
}));

import { AuditWorkspace } from "./audit-workspace";

const tabs = [
	{
		value: "activity",
		label: "Activity",
		description: "Activity for this organization",
		panel: <p>Activity evidence</p>,
	},
	{ value: "packages", label: "Packages", description: "Packages", panel: <p>Package records</p> },
];
beforeEach(() => {
	state.pending = false;
	state.actor = "actor";
	state.org = "org";
	state.listeners.clear();
	vi.clearAllMocks();
	window.history.replaceState(null, "", "/en/settings/audit-export?tab=activity&search=kept");
});
function workspace(readId = "read") {
	return (
		<QueryClientProvider client={new QueryClient()}>
			<AuditWorkspace userId="actor" organizationId="org" readId={readId} tabs={tabs} />
		</QueryClientProvider>
	);
}
it("retires completed evidence through a pending retained session until a new authorized read arrives", () => {
	const view = render(workspace());
	expect(screen.getByRole("region", { name: "Audit settings workspace" })).toBeTruthy();
	state.pending = true;
	view.rerender(workspace());
	expect(screen.queryByRole("region", { name: "Audit settings workspace" })).toBeNull();
	state.pending = false;
	view.rerender(workspace());
	expect(screen.queryByRole("region", { name: "Audit settings workspace" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	expect(state.refresh).toHaveBeenCalledOnce();
	view.rerender(workspace("fresh"));
	expect(screen.getByRole("region", { name: "Audit settings workspace" })).toBeTruthy();
});
it("remembers a synchronous actor/org A–B–A interruption and retains arrival filters on tab navigation", () => {
	const view = render(workspace());
	fireEvent.click(screen.getByRole("button", { name: "Generate audit package" }));
	expect(window.location.search).toBe("?tab=packages&search=kept");
	act(() => {
		for (const fn of state.listeners)
			fn({
				isPending: false,
				data: { user: { id: "actor" }, session: { activeOrganizationId: "other" } },
			});
	});
	view.rerender(workspace());
	expect(screen.queryByRole("tab", { name: "Activity" })).toBeNull();
});
