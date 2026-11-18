/* @vitest-environment jsdom */

import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRouter } from "next/navigation";
import { Activity, startTransition, useState } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render-with-translations";
import { syncOrganizationSeatsAction } from "./actions";
import { SyncSeatsButton } from "./sync-seats-button";

vi.mock("next/navigation", () => ({
	useRouter: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("./actions", () => ({
	syncOrganizationSeatsAction: vi.fn(),
}));

const refresh = vi.fn();
const syncSeats = vi.mocked(syncOrganizationSeatsAction);
const useRouterMock = vi.mocked(useRouter);
const toastMock = vi.mocked(toast);

function renderButton() {
	render(<SyncSeatsButton organizationId="org_123" organizationName="Acme GmbH" />);
}

function SessionReplacement() {
	const [sessionId, setSessionId] = useState("session-a");
	return (
		<>
			<button type="button" onClick={() => startTransition(() => setSessionId("session-b"))}>
				Replace session
			</button>
			<SyncSeatsButton key={sessionId} organizationId="org_123" organizationName="Acme GmbH" />
		</>
	);
}

describe("SyncSeatsButton", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		useRouterMock.mockReturnValue({ refresh } as ReturnType<typeof useRouter>);
	});

	it("syncs seats, shows a success toast, and refreshes the route", async () => {
		syncSeats.mockResolvedValue({ success: true, seats: 7 });
		const user = userEvent.setup();

		renderButton();
		await user.click(screen.getByRole("button", { name: "Sync seats for Acme GmbH" }));

		await waitFor(() => {
			expect(syncSeats).toHaveBeenCalledWith("org_123");
		});
		expect(toastMock.success).toHaveBeenCalled();
		expect(refresh).toHaveBeenCalled();
	});

	it("shows the action error and does not refresh when the sync fails", async () => {
		syncSeats.mockResolvedValue({
			success: false,
			error: "Billing is disabled",
		});
		const user = userEvent.setup();

		renderButton();
		await user.click(screen.getByRole("button", { name: "Sync seats for Acme GmbH" }));

		await waitFor(() => {
			expect(toastMock.error).toHaveBeenCalledWith("Billing is disabled");
		});
		expect(refresh).not.toHaveBeenCalled();
	});

	it("shows a generic error and does not refresh when the sync throws", async () => {
		syncSeats.mockRejectedValue(new Error("network failed"));
		const user = userEvent.setup();

		renderButton();
		await user.click(screen.getByRole("button", { name: "Sync seats for Acme GmbH" }));

		await waitFor(() => {
			expect(toastMock.error).toHaveBeenCalledWith("Failed to sync seats");
		});
		expect(refresh).not.toHaveBeenCalled();
	});

	it("keeps a refused outcome beside its organization and permits a retry", async () => {
		syncSeats.mockResolvedValueOnce({ success: false, error: "Platform admin access required" });
		const user = userEvent.setup();
		renderButton();
		const button = screen.getByRole("button", { name: "Sync seats for Acme GmbH" });
		await user.click(button);
		expect((await screen.findByRole("status")).textContent).toContain("Acme GmbH");
		expect(screen.getByRole("status").textContent).toContain("Platform admin access required");
		expect(button.textContent).toContain("Sync seats");
		syncSeats.mockResolvedValueOnce({ success: true, seats: 7 });
		await user.click(button);
		await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Seats synced"));
		expect(syncSeats).toHaveBeenCalledTimes(2);
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("reserves a pending target and does not submit duplicate activation", async () => {
		let settle!: (value: { success: true; seats: number }) => void;
		syncSeats.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					settle = resolve;
				}),
		);
		const user = userEvent.setup();
		renderButton();
		const button = screen.getByRole("button", { name: "Sync seats for Acme GmbH" });
		await user.dblClick(button);
		expect(syncSeats).toHaveBeenCalledTimes(1);
		expect(button.hasAttribute("disabled")).toBe(true);
		expect(screen.getByRole("status").textContent).toContain("Acme GmbH");
		await act(async () => settle({ success: true, seats: 9 }));
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("does not announce or refresh a retired row's late outcome for a new target", async () => {
		let settle!: (value: { success: true; seats: number }) => void;
		syncSeats.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					settle = resolve;
				}),
		);
		const user = userEvent.setup();
		const view = render(<SyncSeatsButton organizationId="a" organizationName="Acme GmbH" />);
		await user.click(screen.getByRole("button", { name: "Sync seats for Acme GmbH" }));
		view.rerender(<SyncSeatsButton organizationId="b" organizationName="Beta GmbH" />);
		await act(async () => settle({ success: true, seats: 9 }));
		expect(syncSeats).toHaveBeenCalledWith("a");
		expect(toastMock.success).not.toHaveBeenCalled();
		expect(refresh).not.toHaveBeenCalled();
		expect(
			screen.getByRole("button", { name: "Sync seats for Beta GmbH" }).hasAttribute("disabled"),
		).toBe(false);
	});

	it.each(["success", "rejection"] as const)(
		"ignores a late %s as soon as a concurrent session replacement removes the old button",
		async (outcome) => {
			const pending = Promise.withResolvers<{ success: true; seats: number }>();
			syncSeats.mockReturnValueOnce(pending.promise);
			const view = render(<SessionReplacement />);
			const oldButton = screen.getByRole("button", { name: "Sync seats for Acme GmbH" });
			await userEvent.setup().click(oldButton);
			expect(syncSeats).toHaveBeenCalledExactlyOnceWith("org_123");

			const committed = Promise.withResolvers<void>();
			const observer = new MutationObserver(() => {
				if (oldButton.isConnected) return;
				if (outcome === "success") pending.resolve({ success: true, seats: 9 });
				else pending.reject(new Error("synthetic transport interruption"));
				committed.resolve();
			});
			observer.observe(view.container, { childList: true, subtree: true });
			try {
				// Do not flush passive effects with act before delivering the pending result.
				screen.getByRole("button", { name: "Replace session" }).click();
				await committed.promise;
			} finally {
				observer.disconnect();
			}

			expect(screen.getByRole("button", { name: "Sync seats for Acme GmbH" })).not.toBe(oldButton);
			expect(toastMock.success).not.toHaveBeenCalled();
			expect(toastMock.error).not.toHaveBeenCalled();
			expect(refresh).not.toHaveBeenCalled();
		},
	);

	it("keeps another organization's action independent while one sync is pending", async () => {
		let settle!: (value: { success: true; seats: number }) => void;
		syncSeats.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					settle = resolve;
				}),
		);
		syncSeats.mockResolvedValueOnce({ success: false, error: "Failed to sync seats" });
		const user = userEvent.setup();
		render(
			<>
				<SyncSeatsButton organizationId="a" organizationName="Alpha" />
				<SyncSeatsButton organizationId="b" organizationName="Beta" />
			</>,
		);
		await user.click(screen.getByRole("button", { name: "Sync seats for Alpha" }));
		await user.click(screen.getByRole("button", { name: "Sync seats for Beta" }));
		expect(syncSeats.mock.calls).toEqual([["a"], ["b"]]);
		expect(
			screen.getByRole("button", { name: "Sync seats for Alpha" }).hasAttribute("disabled"),
		).toBe(true);
		expect(
			screen.getByRole("button", { name: "Sync seats for Beta" }).hasAttribute("disabled"),
		).toBe(false);
		await act(async () => settle({ success: true, seats: 9 }));
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("retires feedback during Activity hiding and retains the unsettled request lock", async () => {
		let settle!: (value: { success: true; seats: number }) => void;
		syncSeats.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					settle = resolve;
				}),
		);
		const user = userEvent.setup();
		const view = render(
			<Activity mode="visible">
				<SyncSeatsButton organizationId="a" organizationName="Alpha" />
			</Activity>,
		);
		await user.click(screen.getByRole("button", { name: "Sync seats for Alpha" }));
		view.rerender(
			<Activity mode="hidden">
				<SyncSeatsButton organizationId="a" organizationName="Alpha" />
			</Activity>,
		);
		view.rerender(
			<Activity mode="visible">
				<SyncSeatsButton organizationId="a" organizationName="Alpha" />
			</Activity>,
		);
		expect(
			screen.getByRole("button", { name: "Sync seats for Alpha" }).hasAttribute("disabled"),
		).toBe(true);
		await act(async () => settle({ success: true, seats: 9 }));
		expect(toastMock.success).not.toHaveBeenCalled();
		expect(refresh).not.toHaveBeenCalled();
		expect(
			screen.getByRole("button", { name: "Sync seats for Alpha" }).hasAttribute("disabled"),
		).toBe(false);
	});
});
