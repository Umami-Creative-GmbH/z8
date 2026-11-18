/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

import type { CronSchedulePreset, ScheduledCronJobRow } from "@/lib/cron/schedules";
import { resetCronSchedule, updateCronSchedule } from "./actions";
import { ScheduleControls } from "./schedule-controls";

const mocks = vi.hoisted(() => ({
	refresh: vi.fn(),
	toastSuccess: vi.fn(),
	toastWarning: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
	useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("sonner", () => ({
	toast: {
		success: mocks.toastSuccess,
		warning: mocks.toastWarning,
		error: mocks.toastError,
	},
}));

vi.mock("./actions", () => ({
	updateCronSchedule: vi.fn(),
	resetCronSchedule: vi.fn(),
}));

const labels = {
	edit: "Edit",
	reset: "Reset",
	save: "Save schedule",
	cancel: "Cancel",
	presetLabel: "Schedule preset",
	highRiskTitle: "High-risk schedule",
	highRiskDescription: "Changing this job can affect operations.",
	confirmationLabel: "Type confirmation",
	confirmationText: "I understand the operational impact",
	saved: "Schedule saved",
	resetSaved: "Schedule reset",
	warningPrefix: "Saved with warning",
	failed: "Schedule change failed",
	mismatch: "BullMQ differs from saved schedule",
	readOnly: "No matching preset for this schedule",
};

const presets: CronSchedulePreset[] = [
	{ id: "every-5-minutes", pattern: "*/5 * * * *", label: "Every 5 minutes" },
	{ id: "hourly", pattern: "0 * * * *", label: "Hourly" },
	{ id: "daily-midnight", pattern: "0 0 * * *", label: "Daily at midnight" },
];

function buildJob(overrides: Partial<ScheduledCronJobRow> = {}): ScheduledCronJobRow {
	return {
		jobName: "cron:export",
		name: "cron:export",
		defaultPattern: "*/5 * * * *",
		effectivePattern: "*/5 * * * *",
		presetId: "every-5-minutes",
		isOverridden: false,
		canEdit: true,
		next: null,
		currentBullMqPattern: "*/5 * * * *",
		hasScheduleMismatch: false,
		...overrides,
	};
}

function renderControls(job: ScheduledCronJobRow = buildJob()) {
	return render(<ScheduleControls job={job} labels={labels} presets={presets} />, {
		wrapper: ({ children }) => (
			<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
		),
	});
}

describe("ScheduleControls", () => {
	it("does not dispatch a submit retired during TanStack validation", async () => {
		const client = new QueryClient();
		const task = (contextKey: string) => (
			<QueryClientProvider client={client}>
				<ScheduleControls
					contextKey={contextKey}
					job={buildJob()}
					labels={labels}
					presets={presets}
				/>
			</QueryClientProvider>
		);
		const { rerender } = render(task("A"));
		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		const element = screen.getByRole("button", { name: labels.save }).closest("form");
		if (!element) throw new Error("Schedule form unavailable");
		await act(async () => {
			fireEvent.submit(element);
			rerender(task("B"));
		});
		expect(updateCronSchedule).not.toHaveBeenCalled();
	});
	it("keeps the unsettled command reserved through Activity hide and show", async () => {
		let finish!: (value: unknown) => void;
		vi.mocked(updateCronSchedule).mockImplementationOnce(
			() =>
				new Promise((done) => {
					finish = done;
				}),
		);
		const client = new QueryClient();
		const task = (mode: "visible" | "hidden") => (
			<QueryClientProvider client={client}>
				<Activity mode={mode}>
					<ScheduleControls job={buildJob()} labels={labels} presets={presets} />
				</Activity>
			</QueryClientProvider>
		);
		const { rerender } = render(task("visible"));
		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.click(screen.getByRole("button", { name: labels.save }));
		await waitFor(() => expect(updateCronSchedule).toHaveBeenCalledTimes(1));
		rerender(task("hidden"));
		rerender(task("visible"));
		expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.cancel }).disabled).toBe(
			true,
		);
		await act(async () =>
			finish({ success: true, data: { immediateReconciled: true, warning: null } }),
		);
		await waitFor(() =>
			expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.cancel }).disabled).toBe(
				false,
			),
		);
		expect(mocks.toastSuccess).not.toHaveBeenCalled();
	});
	it("holds a schedule reservation through remount and transport settlement without retired feedback", async () => {
		let finish!: (value: unknown) => void;
		vi.mocked(updateCronSchedule).mockImplementationOnce(
			() =>
				new Promise((done) => {
					finish = done;
				}),
		);
		const client = new QueryClient();
		const renderTask = (contextKey: string) => (
			<QueryClientProvider client={client}>
				<ScheduleControls
					contextKey={contextKey}
					job={buildJob()}
					labels={labels}
					presets={presets}
				/>
			</QueryClientProvider>
		);
		const { rerender } = render(renderTask("A"));
		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), { target: { value: "hourly" } });
		const form = screen.getByRole("button", { name: labels.save }).closest("form");
		if (!form) throw new Error("Schedule form unavailable");
		fireEvent.submit(form);
		fireEvent.submit(form);
		await waitFor(() => expect(updateCronSchedule).toHaveBeenCalledTimes(1));
		expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.cancel }).disabled).toBe(
			true,
		);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByRole("dialog")).toBeTruthy();
		rerender(renderTask("B"));
		rerender(renderTask("A"));
		expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.edit }).disabled).toBe(
			true,
		);
		await act(async () =>
			finish({ success: true, data: { immediateReconciled: true, warning: null } }),
		);
		await waitFor(() =>
			expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.edit }).disabled).toBe(
				false,
			),
		);
		expect(mocks.toastSuccess).not.toHaveBeenCalled();
		expect(mocks.refresh).not.toHaveBeenCalled();
	});
	it("keeps the chosen preset and named schedule context after a refused save", async () => {
		vi.mocked(updateCronSchedule).mockResolvedValueOnce({
			success: false,
			error: "Access refused",
		});
		renderControls();
		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		expect(screen.getByRole("dialog").textContent).toContain("cron:export");
		expect(screen.getByText("Saved effective pattern")).toBeTruthy();
		fireEvent.change(screen.getByLabelText(labels.presetLabel), { target: { value: "hourly" } });
		fireEvent.click(screen.getByRole("button", { name: labels.save }));
		await screen.findByRole("alert");
		expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("hourly");
	});
	beforeEach(() => {
		vi.mocked(updateCronSchedule).mockClear();
		vi.mocked(resetCronSchedule).mockClear();
		vi.mocked(updateCronSchedule).mockResolvedValue({
			success: true,
			data: { immediateReconciled: true, warning: null },
		});
		vi.mocked(resetCronSchedule).mockResolvedValue({
			success: true,
			data: { immediateReconciled: true, warning: null },
		});
		mocks.refresh.mockClear();
		mocks.toastSuccess.mockClear();
		mocks.toastWarning.mockClear();
		mocks.toastError.mockClear();
	});

	it("submits a selected preset for low-risk jobs without confirmation", async () => {
		renderControls();

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});
		fireEvent.click(screen.getByRole("button", { name: labels.save }));

		await waitFor(() => {
			expect(updateCronSchedule).toHaveBeenCalledWith({
				jobName: "cron:export",
				presetId: "hourly",
				confirmation: undefined,
			});
		});
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.toastSuccess).toHaveBeenCalledWith(labels.saved);
	});

	it("shows high-risk copy and submits the exact confirmation", async () => {
		renderControls(
			buildJob({
				jobName: "cron:billing-seat-reconciliation",
				name: "cron:billing-seat-reconciliation",
				presetId: "daily-midnight",
				effectivePattern: "0 0 * * *",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));

		expect(screen.getByText(labels.highRiskTitle)).toBeTruthy();
		expect(screen.getByText(labels.highRiskDescription)).toBeTruthy();

		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});
		fireEvent.change(screen.getByLabelText(labels.confirmationLabel), {
			target: { value: labels.confirmationText },
		});
		fireEvent.click(screen.getByRole("button", { name: labels.save }));

		await waitFor(() => {
			expect(updateCronSchedule).toHaveBeenCalledWith({
				jobName: "cron:billing-seat-reconciliation",
				presetId: "hourly",
				confirmation: labels.confirmationText,
			});
		});
	});

	it("requires confirmation for SCIM maintenance schedule changes", () => {
		renderControls(
			buildJob({
				jobName: "cron:scim-maintenance",
				name: "cron:scim-maintenance",
				presetId: "every-5-minutes",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		expect(screen.getByText(labels.highRiskTitle)).toBeTruthy();
		expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.save }).disabled).toBe(
			true,
		);
	});

	it("does not submit a high-risk edit without the exact confirmation", () => {
		renderControls(
			buildJob({
				jobName: "cron:billing-seat-reconciliation",
				name: "cron:billing-seat-reconciliation",
				presetId: "daily-midnight",
				effectivePattern: "0 0 * * *",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});

		const saveButton = screen.getByRole<HTMLButtonElement>("button", {
			name: labels.save,
		});
		expect(saveButton.disabled).toBe(true);

		fireEvent.click(saveButton);

		expect(updateCronSchedule).not.toHaveBeenCalled();
	});

	it("does not submit a high-risk edit from direct form submit without confirmation", async () => {
		renderControls(
			buildJob({
				jobName: "cron:billing-seat-reconciliation",
				name: "cron:billing-seat-reconciliation",
				presetId: "daily-midnight",
				effectivePattern: "0 0 * * *",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});
		fireEvent.submit(screen.getByLabelText(labels.presetLabel).closest("form") as HTMLFormElement);

		await waitFor(() => expect(screen.getByText(labels.failed)).toBeTruthy());
		expect(updateCronSchedule).not.toHaveBeenCalled();
	});

	it("resets edited preset state when canceling and reopening", async () => {
		renderControls();

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});
		fireEvent.click(screen.getByRole("button", { name: labels.cancel }));
		fireEvent.click(await screen.findByRole("button", { name: labels.edit }));

		expect(screen.getByLabelText<HTMLSelectElement>(labels.presetLabel).value).toBe(
			"every-5-minutes",
		);
	});

	it("retires the old editor when the selected schedule changes before submit", async () => {
		const { rerender } = renderControls(
			buildJob({
				jobName: "cron:billing-seat-reconciliation",
				name: "cron:billing-seat-reconciliation",
				presetId: "daily-midnight",
				effectivePattern: "0 0 * * *",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.edit }));
		fireEvent.change(screen.getByLabelText(labels.presetLabel), {
			target: { value: "hourly" },
		});
		fireEvent.change(screen.getByLabelText(labels.confirmationLabel), {
			target: { value: labels.confirmationText },
		});

		rerender(
			<ScheduleControls
				job={buildJob({
					presetId: "every-5-minutes",
					effectivePattern: "*/5 * * * *",
				})}
				labels={labels}
				presets={presets}
			/>,
		);
		expect(screen.queryByRole("button", { name: labels.save })).toBeNull();
		expect(updateCronSchedule).not.toHaveBeenCalled();
	});

	it("disables editing and shows read-only text when the schedule cannot be edited", () => {
		renderControls(buildJob({ canEdit: false }));

		expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.edit }).disabled).toBe(
			true,
		);
		expect(screen.getByText(labels.readOnly)).toBeTruthy();
	});

	it("resets an overridden low-risk job", async () => {
		renderControls(
			buildJob({
				isOverridden: true,
				presetId: "hourly",
				effectivePattern: "0 * * * *",
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: labels.reset }));

		await waitFor(() => {
			expect(resetCronSchedule).toHaveBeenCalledWith({
				jobName: "cron:export",
				confirmation: undefined,
			});
		});
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.toastSuccess).toHaveBeenCalledWith(labels.resetSaved);
	});

	it("renders mismatch warning when BullMQ differs from the saved schedule", () => {
		renderControls(buildJob({ hasScheduleMismatch: true }));

		expect(screen.getByText(labels.mismatch)).toBeTruthy();
	});
});
