/* @vitest-environment jsdom */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnCalendarConnectionsData } from "@/app/[locale]/(app)/settings/calendar-connections/actions";
import { CalendarConnectionsPanel } from "./calendar-connections-panel";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), fetch: vi.fn() }));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params: Record<string, string> = {}) =>
			fallback.replace(/\{(\w+)\}/g, (_match, name: string) => params[name] ?? ""),
	}),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en", timezone: "UTC", timeFormat: "24h" }),
}));

const google = {
	id: "connection-1",
	account: "ada@example.com",
	pushEnabled: true,
	lastSyncAt: null,
	needsAttention: false,
};
const feed = { id: "feed-1", includePending: false, lastUsedAt: null };

function data(overrides: Partial<OwnCalendarConnectionsData> = {}): OwnCalendarConnectionsData {
	return {
		providers: [
			{ provider: "google", available: true, connection: null },
			{ provider: "microsoft365", available: true, connection: null },
		],
		personalFeed: { enabled: true, feed: null },
		teamFeeds: { enabled: true, feeds: [], teamsWithoutFeed: [] },
		...overrides,
	};
}

const answer = (status: number, body: unknown) =>
	mocks.fetch.mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe("CalendarConnectionsPanel", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubGlobal("fetch", mocks.fetch);
	});

	it("offers only the providers that are available", () => {
		render(
			<CalendarConnectionsPanel
				data={data({
					providers: [
						{ provider: "google", available: true, connection: null },
						{ provider: "microsoft365", available: false, connection: null },
					],
				})}
				result={null}
			/>,
		);

		expect(screen.getByRole("link", { name: "Connect Google Calendar" }).getAttribute("href")).toBe(
			"/api/calendar/oauth/google",
		);
		expect(screen.queryByText("Microsoft 365")).toBeNull();
	});

	it("keeps a connected provider that was turned off, only to disconnect it", () => {
		render(
			<CalendarConnectionsPanel
				data={data({ providers: [{ provider: "google", available: false, connection: google }] })}
				result={null}
			/>,
		);

		expect(screen.getByText(/has turned Google Calendar off/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Disconnect Google Calendar" })).toBeTruthy();
		expect(screen.queryByRole("link")).toBeNull();
	});

	it("asks before disconnecting and then reloads the page's data", async () => {
		const user = userEvent.setup();
		answer(200, { success: true });
		render(
			<CalendarConnectionsPanel
				data={data({ providers: [{ provider: "google", available: true, connection: google }] })}
				result={null}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Disconnect Google Calendar" }));
		expect(mocks.fetch).not.toHaveBeenCalled();
		const dialog = await screen.findByRole("alertdialog");
		await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));

		await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
		expect(mocks.fetch).toHaveBeenCalledWith(
			"/api/calendar/connections/connection-1",
			expect.objectContaining({ method: "DELETE" }),
		);
	});

	it("sets the switch back when the change is not saved", async () => {
		const user = userEvent.setup();
		answer(500, { error: "Failed" });
		render(
			<CalendarConnectionsPanel
				data={data({ providers: [{ provider: "google", available: true, connection: google }] })}
				result={null}
			/>,
		);

		const push = screen.getByRole("switch", { name: "Add my absences to this calendar" });
		await user.click(push);

		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The change could not be saved."));
		expect(push.getAttribute("aria-checked")).toBe("true");
	});

	it("shows a new feed's address until the employee is done with it", async () => {
		const user = userEvent.setup();
		answer(200, { id: "feed-1", url: "https://app.test/api/calendar/ics/secret" });
		const { rerender } = render(<CalendarConnectionsPanel data={data()} result={null} />);

		await user.click(screen.getByRole("button", { name: "Create feed" }));
		await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
		rerender(
			<CalendarConnectionsPanel
				data={data({ personalFeed: { enabled: true, feed } })}
				result={null}
			/>,
		);

		expect(screen.getByLabelText<HTMLInputElement>("Feed address").value).toBe(
			"https://app.test/api/calendar/ics/secret",
		);
		await user.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.queryByLabelText("Feed address")).toBeNull();
	});

	it("creates a feed for the chosen team", async () => {
		const user = userEvent.setup();
		answer(200, { id: "feed-2", url: "https://app.test/api/calendar/ics/team" });
		render(
			<CalendarConnectionsPanel
				data={data({
					teamFeeds: {
						enabled: true,
						feeds: [],
						teamsWithoutFeed: [{ id: "team-1", name: "Warehouse" }],
					},
				})}
				result={null}
			/>,
		);

		const create = screen.getByRole("button", { name: "Create team feed" });
		expect(create).toHaveProperty("disabled", true);
		await user.click(screen.getByRole("combobox", { name: "Team" }));
		await user.click(await screen.findByRole("option", { name: "Warehouse" }));
		await user.click(create);

		await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
		expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
			feedType: "team",
			teamId: "team-1",
			includePending: false,
		});
	});

	it("shows no feeds to someone without teams when personal feeds are off", () => {
		render(
			<CalendarConnectionsPanel
				data={data({ personalFeed: { enabled: false, feed: null } })}
				result={null}
			/>,
		);

		expect(screen.queryByText("Personal calendar feed")).toBeNull();
		expect(screen.queryByText("Team feeds")).toBeNull();
	});

	it("lets a feed that was turned off only be deleted", () => {
		render(
			<CalendarConnectionsPanel
				data={data({ personalFeed: { enabled: false, feed } })}
				result={null}
			/>,
		);

		expect(screen.getByRole("button", { name: "Delete feed: Your feed" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Renew address/ })).toBeNull();
	});

	it("says how the last attempt to connect ended", () => {
		const connected = data({
			providers: [{ provider: "google", available: true, connection: google }],
		});
		const { rerender } = render(
			<CalendarConnectionsPanel data={connected} result={{ connected: "google" }} />,
		);
		expect(screen.getByRole("status").textContent).toBe("Your calendar is connected.");

		// Disconnected again, while the address still says "connected".
		rerender(<CalendarConnectionsPanel data={data()} result={{ connected: "google" }} />);
		expect(screen.queryByText("Your calendar is connected.")).toBeNull();

		rerender(<CalendarConnectionsPanel data={data()} result={{ error: "cancelled" }} />);
		expect(screen.getByRole("alert").textContent).toContain("access was not allowed");
	});
});
