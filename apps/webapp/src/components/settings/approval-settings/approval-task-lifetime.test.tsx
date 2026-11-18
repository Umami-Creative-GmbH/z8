/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApprovalTaskScope } from "./approval-task-scope";
import { ApprovalTriageSettingsForm } from "./triage-settings-form";

const boundary = vi.hoisted(() => ({
	actor: "actor-a",
	org: "org-a",
	sessionId: "login-a",
	employee: "employee-a",
	role: "admin" as "admin" | "employee",
	pending: false,
	displayPending: false,
	save: vi.fn(),
	refresh: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => ({
		isPending: boundary.pending,
		data: {
			user: { id: boundary.actor },
			session: { id: boundary.sessionId, activeOrganizationId: boundary.org },
		},
	}),
}));
vi.mock("@/components/providers/organization-context-provider", () => ({
	useOrganization: () => ({
		userId: boundary.actor,
		activeOrganizationId: boundary.org,
		employeeId: boundary.employee,
		role: boundary.role,
		isLoading: boundary.displayPending,
	}),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ refresh: boundary.refresh }) }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("sonner", () => ({ toast: { success: boundary.success, error: boundary.error } }));
vi.mock("@/app/[locale]/(app)/settings/approval-policies/triage-actions", () => ({
	saveApprovalTriageSettingsAction: boundary.save,
}));

let client: QueryClient;
function tree({
	arrival = "triage",
	hidden = false,
	readId = "read-a",
	key = "same",
	admittedLogin = "login-a",
} = {}) {
	return (
		<QueryClientProvider client={client}>
			<Activity mode={hidden ? "hidden" : "visible"}>
				<ApprovalTaskScope
					key={key}
					admission={{
						userId: "actor-a",
						sessionId: admittedLogin,
						organizationId: "org-a",
						employeeId: "employee-a",
						employeeRole: "admin",
					}}
					arrival={arrival}
					readId={readId}
				>
					<ApprovalTriageSettingsForm
						policy={{ staleAfterHours: 72, smallCorrectionMinutes: 15 }}
					/>
				</ApprovalTaskScope>
			</Activity>
		</QueryClientProvider>
	);
}
beforeEach(() => {
	boundary.actor = "actor-a";
	boundary.org = "org-a";
	boundary.sessionId = "login-a";
	boundary.employee = "employee-a";
	boundary.role = "admin";
	boundary.pending = false;
	boundary.displayPending = false;
	boundary.save.mockReset().mockResolvedValue({ success: true });
	boundary.success.mockClear();
	boundary.error.mockClear();
	client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
});
afterEach(() => {
	cleanup();
	client.clear();
});

it.each(["actor", "org", "pending", "tab", "activity"])(
	"retires queued DOM submission on a %s arrival",
	async (change) => {
		const view = render(tree());
		const form = screen.getByRole("button", { name: "Save triage settings" }).closest("form");
		if (!form) throw new Error("Expected the actual triage form");
		fireEvent.submit(form);
		if (change === "actor") boundary.actor = "actor-b";
		if (change === "org") boundary.org = "org-b";
		if (change === "pending") boundary.pending = true;
		view.rerender(
			tree({ arrival: change === "tab" ? "history" : "triage", hidden: change === "activity" }),
		);
		await act(async () => {});
		expect(boundary.save).not.toHaveBeenCalled();
	},
);

it.each(["actor", "org"])(
	"does not revive a retired %s A-B-A draft until a new server read arrives",
	async (change) => {
		const view = render(tree());
		boundary[change] = `${change}-b`;
		view.rerender(tree());
		boundary[change] = `${change}-a`;
		view.rerender(tree());
		expect(screen.queryByRole("button", { name: "Save triage settings" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(boundary.refresh).toHaveBeenCalled();
		view.rerender(tree({ readId: "fresh-read" }));
		expect(await screen.findByRole("button", { name: "Save triage settings" })).toBeTruthy();
	},
);

it("withdraws the old editor and draft when a replacement login settles in the same organization", () => {
	const view = render(tree());
	fireEvent.change(screen.getByLabelText("Stale after (hours)"), { target: { value: "48" } });
	boundary.sessionId = "login-b";
	boundary.pending = true;
	view.rerender(tree());
	expect(screen.queryByRole("button", { name: "Save triage settings" })).toBeNull();

	boundary.pending = false;
	view.rerender(tree());
	expect(screen.queryByLabelText("Stale after (hours)")).toBeNull();
	expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
	expect(boundary.save).not.toHaveBeenCalled();

	view.rerender(tree({ key: "replacement", readId: "fresh-login", admittedLogin: "login-b" }));
	expect(screen.getByLabelText("Stale after (hours)")).toHaveProperty("value", "72");
});

it("keeps the old approval editor retired through a provider remount and a pending display read", () => {
	const view = render(tree());
	boundary.org = "org-b";
	boundary.displayPending = true;
	view.rerender(tree({ key: "provider-b" }));
	expect(screen.queryByRole("button", { name: "Save triage settings" })).toBeNull();

	boundary.org = "org-a";
	boundary.displayPending = false;
	view.rerender(tree({ key: "provider-a" }));
	expect(screen.queryByRole("button", { name: "Save triage settings" })).toBeNull();
	expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("withdraws the editor when the display scope reports a new employee role in the same login", () => {
	const view = render(tree());
	boundary.role = "employee";
	view.rerender(tree());
	expect(screen.queryByRole("button", { name: "Save triage settings" })).toBeNull();
	expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("keeps an unsettled command reserved through remount and suppresses retired feedback", async () => {
	let finish!: (value: { success: true }) => void;
	boundary.save.mockImplementation(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const view = render(tree());
	fireEvent.change(screen.getByLabelText("Stale after (hours)"), { target: { value: "24" } });
	fireEvent.click(screen.getByRole("button", { name: "Save triage settings" }));
	await waitFor(() => expect(boundary.save).toHaveBeenCalledTimes(1));
	view.rerender(tree({ key: "remounted", readId: "read-b" }));
	fireEvent.click(screen.getByRole("button", { name: "Save triage settings" }));
	await act(async () => {});
	expect(boundary.save).toHaveBeenCalledTimes(1);
	await act(async () => finish({ success: true }));
	expect(boundary.success).not.toHaveBeenCalled();
	boundary.save.mockResolvedValue({ success: true });
	fireEvent.click(screen.getByRole("button", { name: "Save triage settings" }));
	await waitFor(() => expect(boundary.save).toHaveBeenCalledTimes(2));
});

it("retains a draft through pending session identity and an ordinary fresh server arrival", async () => {
	const view = render(tree());
	fireEvent.change(screen.getByLabelText("Stale after (hours)"), { target: { value: "48" } });
	boundary.pending = true;
	view.rerender(tree());
	boundary.pending = false;
	view.rerender(tree({ readId: "ordinary-refresh" }));
	expect((screen.getByLabelText("Stale after (hours)") as HTMLInputElement).value).toBe("48");
});
