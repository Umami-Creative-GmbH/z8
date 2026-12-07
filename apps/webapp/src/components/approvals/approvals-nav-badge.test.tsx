/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/query/keys";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, _fallback: string, params?: Record<string, unknown>) =>
			`${String(params?.count)} pending approvals`,
	}),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

import { ApprovalsNavBadge } from "./approvals-nav-badge";

const fetchMock = vi.fn();

function mount() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return {
		client,
		...render(
			<QueryClientProvider client={client}>
				<ApprovalsNavBadge />
			</QueryClientProvider>,
		),
	};
}

describe("approvals navigation badge", () => {
	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("adds up the pending approvals of every type, with a spoken label", async () => {
		fetchMock.mockResolvedValue(Response.json({ absence_entry: 2, time_entry: 3 }));
		mount();
		expect(await screen.findByText("5")).toBeTruthy();
		expect(screen.getByText("5 pending approvals").className).toContain("sr-only");
		expect(fetchMock).toHaveBeenCalledWith("/api/approvals/inbox/counts");
	});

	it("caps a large count", async () => {
		fetchMock.mockResolvedValue(Response.json({ absence_entry: 1234 }));
		mount();
		expect(await screen.findByText("99+")).toBeTruthy();
	});

	it("disappears once the last approval is decided", async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ absence_entry: 1 }));
		const { client, container } = mount();
		await screen.findByText("1");
		fetchMock.mockResolvedValueOnce(Response.json({ absence_entry: 0 }));
		await act(() => client.invalidateQueries({ queryKey: queryKeys.approvals.all }));
		await waitFor(() => expect(container.textContent).toBe(""));
	});

	it.each([
		["nothing is pending", () => Response.json({ absence_entry: 0, time_entry: 0 })],
		["the count is refused", () => Response.json({ error: "Forbidden" }, { status: 403 })],
	])("shows nothing when %s", async (_case, response) => {
		fetchMock.mockResolvedValue(response());
		const { client, container } = mount();
		await waitFor(() =>
			expect(client.getQueryState(queryKeys.approvals.inboxCounts())?.status).not.toBe("pending"),
		);
		expect(container.textContent).toBe("");
	});
});
