/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentExecution } from "./actions";

const { getWorkerQueueJobExecutionsMock } = vi.hoisted(() => ({
	getWorkerQueueJobExecutionsMock: vi.fn(),
}));

vi.mock("./actions", () => ({
	getWorkerQueueJobExecutions: getWorkerQueueJobExecutionsMock,
}));

import { RecentExecutions } from "./recent-executions";

const labels = {
	description: "Last 50 job executions tracked in the database.",
	filterLabel: "Filter by job",
	allJobs: "All jobs",
	loading: "Loading executions…",
	error: "Failed to load executions",
	retry: "Retry",
	retained: "Showing previous results",
	noExecutions: "No recent executions found",
	unknown: "Unknown",
	status: {
		completed: "Completed",
		failed: "Failed",
		running: "Running",
		pending: "Pending",
	},
	table: {
		jobName: "Job Name",
		status: "Status",
		startedAt: "Started At",
		duration: "Duration",
		error: "Error",
	},
};

const execution = (overrides: Partial<RecentExecution>): RecentExecution => ({
	id: "exec-1",
	jobName: "sync-users",
	status: "completed",
	startedAt: "2026-05-23T10:00:00.000Z",
	completedAt: "2026-05-23T10:00:01.000Z",
	durationMs: 1000,
	error: null,
	...overrides,
});

describe("RecentExecutions", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});
	it("ignores an older A response after selecting B and returning to A", async () => {
		let first!: (v: unknown) => void;
		let second!: (v: unknown) => void;
		getWorkerQueueJobExecutionsMock
			.mockImplementationOnce(
				() =>
					new Promise((done) => {
						first = done;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise((done) => {
						second = done;
					}),
			);
		render(
			<RecentExecutions
				initialExecutions={[execution({})]}
				availableJobNames={["send-digest"]}
				labels={labels}
				locale="en"
			/>,
		);
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "send-digest" } });
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "__all__" } });
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "send-digest" } });
		await act(async () => {
			second({ success: true, data: [execution({ jobName: "new-read" })] });
		});
		await screen.findByText("new-read");
		await act(async () => {
			first({ success: true, data: [execution({ jobName: "old-read" })] });
		});
		expect(screen.queryByText("old-read")).toBeNull();
		expect(screen.getByText("new-read")).toBeTruthy();
	});
	it("recovers a rejected transport through Retry while retaining the last read", async () => {
		getWorkerQueueJobExecutionsMock.mockRejectedValueOnce(new Error("offline"));
		getWorkerQueueJobExecutionsMock.mockResolvedValueOnce({
			success: true,
			data: [execution({ jobName: "send-digest" })],
		});
		render(
			<RecentExecutions
				initialExecutions={[execution({})]}
				availableJobNames={["send-digest"]}
				labels={labels}
				locale="en"
			/>,
		);
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "send-digest" } });
		await screen.findByRole("alert");
		expect(screen.getByText("sync-users")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.getByText("send-digest")).toBeTruthy());
	});

	it("loads a selected job and restores the initial global executions without refetching all jobs", async () => {
		getWorkerQueueJobExecutionsMock.mockResolvedValue({
			success: true,
			data: [execution({ id: "exec-2", jobName: "send-digest" })],
		});

		render(
			<RecentExecutions
				availableJobNames={["send-digest"]}
				initialExecutions={[execution({ id: "exec-1", jobName: "sync-users" })]}
				labels={labels}
				locale="en"
			/>,
		);

		expect(screen.getByText("sync-users")).toBeTruthy();

		fireEvent.change(screen.getByRole("combobox", { name: "Filter by job" }), {
			target: { value: "send-digest" },
		});

		await waitFor(() => expect(screen.getByText("send-digest")).toBeTruthy());
		expect(getWorkerQueueJobExecutionsMock).toHaveBeenCalledWith("send-digest");

		fireEvent.change(screen.getByRole("combobox", { name: "Filter by job" }), {
			target: { value: "__all__" },
		});

		expect(screen.getByText("sync-users")).toBeTruthy();
		expect(getWorkerQueueJobExecutionsMock).toHaveBeenCalledTimes(1);
	});

	it("shows a concise error and keeps the previous executions when a job fetch fails", async () => {
		getWorkerQueueJobExecutionsMock.mockResolvedValue({
			success: false,
			error: "Queue unavailable",
		});

		render(
			<RecentExecutions
				availableJobNames={["send-digest"]}
				initialExecutions={[execution({ id: "exec-1", jobName: "sync-users" })]}
				labels={labels}
				locale="en"
			/>,
		);

		fireEvent.change(screen.getByRole("combobox", { name: "Filter by job" }), {
			target: { value: "send-digest" },
		});

		await waitFor(() =>
			expect(screen.getByText("Failed to load executions: Queue unavailable")).toBeTruthy(),
		);
		expect(screen.getByText("sync-users")).toBeTruthy();
	});
});
