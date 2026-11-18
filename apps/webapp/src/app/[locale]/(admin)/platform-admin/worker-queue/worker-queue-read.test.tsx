/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ServerActionResult } from "@/lib/effect/result";
import type { WorkerQueueSnapshot, WorkerQueueStats } from "./actions";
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
vi.mock("./actions", () => ({ getWorkerQueueSnapshot: mock.stats }));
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
const arrival = {
	success: true as const,
	data: { scope: { userId: "admin", sessionId: "session" }, stats },
};
const refusedArrival = {
	success: false as const,
	code: "AuthorizationError",
	error: "refused",
};
const currentReadKey = ["worker-queue-read", "admin", "session"];
const admin = (id = "admin", loginId = "session") => ({
	user: { id, role: "admin", banned: false },
	session: { id: loginId, activeOrganizationId: "org" },
});
function mount(
	initialResult: ServerActionResult<WorkerQueueSnapshot>,
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
	const view = render(<WorkerQueueRead initialResult={initialResult} locale="en" />, {
		wrapper: ({ children }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
	return { ...view, client };
}
beforeEach(() => {
	mock.session = { data: admin(), isPending: false };
	mock.stats.mockReset();
});

it("retires records during an actual retained-session refetch", () => {
	const { rerender } = mount(arrival);
	expect(screen.getByText("Disconnected")).toBeTruthy();
	mock.session = { data: admin(), isPending: false, isRefetching: true };
	rerender(<WorkerQueueRead initialResult={arrival} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(screen.getByText("Loading…")).toBeTruthy();
});

it("recovers the initial failure, then retains the successful read after a refresh rejection", async () => {
	mock.stats.mockResolvedValueOnce(arrival).mockRejectedValueOnce(new Error("offline"));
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
	const { rerender } = mount(arrival);
	expect(screen.getByText("Disconnected")).toBeTruthy();
	mock.session = {
		data: { ...admin(), user: { id: "member", role: "member", banned: false } },
		isPending: false,
	};
	rerender(<WorkerQueueRead initialResult={arrival} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(screen.getByText("Platform administrator access required")).toBeTruthy();
	mock.session = { data: admin("other"), isPending: false };
	rerender(<WorkerQueueRead initialResult={arrival} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	mock.session = { data: admin(), isPending: true };
	rerender(<WorkerQueueRead initialResult={arrival} locale="en" />);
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
		<WorkerQueueRead initialResult={{ success: false, error: "unavailable" }} locale="en" />,
	);
	await act(async () => resolve(arrival));
	expect(screen.queryByText("Disconnected")).toBeNull();
	await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
});

it("requires a fresh read for the same administrator's replacement login", async () => {
	mock.session = { data: admin("admin", "replacement"), isPending: false };
	const { client } = mount(arrival);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(client.getQueryData(["worker-queue-read", "admin", "replacement"])).toBeUndefined();

	const replacement = {
		...arrival,
		data: { ...arrival.data, scope: { userId: "admin", sessionId: "replacement" } },
	};
	mock.stats.mockResolvedValueOnce(arrival).mockResolvedValueOnce(replacement);
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("button", { name: "Retry" });
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(client.getQueryData(["worker-queue-read", "admin", "replacement"])).toBeUndefined();

	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	expect(mock.stats.mock.calls).toEqual([["replacement"], ["replacement"]]);
	expect(client.getQueryData(["worker-queue-read", "admin", "replacement"])).toMatchObject({
		result: replacement,
	});
});

it("withdraws stats after a definitive refusal until fresh admission succeeds", async () => {
	mock.stats
		.mockResolvedValueOnce(refusedArrival)
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce(arrival);
	mount(arrival);
	expect(screen.getByText("Disconnected")).toBeTruthy();

	fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
	await screen.findByRole("button", { name: "Retry" });
	expect(screen.queryByText("Disconnected")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("button", { name: "Retry" });
	expect(screen.queryByText("Disconnected")).toBeNull();

	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	expect(mock.stats).toHaveBeenCalledTimes(3);
});

it("retires a refused route snapshot through an outage until an authorized retry succeeds", async () => {
	const { rerender, client } = mount(arrival);
	expect(screen.getByText("Disconnected")).toBeTruthy();
	mock.stats.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(arrival);

	rerender(<WorkerQueueRead initialResult={refusedArrival} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	await waitFor(() => expect(client.getQueryState(currentReadKey)?.status).toBe("error"));
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: refusedArrival });
	expect(screen.queryByText("Showing the last successful read")).toBeNull();
	expect(screen.queryByText("Disconnected")).toBeNull();

	fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: arrival });
	expect(mock.stats).toHaveBeenCalledTimes(2);
});

it("does not reuse cached stats when the route first mounts with a refusal", () => {
	const client = new QueryClient();
	client.setQueryData(currentReadKey, { result: arrival, refusalId: null });
	mount(refusedArrival, client);

	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: refusedArrival });
	expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
	expect(mock.stats).not.toHaveBeenCalled();
});

it("accepts an authorized revalidation started after the route refusal", async () => {
	const { rerender } = mount(arrival);
	mock.stats.mockResolvedValueOnce(arrival);

	rerender(<WorkerQueueRead initialResult={refusedArrival} locale="en" />);

	await screen.findByText("Disconnected");
	expect(mock.stats).toHaveBeenCalledTimes(1);
});

it("does not adopt an outstanding pre-refusal refresh when it settles later", async () => {
	let resolveOldRead!: (result: typeof arrival) => void;
	mock.stats.mockImplementationOnce(
		() =>
			new Promise<typeof arrival>((resolve) => {
				resolveOldRead = resolve;
			}),
	);
	mock.stats.mockRejectedValueOnce(new Error("offline"));
	const { rerender, client } = mount(arrival);
	fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
	expect(mock.stats).toHaveBeenCalledTimes(1);

	rerender(<WorkerQueueRead initialResult={refusedArrival} locale="en" />);
	await act(async () => resolveOldRead(arrival));
	await waitFor(() => expect(client.getQueryState(currentReadKey)?.status).toBe("error"));
	expect(mock.stats).toHaveBeenCalledTimes(2);
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: refusedArrival });
	expect(screen.queryByText("Disconnected")).toBeNull();
});

