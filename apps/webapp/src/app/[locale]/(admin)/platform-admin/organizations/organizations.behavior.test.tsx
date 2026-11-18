/* @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
	list: vi.fn(),
	suspend: vi.fn(),
	remove: vi.fn(),
	unsuspend: vi.fn(),
	push: vi.fn(),
	session: {
		data: {
			user: { id: "global-admin", role: "admin", banned: false },
			session: { id: "session-a", activeOrganizationId: "home" },
		},
		isPending: false,
	},
}));
vi.mock("./actions", () => ({
	listOrganizationsAction: transport.list,
	suspendOrganizationAction: transport.suspend,
	deleteOrganizationAction: transport.remove,
	unsuspendOrganizationAction: transport.unsuspend,
}));
vi.mock("@/lib/auth-client", () => ({ useSession: () => transport.session }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_: string, fallback: string, params?: Record<string, unknown>) =>
			fallback.replace(/\{(\w+)\}/g, (match, key) => String(params?.[key] ?? match)),
	}),
}));
vi.mock("@/navigation", () => ({
	Link: ({ href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
		<a href={href} {...props} />
	),
	useRouter: () => ({ push: transport.push }),
}));
vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import OrganizationsPage from "./page";

const organization = {
	id: "owned-target",
	name: "Synthetic Target",
	slug: "synthetic-target",
	logo: null,
	createdAt: new Date("2026-01-01T00:00:00Z"),
	employeeCount: 2,
	memberCount: 3,
	isSuspended: false,
	suspendedReason: null,
	deletedAt: null,
};
const result = (records = [organization], total = records.length) => ({
	success: true,
	data: { data: records, total, page: 1, pageSize: 20, totalPages: Math.ceil(total / 20) },
});
const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
function setup(cacheTime = 0) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: cacheTime, staleTime: cacheTime } },
	});
	const view = (mode: "visible" | "hidden" = "visible") => (
		<QueryClientProvider client={client}>
			<Activity mode={mode}>
				<OrganizationsPage />
			</Activity>
		</QueryClientProvider>
	);
	const rendered = render(view());
	return { client, ...rendered, view };
}
beforeEach(() => {
	vi.clearAllMocks();
	window.history.replaceState(null, "", "/platform-admin/organizations");
	transport.session.data.user.id = "global-admin";
	transport.session.data.user.role = "admin";
	transport.session.data.user.banned = false;
	transport.session.data.session.id = "session-a";
	transport.session.isPending = false;
	transport.list.mockResolvedValue(result());
	transport.suspend.mockResolvedValue({ success: false, error: "Refused" });
	transport.remove.mockResolvedValue({ success: false, error: "Refused" });
});
afterEach(cleanup);
describe("global organization workflow", () => {
	it("forwards search and status and preserves organization-filtered user navigation", async () => {
		window.history.replaceState(
			null,
			"",
			"/platform-admin/organizations?search=synthetic&status=suspended",
		);
		setup();
		const link = await screen.findByRole("link", { name: organization.name });
		expect(link.getAttribute("href")).toBe("/platform-admin/users?organizationId=owned-target");
		expect(transport.list).toHaveBeenCalledWith(
			{ search: "synthetic", status: "suspended" },
			1,
			20,
			"session-a",
		);
	});
	it("shows an unavailable first read separately from empty and recovers", async () => {
		transport.list.mockResolvedValueOnce({ success: false, error: "First read failed" });
		setup();
		await screen.findByText("First read failed");
		expect(screen.queryByText("No organizations found")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByRole("link", { name: organization.name });
	});
	it("retains usable rows on a failed same-scope read and retries locally", async () => {
		const { client } = setup();
		await screen.findByRole("link", { name: organization.name });
		transport.list.mockResolvedValueOnce({ success: false, error: "Read unavailable" });
		await act(() => client.invalidateQueries({ queryKey: ["admin-organizations"] }));
		await screen.findByText("Read unavailable");
		expect(screen.getByRole("link", { name: organization.name })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.queryByText("Read unavailable")).toBeNull());
	});
	it("requires a fresh list for a replacement session and ignores a late list from the old session", async () => {
		const oldList = deferred<ReturnType<typeof result>>();
		const newOrganization = { ...organization, id: "current-target", name: "Current organization" };
		transport.list
			.mockReturnValueOnce(oldList.promise)
			.mockResolvedValueOnce(result([newOrganization]));
		const { rerender, view } = setup();
		await waitFor(() => expect(transport.list).toHaveBeenCalledTimes(1));
		transport.session.data.session.id = "session-b";
		rerender(view());
		await waitFor(() => expect(transport.list).toHaveBeenCalledTimes(2));
		await screen.findByRole("link", { name: newOrganization.name });
		await act(async () => oldList.resolve(result()));
		expect(screen.queryByRole("link", { name: organization.name })).toBeNull();
		expect(screen.getByRole("link", { name: newOrganization.name })).toBeTruthy();
	});
	it("discards a queued exact-name deletion when the same operator replaces their session", async () => {
		const { rerender, view } = setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
		fireEvent.change(
			screen.getByRole("textbox", { name: `Type "${organization.name}" to confirm` }),
			{
				target: { value: organization.name },
			},
		);
		fireEvent.click(screen.getByRole("button", { name: "Delete Organization", exact: true }));
		expect(transport.remove).not.toHaveBeenCalled();
		transport.list.mockResolvedValueOnce(result([]));
		transport.session.data.session.id = "session-b";
		rerender(view());
		await act(async () => {});
		expect(transport.remove).not.toHaveBeenCalled();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(screen.queryByRole("link", { name: organization.name })).toBeNull();
	});
	it("withdraws old rows and confirmation after an access refusal but retries a fresh list", async () => {
		const { client } = setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
		transport.list.mockResolvedValueOnce({
			success: false,
			code: "AuthorizationError",
			error: "Platform admin access required",
		});
		await act(() => client.invalidateQueries({ queryKey: ["admin-organizations"] }));
		await screen.findByText("Unable to load organizations");
		expect(screen.queryByRole("link", { name: organization.name })).toBeNull();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		transport.list.mockResolvedValueOnce({ success: false, error: "Retry network failure" });
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByText("Retry network failure");
		expect(screen.queryByRole("link", { name: organization.name })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByRole("link", { name: organization.name });
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});
	it("withdraws cached sibling filters and cancels a sibling read started before the refusal", async () => {
		const sibling = { ...organization, id: "sibling", name: "Cached sibling" };
		const held = deferred<ReturnType<typeof result>>();
		const { client, rerender, view } = setup(60_000);
		const showFilter = (search: string) => {
			window.history.replaceState(null, "", `/platform-admin/organizations?search=${search}`);
			rerender(view());
		};
		await screen.findByRole("link", { name: organization.name });
		transport.list.mockResolvedValueOnce(result([sibling]));
		showFilter("sibling");
		await screen.findByRole("link", { name: sibling.name });
		const siblingQuery = client
			.getQueryCache()
			.findAll({ queryKey: ["admin-organizations"], type: "active" })[0];
		showFilter("");
		await screen.findByRole("link", { name: organization.name });
		transport.list.mockReturnValueOnce(held.promise);
		const olderRefresh = client.refetchQueries({ queryKey: siblingQuery.queryKey, exact: true });
		await waitFor(() => expect(transport.list).toHaveBeenCalledTimes(3));
		transport.list.mockResolvedValueOnce({
			success: false,
			code: "AuthorizationError",
			error: "Platform admin access required",
		});
		await act(() => client.refetchQueries({ queryKey: ["admin-organizations"], type: "active" }));
		await screen.findByText("Platform admin access required");
		showFilter("sibling");
		await act(async () => held.resolve(result([sibling])));
		await olderRefresh;
		expect(screen.queryByRole("link", { name: sibling.name })).toBeNull();
		expect(screen.queryByRole("button", { name: "Delete organization" })).toBeNull();
		expect(transport.list).toHaveBeenCalledTimes(4);
		client.clear();
	});
	it("keeps the named suspension draft after refusal and focuses invalid input", async () => {
		setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Suspend organization" }));
		fireEvent.click(screen.getByRole("button", { name: "Suspend Organization", exact: true }));
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reason" })),
		);
		expect(transport.suspend).not.toHaveBeenCalled();
		fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
			target: { value: "Synthetic safety check" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Suspend Organization", exact: true }));
		await screen.findByText("Refused");
		expect((screen.getByRole("textbox", { name: "Reason" }) as HTMLTextAreaElement).value).toBe(
			"Synthetic safety check",
		);
		expect(screen.getByRole("alertdialog").textContent).toContain(organization.name);
	});
	it("requires the exact name and preserves deletion mode/notification choices on rejection", async () => {
		setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
		const confirmation = screen.getByRole("textbox", {
			name: `Type "${organization.name}" to confirm`,
		});
		fireEvent.change(confirmation, { target: { value: organization.name.toLowerCase() } });
		fireEvent.click(screen.getByRole("button", { name: "Delete Organization", exact: true }));
		await screen.findByText("Enter the exact organization name");
		expect(document.activeElement).toBe(confirmation);
		expect(transport.remove).not.toHaveBeenCalled();
		fireEvent.change(confirmation, { target: { value: organization.name } });
		fireEvent.click(
			screen.getByRole("checkbox", { name: "Delete immediately (skip 5-day grace period)" }),
		);
		fireEvent.click(
			screen.getByRole("checkbox", { name: "Skip deletion notification to org members" }),
		);
		fireEvent.click(screen.getByRole("button", { name: "Delete Organization", exact: true }));
		await screen.findByText("Refused");
		expect(transport.remove).toHaveBeenCalledWith("owned-target", true, true, "session-a");
		expect((confirmation as HTMLInputElement).value).toBe(organization.name);
	});
	it("keeps one transport reservation across Activity and blocks dismissal and overlapping commands", async () => {
		const held = deferred<{ success: boolean; error: string }>();
		transport.suspend.mockReturnValue(held.promise);
		const { rerender, view } = setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Suspend organization" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
			target: { value: "Held synthetic request" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Suspend Organization", exact: true }));
		await waitFor(() => expect(transport.suspend).toHaveBeenCalledTimes(1));
		expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
			true,
		);
		fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
		expect(screen.getByRole("alertdialog")).toBeTruthy();
		rerender(view("hidden"));
		rerender(view());
		expect(
			(screen.getByRole("button", { name: "Processing…" }) as HTMLButtonElement).disabled,
		).toBe(true);
		await act(async () => held.resolve({ success: false, error: "Stale refusal" }));
		expect(screen.queryByText("Stale refusal")).toBeNull();
		expect(transport.suspend).toHaveBeenCalledTimes(1);
	});
	it("never sends a command while the actor session is pending or tenant-only", async () => {
		transport.session.data.user.role = "user";
		setup();
		await screen.findByText("An active platform administrator session is required.");
		expect(screen.queryByRole("link", { name: organization.name })).toBeNull();
		expect(transport.list).not.toHaveBeenCalled();
		expect(transport.suspend).not.toHaveBeenCalled();
	});
	it("retires queued validation on actor A to B to A before dispatch", async () => {
		const { rerender, view } = setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Suspend organization" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
			target: { value: "Queued reason" },
		});
		fireEvent.submit(screen.getByRole("textbox", { name: "Reason" }).closest("form")!);
		transport.session.data.user.id = "other-global-admin";
		rerender(view());
		transport.session.data.user.id = "global-admin";
		rerender(view());
		await act(async () => {});
		expect(transport.suspend).not.toHaveBeenCalled();
	});
	it("retires queued validation across Activity without dispatching old work", async () => {
		const { rerender, view } = setup();
		await screen.findByRole("link", { name: organization.name });
		fireEvent.click(screen.getByRole("button", { name: "Suspend organization" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
			target: { value: "Queued reason" },
		});
		fireEvent.submit(screen.getByRole("textbox", { name: "Reason" }).closest("form")!);
		rerender(view("hidden"));
		rerender(view());
		await act(async () => {});
		expect(transport.suspend).not.toHaveBeenCalled();
	});
});
