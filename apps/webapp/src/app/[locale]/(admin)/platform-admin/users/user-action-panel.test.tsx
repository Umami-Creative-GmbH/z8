/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformUser, UserSession } from "@/lib/effect/services/platform-admin.service";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (key: string, fallback?: string, params?: Record<string, string | number>) =>
			Object.entries(params ?? {}).reduce(
				(text, [name, value]) => text.replace(`{${name}}`, String(value)),
				fallback ?? key,
			),
	}),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./actions", () => ({
	banUserAction: vi.fn(),
	unbanUserAction: vi.fn(),
	listUserSessionsAction: vi.fn(),
	revokeSessionAction: vi.fn(),
	revokeAllUserSessionsAction: vi.fn(),
}));

import { toast } from "sonner";
import {
	banUserAction,
	listUserSessionsAction,
	revokeAllUserSessionsAction,
	revokeSessionAction,
	unbanUserAction,
} from "./actions";
import { AccountActionPanel } from "./user-action-panel";

const account: PlatformUser = {
	id: "account-a",
	email: "account-a@example.test",
	emailVerified: true,
	role: "user",
	banned: false,
	banReason: null,
	banExpires: null,
	createdAt: new Date("2026-01-01T00:00:00Z"),
	organizations: [],
};
const other: PlatformUser = { ...account, id: "account-b", email: "account-b@example.test" };
const session: UserSession = {
	id: "session-a",
	ipAddress: "127.0.0.1",
	userAgent: "Synthetic browser A",
	createdAt: new Date("2026-01-01T00:00:00Z"),
	expiresAt: new Date("2027-01-01T00:00:00Z"),
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function mount(mode: "ban" | "sessions" | "unban" = "ban") {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const close = vi.fn();
	const refuse = vi.fn();
	const tree = (user = account, visible = true, key = "first") => (
		<QueryClientProvider client={client}>
			<Activity mode={visible ? "visible" : "hidden"}>
				<AccountActionPanel
					key={key}
					user={user}
					actor="actor"
					mode={mode}
					onClose={close}
					onAccessRefused={refuse}
				/>
			</Activity>
		</QueryClientProvider>
	);
	const view = render(tree());
	return { ...view, close, tree };
}
beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(listUserSessionsAction).mockResolvedValue({ success: true, data: [session] });
	vi.mocked(banUserAction).mockResolvedValue({ success: true, data: undefined });
	vi.mocked(unbanUserAction).mockResolvedValue({ success: true, data: undefined });
	vi.mocked(revokeSessionAction).mockResolvedValue({ success: true, data: undefined });
	vi.mocked(revokeAllUserSessionsAction).mockResolvedValue({ success: true, data: 1 });
});
afterEach(cleanup);

