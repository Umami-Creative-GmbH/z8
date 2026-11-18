/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { WorkerQueueStats } from "./actions";
import { buildReliabilityData } from "./reliability";
import { WorkerQueueRead } from "./worker-queue-read";

const mock = vi.hoisted(() => {
	const session: { data: unknown; isPending: boolean; isRefetching?: boolean; error?: unknown } = {
		data: null,
		isPending: false,
	};
	return { session, stats: vi.fn() };
});
vi.mock("@/lib/auth-client", () => ({ useSession: () => mock.session }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./actions", () => ({ getWorkerQueueStats: mock.stats }));
vi.mock("./reliability-charts", () => ({ WorkerReliabilityCharts: () => null }));

const stats: WorkerQueueStats = {
	isConnected: false,
	isPaused: null,
	counts: { waiting: 0, active: 0, failed: 0, completed: 0, delayed: 0 },
	repeatableJobs: [],
	scheduledJobs: [],
	availableJobNames: [],
	recentExecutions: [],
	jobMetrics: [],
	reliability: buildReliabilityData({
		now: new Date("2026-11-16T12:00:00Z"),
		windowDays: 30,
		executions: [],
		repeatableJobs: [],
	}),
	fetchedAt: "2026-11-16T12:00:00Z",
};
const admin = (id = "admin") => ({
	user: { id, role: "admin", banned: false },
	session: { id: "session", activeOrganizationId: "org" },
});
function mount(
	initialResult: { success: true; data: WorkerQueueStats } | { success: false; error: string },
) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<WorkerQueueRead
			initialResult={initialResult}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
		{
			wrapper: ({ children }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		},
	);
}
beforeEach(() => {
	mock.session = { data: admin(), isPending: false };
	mock.stats.mockReset();
});

it("retires records during an actual retained-session refetch", () => {
	const { rerender } = mount({ success: true, data: stats });
	expect(screen.getByText("Disconnected")).toBeTruthy();
	mock.session = { data: admin(), isPending: false, isRefetching: true };
	rerender(
		<WorkerQueueRead
			initialResult={{ success: true, data: stats }}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
	);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(screen.getByText("Loading…")).toBeTruthy();
});

it("recovers the initial failure, then retains the successful read after a refresh rejection", async () => {
	mock.stats
		.mockResolvedValueOnce({ success: true, data: stats })
		.mockRejectedValueOnce(new Error("offline"));
	mount({ success: false, error: "unavailable" });
	expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Worker Queue");
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
	await screen.findByRole("alert");
	expect(screen.getByText("Disconnected")).toBeTruthy();
	expect(screen.queryByText("Running")).toBeNull();
	expect(mock.stats).toHaveBeenCalledTimes(2);
});

it("never admits org roles or shows initial actor data to a changed or pending-retained session", () => {
	const { rerender } = mount({ success: true, data: stats });
	expect(screen.getByText("Disconnected")).toBeTruthy();
	mock.session = {
		data: { ...admin(), user: { id: "member", role: "member", banned: false } },
		isPending: false,
	};
	rerender(
		<WorkerQueueRead
			initialResult={{ success: true, data: stats }}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
	);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(screen.getByText("Platform administrator access required")).toBeTruthy();
	mock.session = { data: admin("other"), isPending: false };
	rerender(
		<WorkerQueueRead
			initialResult={{ success: true, data: stats }}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
	);
	expect(screen.queryByText("Disconnected")).toBeNull();
	mock.session = { data: admin(), isPending: true };
	rerender(
		<WorkerQueueRead
			initialResult={{ success: true, data: stats }}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
	);
	expect(screen.queryByText("Disconnected")).toBeNull();
});

it("ignores an old actor's completed read after switching away", async () => {
	let resolve!: (value: unknown) => void;
	mock.stats.mockImplementationOnce(
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	const { rerender } = mount({ success: false, error: "unavailable" });
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	mock.session = { data: admin("other"), isPending: false };
	rerender(
		<WorkerQueueRead
			initialResult={{ success: false, error: "unavailable" }}
			initialContextKey="admin:session:org"
			locale="en"
		/>,
	);
	await act(async () => resolve({ success: true, data: stats }));
	expect(screen.queryByText("Disconnected")).toBeNull();
	await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
});