it("retains a route refusal observed while hidden through later transient failures", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const view = (
		mode: "visible" | "hidden",
		initialResult: ServerActionResult<WorkerQueueSnapshot>,
	) => (
		<Activity mode={mode}>
			<WorkerQueueRead initialResult={initialResult} locale="en" />
		</Activity>
	);
	const { rerender } = render(view("visible", arrival), {
		wrapper: ({ children }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
	expect(screen.getByText("Disconnected")).toBeTruthy();

	await act(async () => rerender(view("hidden", refusedArrival)));
	const outage = { success: false as const, error: "temporarily unavailable" };
	await act(async () => rerender(view("hidden", outage)));
	mock.stats.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(arrival);
	rerender(view("visible", outage));

	expect(screen.queryByText("Disconnected")).toBeNull();
	await waitFor(() => expect(client.getQueryState(currentReadKey)?.status).toBe("error"));
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: refusedArrival });
	expect(screen.queryByText("Showing the last successful read")).toBeNull();
	expect(screen.queryByText("Disconnected")).toBeNull();

	fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	expect(mock.stats).toHaveBeenCalledTimes(2);
});

it("retains a route refusal that arrives during a pending session read", async () => {
	const { rerender, client } = mount(arrival);
	mock.session = { data: admin(), isPending: true };
	rerender(<WorkerQueueRead initialResult={refusedArrival} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	const outage = { success: false as const, error: "temporarily unavailable" };
	rerender(<WorkerQueueRead initialResult={outage} locale="en" />);

	mock.session = { data: admin(), isPending: false };
	rerender(<WorkerQueueRead initialResult={outage} locale="en" />);
	expect(screen.queryByText("Disconnected")).toBeNull();
	expect(client.getQueryData(currentReadKey)).toMatchObject({ result: refusedArrival });
	mock.stats.mockResolvedValueOnce(arrival);
	fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
	await screen.findByText("Disconnected");
	expect(mock.stats).toHaveBeenCalledTimes(1);

	mock.session = { data: admin(), isPending: true };
	rerender(<WorkerQueueRead initialResult={outage} locale="en" />);
	mock.session = { data: admin(), isPending: false };
	rerender(<WorkerQueueRead initialResult={outage} locale="en" />);
	expect(screen.getByText("Disconnected")).toBeTruthy();
	expect(mock.stats).toHaveBeenCalledTimes(1);
});