describe("named platform account action panel", () => {
	it("validates required reason and focuses it without a command", async () => {
		mount();
		fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
		await screen.findByText("Enter a reason for this ban.");
		expect(document.activeElement).toBe(screen.getByLabelText(/Reason/));
		expect(banUserAction).not.toHaveBeenCalled();
	});
	it("submits the named account with exact reason/expiry, retains both on refusal and can retry", async () => {
		vi.mocked(banUserAction).mockResolvedValueOnce({ success: false, error: "Not allowed" });
		const view = mount();
		fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Evidence retained" } });
		fireEvent.change(screen.getByLabelText(/Expiry/), { target: { value: "2027-01-02T13:45" } });
		fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
		await screen.findByText("Not allowed");
		expect(banUserAction).toHaveBeenCalledWith(
			"account-a",
			"Evidence retained",
			"2027-01-02T13:45",
		);
		expect((screen.getByLabelText(/Reason/) as HTMLTextAreaElement).value).toBe(
			"Evidence retained",
		);
		expect((screen.getByLabelText(/Expiry/) as HTMLInputElement).value).toBe("2027-01-02T13:45");
		fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
		await waitFor(() => expect(view.close).toHaveBeenCalledOnce());
	});
	it("uses null for a permanent ban", async () => {
		mount();
		fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Permanent evidence" } });
		fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
		await waitFor(() =>
			expect(banUserAction).toHaveBeenCalledWith("account-a", "Permanent evidence", null),
		);
	});
	it("holds reservation and dismissal through settlement, including duplicate DOM submit", async () => {
		const held = deferred<Awaited<ReturnType<typeof banUserAction>>>();
		vi.mocked(banUserAction).mockReturnValueOnce(held.promise);
		const view = mount();
		fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Held command" } });
		const form = screen.getByLabelText(/Reason/).closest("form");
		if (!form) throw Error("Missing form");
		fireEvent.submit(form);
		fireEvent.submit(form);
		await waitFor(() => expect(banUserAction).toHaveBeenCalledOnce());
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(view.close).not.toHaveBeenCalled();
		await act(async () => held.resolve({ success: true, data: undefined }));
		await waitFor(() => expect(view.close).toHaveBeenCalledOnce());
	});
	it("retires queued validation before an A to B to A selection", async () => {
		const view = mount();
		fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Retired reason" } });
		fireEvent.submit(screen.getByLabelText(/Reason/).closest("form") as HTMLFormElement);
		view.rerender(view.tree(other, true, "second"));
		view.rerender(view.tree(account, true, "third"));
		await act(async () => {});
		expect(banUserAction).not.toHaveBeenCalled();
		expect((screen.getByLabelText(/Reason/) as HTMLTextAreaElement).value).toBe("");
	});
	it.each(["Activity", "unmount"])(
		"keeps a sent command reserved across %s and ignores retired feedback",
		async (retirement) => {
			const held = deferred<Awaited<ReturnType<typeof banUserAction>>>();
			vi.mocked(banUserAction).mockReturnValueOnce(held.promise);
			const view = mount();
			fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Sent command" } });
			fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
			await waitFor(() => expect(banUserAction).toHaveBeenCalledOnce());
			if (retirement === "Activity") {
				view.rerender(view.tree(account, false));
				view.rerender(view.tree());
			} else {
				view.unmount();
				mount();
			}
			expect((screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled).toBe(
				true,
			);
			await act(async () => held.resolve({ success: true, data: undefined }));
			expect(toast.success).not.toHaveBeenCalled();
			expect(view.close).not.toHaveBeenCalled();
			await waitFor(() =>
				expect(
					(screen.getByRole("button", { name: "Ban User" }) as HTMLButtonElement).disabled,
				).toBe(false),
			);
		},
	);
	it("recovers a rejected transport without erasing the draft", async () => {
		vi.mocked(banUserAction).mockRejectedValueOnce(Error("Transport offline"));
		mount();
		fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Keep evidence" } });
		fireEvent.click(screen.getByRole("button", { name: "Ban User" }));
		await screen.findByText(/request could not be confirmed/);
		expect((screen.getByLabelText(/Reason/) as HTMLTextAreaElement).value).toBe("Keep evidence");
	});
	it("keeps failed session reads distinct from empty and recovers locally", async () => {
		vi.mocked(listUserSessionsAction).mockResolvedValueOnce({ success: false, error: "Refused" });
		mount("sessions");
		await screen.findByRole("alert");
		expect(screen.queryByText("No active sessions")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByText("Synthetic browser A");
		expect(screen.queryByText("dummy-not-displayed")).toBeNull();
	});
	it("ignores an old selected account read after A to B to A", async () => {
		const held = deferred<Awaited<ReturnType<typeof listUserSessionsAction>>>();
		vi.mocked(listUserSessionsAction).mockReturnValueOnce(held.promise);
		const view = mount("sessions");
		view.rerender(view.tree(other, true, "second"));
		view.rerender(view.tree(account, true, "third"));
		await screen.findByText("Synthetic browser A");
		await act(async () =>
			held.resolve({ success: true, data: [{ ...session, userAgent: "Old retired evidence" }] }),
		);
		expect(screen.queryByText("Old retired evidence")).toBeNull();
	});
	it.each(["single", "all"])(
		"revokes %s sessions and reads the canonical result again",
		async (kind) => {
			mount("sessions");
			await screen.findByText("Synthetic browser A");
			vi.mocked(listUserSessionsAction).mockResolvedValueOnce({ success: true, data: [] });
			fireEvent.click(
				screen.getByRole("button", {
					name: kind === "single" ? "Revoke session 1" : "Revoke All Sessions",
				}),
			);
			await screen.findByText("No active sessions");
			if (kind === "single") expect(revokeSessionAction).toHaveBeenCalledWith("session-a");
			else expect(revokeAllUserSessionsAction).toHaveBeenCalledWith("account-a");
		},
	);
	it("keeps unban separate from inspecting sessions", async () => {
		const view = mount("unban");
		fireEvent.click(screen.getByRole("button", { name: "Unban User" }));
		await waitFor(() => expect(view.close).toHaveBeenCalledOnce());
		expect(unbanUserAction).toHaveBeenCalledWith("account-a");
		expect(revokeAllUserSessionsAction).not.toHaveBeenCalled();
		expect(listUserSessionsAction).not.toHaveBeenCalled();
	});
});
