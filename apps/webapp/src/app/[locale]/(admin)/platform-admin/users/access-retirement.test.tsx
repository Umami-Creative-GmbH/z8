/* @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
	list: vi.fn(),
	sessions: vi.fn(),
	ban: vi.fn(),
	unban: vi.fn(),
	revoke: vi.fn(),
	revokeAll: vi.fn(),
	loginId: "login-a",
	admissionPending: false,
}));
vi.mock("./actions", () => ({
	listUsersAction: transport.list,
	listUserSessionsAction: transport.sessions,
	banUserAction: transport.ban,
	unbanUserAction: transport.unban,
	revokeSessionAction: transport.revoke,
	revokeAllUserSessionsAction: transport.revokeAll,
}));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => ({
		data: {
			user: { id: "operator", role: "admin" },
			session: { id: transport.loginId, activeOrganizationId: "home" },
		},
		isPending: transport.admissionPending,
	}),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_: string, fallback: string, params?: Record<string, unknown>) =>
			fallback.replace(/\{(\w+)\}/g, (match, key) => String(params?.[key] ?? match)),
	}),
}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(window.location.search),
}));

import UsersPage from "./page";

const account = {
	id: "usr_abcdef1234567890",
	email: "fixture-account@example.test",
	emailVerified: true,
	role: "user",
	banned: false,
	banReason: null,
	banExpires: null,
	createdAt: new Date("2026-01-01T00:00:00Z"),
	organizations: [],
};
const device = "Synthetic session device";
const refusal = {
	success: false,
	code: "AuthorizationError",
	error: "Platform administrator access is required.",
};
const outage = { success: false, code: "DatabaseError", error: "Read unavailable" };
function result(records = [account]) {
	return {
		success: true,
		data: { data: records, total: records.length, page: 1, pageSize: 20, totalPages: 1 },
	};
}

function setup() {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
	const view = (mode: "visible" | "hidden" = "visible") => (
		<QueryClientProvider client={client}>
			<Activity mode={mode}>
				<UsersPage />
			</Activity>
		</QueryClientProvider>
	);
	return { client, view, ...render(view()) };
}

async function openSessionPanel() {
	const button = await screen.findByRole("button", {
		name: `Inspect sessions for ${account.email}`,
	});
	await act(async () => fireEvent.click(button));
}

beforeEach(() => {
	window.history.replaceState(null, "", "/platform-admin/users");
	vi.resetAllMocks();
	transport.loginId = "login-a";
	transport.admissionPending = false;
	transport.list.mockResolvedValue(result());
	transport.sessions.mockResolvedValue({
		success: true,
		data: [
			{
				id: "synthetic-row",
				ipAddress: null,
				userAgent: device,
				createdAt: new Date("2026-01-01T00:00:00Z"),
				expiresAt: new Date("2027-01-01T00:00:00Z"),
			},
		],
	});
});
afterEach(cleanup);

describe("platform account authorization refusal", () => {
	it("retires rows and the session panel after a definitive refusal, then requires a fresh read", async () => {
		const { client } = setup();
		await openSessionPanel();
		await screen.findByText(device);

		transport.list.mockResolvedValueOnce(outage);
		await act(() => client.invalidateQueries({ queryKey: ["admin-users"] }));
		expect(await screen.findByText(/Previously loaded accounts are shown/)).toBeTruthy();
		expect(screen.getByText(device)).toBeTruthy();

		transport.list.mockResolvedValueOnce(refusal);
		await act(() => client.invalidateQueries({ queryKey: ["admin-users"] }));
		await waitFor(() => expect(screen.queryByText(device)).toBeNull());
		expect(screen.queryByText(account.email)).toBeNull();
		expect(screen.queryByRole("heading", { name: "User Sessions" })).toBeNull();

		transport.list.mockResolvedValueOnce(outage);
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty("disabled", false),
		);
		expect(screen.queryByText(account.email)).toBeNull();

		transport.list.mockResolvedValueOnce(result());
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await screen.findByText(account.email);
		expect(screen.queryByText(device)).toBeNull();
	});

	it("retires cached account rows when the session evidence read refuses platform access", async () => {
		transport.sessions.mockResolvedValueOnce(refusal);
		setup();
		await openSessionPanel();
		await waitFor(() => expect(screen.queryByText(account.email)).toBeNull());
		expect(screen.queryByRole("heading", { name: "User Sessions" })).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(transport.revoke).not.toHaveBeenCalled();
	});

	it("withdraws session evidence when a session command refuses access", async () => {
		transport.revoke.mockResolvedValueOnce(refusal);
		setup();
		await openSessionPanel();
		await screen.findByText(device);

		fireEvent.click(screen.getByRole("button", { name: "Revoke session 1" }));
		await waitFor(() => expect(screen.queryByText(device)).toBeNull());
		expect(screen.queryByText(account.email)).toBeNull();
		expect(transport.revoke).toHaveBeenCalledExactlyOnceWith("synthetic-row");
		expect(transport.list).toHaveBeenCalledTimes(1);
	});

	it("honors a refused command after Activity reconnects under the same login", async () => {
		const held = Promise.withResolvers<typeof refusal>();
		transport.revoke.mockReturnValueOnce(held.promise);
		const { rerender, view } = setup();
		await openSessionPanel();
		await screen.findByText(device);
		fireEvent.click(screen.getByRole("button", { name: "Revoke session 1" }));
		await waitFor(() => expect(transport.revoke).toHaveBeenCalledTimes(1));

		rerender(view("hidden"));
		rerender(view("visible"));
		await screen.findByText(device);
		await act(async () => held.resolve(refusal));

		await waitFor(() => expect(screen.queryByText(device)).toBeNull());
		expect(screen.queryByText(account.email)).toBeNull();
		expect(transport.revoke).toHaveBeenCalledTimes(1);
	});

	it("remembers a command refusal while admission is pending and the panel is unmounted", async () => {
		const held = Promise.withResolvers<typeof refusal>();
		transport.revoke.mockReturnValueOnce(held.promise);
		const { rerender, view } = setup();
		await openSessionPanel();
		await screen.findByText(device);
		fireEvent.click(screen.getByRole("button", { name: "Revoke session 1" }));
		await waitFor(() => expect(transport.revoke).toHaveBeenCalledTimes(1));

		transport.admissionPending = true;
		rerender(view());
		expect(screen.queryByText(device)).toBeNull();
		await act(async () => held.resolve(refusal));

		transport.admissionPending = false;
		rerender(view());
		expect(screen.queryByText(account.email)).toBeNull();
		expect(screen.queryByRole("button", { name: /Inspect sessions/ })).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(transport.list).toHaveBeenCalledTimes(1);
	});

	it("does not apply a retired login's late refusal to the replacement login", async () => {
		const held = Promise.withResolvers<typeof refusal>();
		transport.revoke.mockReturnValueOnce(held.promise);
		const { client, rerender, view } = setup();
		await openSessionPanel();
		await screen.findByText(device);
		fireEvent.click(screen.getByRole("button", { name: "Revoke session 1" }));
		await waitFor(() => expect(transport.revoke).toHaveBeenCalledTimes(1));

		transport.loginId = "login-b";
		rerender(view());
		await screen.findByText(account.email);
		await act(async () => held.resolve(refusal));

		expect(client.getQueriesData({ queryKey: ["admin-users", "login-a"] })[0]?.[1]).toEqual(
			refusal,
		);
		expect(screen.getByText(account.email)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
		expect(transport.revoke).toHaveBeenCalledTimes(1);
	});

	it("withdraws sibling filters and cancels a held read for the refused login", async () => {
		const { client, rerender, view } = setup();
		await screen.findByText(account.email);
		const firstKey = client.getQueryCache().getAll()[0]?.queryKey;
		if (!firstKey) throw Error("Initial account query missing");

		window.history.replaceState(null, "", "/platform-admin/users?status=active");
		rerender(view());
		await screen.findByText(account.email);
		await waitFor(() => expect(transport.list).toHaveBeenCalledTimes(2));

		const held = Promise.withResolvers<ReturnType<typeof result>>();
		transport.list.mockReturnValueOnce(held.promise);
		let backgroundRead = Promise.resolve();
		await act(async () => {
			backgroundRead = client.refetchQueries({ queryKey: firstKey, exact: true });
		});
		await waitFor(() => expect(transport.list).toHaveBeenCalledTimes(3));
		transport.list.mockResolvedValueOnce(refusal);
		await act(() => client.invalidateQueries({ queryKey: ["admin-users"] }));
		await screen.findByText(/Platform administrator access is required/);

		await act(async () => {
			held.resolve(result());
			await backgroundRead;
		});
		expect(client.getQueryData(firstKey)).toEqual(refusal);
		window.history.replaceState(null, "", "/platform-admin/users");
		rerender(view());
		expect(screen.queryByText(account.email)).toBeNull();
		expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
		expect(transport.list).toHaveBeenCalledTimes(4);
	});
});
