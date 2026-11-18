/* @vitest-environment jsdom */

import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServerActionResult } from "@/lib/effect/result";
import { ApprovalPolicyManagement } from "./approval-policy-management";

const transport = vi.hoisted(() => ({
	list: vi.fn(),
	save: vi.fn(),
	success: vi.fn(),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/app/[locale]/(app)/settings/approval-policies/actions", () => ({
	getApprovalPolicies: transport.list,
	upsertApprovalPolicy: transport.save,
}));
vi.mock("sonner", () => ({ toast: { success: transport.success } }));

const refused = {
	success: false,
	code: "AuthorizationError",
	error: "Synthetic refusal detail",
} satisfies ServerActionResult<never>;

const policy = {
	id: "policy-a",
	name: "Travel review",
	description: "Operations",
	priority: 8,
	isActive: true,
	conditions: [
		{
			id: "condition-a",
			conditionType: "employee_group",
			operator: "equals",
			valueJson: { value: "group-a" },
		},
	],
	stages: [
		{
			id: "stage-a",
			stepOrder: 1,
			label: "Manager",
			approverType: "direct_manager",
			fallbackBehavior: "fail",
			approverEmployeeId: null,
		},
	],
};
function mount() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<ApprovalPolicyManagement organizationId="org-a" />
		</QueryClientProvider>,
	);
	return client;
}
beforeEach(() => {
	transport.list.mockReset().mockResolvedValue({ success: true, data: [policy] });
	transport.save.mockReset().mockResolvedValue({ success: true });
	transport.success.mockClear();
});
afterEach(cleanup);

it("edits the selected policy and preserves its existing group condition", async () => {
	mount();
	const row = await screen.findByRole("row", { name: /Travel review/ });
	fireEvent.click(within(row).getByRole("button", { name: "Edit policy" }));
	const dialog = await screen.findByRole("dialog");
	expect(within(dialog).getByLabelText(/^Name/).getAttribute("value")).toBe("Travel review");
	fireEvent.change(within(dialog).getByLabelText(/^Name/), {
		target: { value: "Travel approval" },
	});
	fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(transport.save).toHaveBeenCalledTimes(1));
	expect(transport.save.mock.calls[0][0]).toMatchObject({
		id: "policy-a",
		name: "Travel approval",
		priority: 8,
		conditions: [{ conditionType: "employee_group", operator: "equals", value: "group-a" }],
		stages: [{ label: "Manager", fallbackBehavior: "fail" }],
	});
});

it("retains policy rows after a failed refresh and recovers through local Retry", async () => {
	const client = mount();
	await screen.findByRole("row", { name: /Travel review/ });
	transport.list.mockRejectedValue(new Error("Offline"));
	await client.invalidateQueries({ queryKey: ["approval-policies", "org-a"] });
	expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
	expect(screen.getByRole("row", { name: /Travel review/ })).toBeTruthy();
	expect(screen.getByRole("button", { name: "Edit policy" }).hasAttribute("disabled")).toBe(true);
	transport.list.mockResolvedValue({
		success: true,
		data: [{ ...policy, name: "Current travel review" }],
	});
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("row", { name: /Current travel review/ });
});

it("keeps the open policy draft after a temporary guarded read failure", async () => {
	const client = mount();
	fireEvent.click(await screen.findByRole("button", { name: "Edit policy" }));
	const dialog = await screen.findByRole("dialog");
	fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: "Working draft" } });
	transport.list.mockResolvedValue({
		success: false,
		code: "DatabaseError",
		error: "Synthetic outage",
	} satisfies ServerActionResult<never>);
	await act(() => client.invalidateQueries({ queryKey: ["approval-policies", "org-a"] }));
	expect(within(dialog).getByDisplayValue("Working draft")).toBeTruthy();
	expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
});

it("withdraws cached policy rows and an unsent draft on a guarded read refusal", async () => {
	const client = mount();
	const row = await screen.findByRole("row", { name: /Travel review/ });
	fireEvent.click(within(row).getByRole("button", { name: "Edit policy" }));
	const dialog = await screen.findByRole("dialog");
	fireEvent.change(within(dialog).getByLabelText(/^Name/), {
		target: { value: "Unsent draft" },
	});

	transport.list.mockResolvedValue(refused);
	await act(() => client.invalidateQueries({ queryKey: ["approval-policies", "org-a"] }));

	await screen.findByText("You do not have access to this setting.");
	expect(screen.queryByText("Travel review", { exact: true })).toBeNull();
	expect(screen.queryByDisplayValue("Unsent draft")).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(screen.queryByRole("button", { name: "Add Policy" })).toBeNull();
	expect(transport.save).not.toHaveBeenCalled();
});

it("blocks queued policy Save when a guarded read has just refused access", async () => {
	const client = mount();
	fireEvent.click(await screen.findByRole("button", { name: "Edit policy" }));
	const dialog = await screen.findByRole("dialog");
	const form = within(dialog).getByRole("button", { name: "Save" }).closest("form");
	if (!form) throw new Error("Expected the policy form");
	const read = Promise.withResolvers<ServerActionResult<(typeof policy)[]>>();
	transport.list.mockReturnValue(read.promise);
	const refresh = client.invalidateQueries({
		queryKey: ["approval-policies", "org-a"],
	});
	await act(async () => {
		read.resolve(refused);
		fireEvent.submit(form);
		await refresh;
	});
	await screen.findByText("You do not have access to this setting.");
	expect(transport.save).not.toHaveBeenCalled();
});

it.each([true, false])(
	"settles an offline Save after reconnect (access withdrawn: %s)",
	async (withdrawn) => {
		const client = mount();
		fireEvent.click(await screen.findByRole("button", { name: "Edit policy" }));
		const dialog = await screen.findByRole("dialog");
		const read = Promise.withResolvers<ServerActionResult<(typeof policy)[]>>();
		let refresh: Promise<void> | undefined;
		if (withdrawn) {
			transport.list.mockReturnValueOnce(read.promise);
			refresh = client.invalidateQueries({ queryKey: ["approval-policies", "org-a"] });
		}
		try {
			onlineManager.setOnline(false);
			fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
			await waitFor(() => expect(client.getMutationCache().getAll()[0]?.state.isPaused).toBe(true));
			expect(transport.save).not.toHaveBeenCalled();
			if (withdrawn) {
				await act(async () => {
					read.resolve(refused);
					await refresh;
				});
				await screen.findByText("You do not have access to this setting.");
			}
			await act(async () => {
				onlineManager.setOnline(true);
				await client.resumePausedMutations();
			});
			expect(transport.save).toHaveBeenCalledTimes(withdrawn ? 0 : 1);
			if (withdrawn) expect(transport.success).not.toHaveBeenCalled();
		} finally {
			onlineManager.setOnline(true);
		}
	},
);

it.each(["success", "failure"] as const)(
	"discards late policy Save %s feedback after a guarded read refuses access",
	async (outcome) => {
		const save = Promise.withResolvers<ServerActionResult<void>>();
		transport.save.mockReturnValue(save.promise);
		const client = mount();
		fireEvent.click(await screen.findByRole("button", { name: "Edit policy" }));
		fireEvent.click(
			within(await screen.findByRole("dialog")).getByRole("button", {
				name: "Save",
			}),
		);
		await waitFor(() => expect(transport.save).toHaveBeenCalledTimes(1));
		transport.list.mockResolvedValue(refused);
		await act(() => client.invalidateQueries({ queryKey: ["approval-policies", "org-a"] }));
		await screen.findByText("You do not have access to this setting.");
		await act(() => {
			if (outcome === "success") save.resolve({ success: true, data: undefined });
			else save.reject(new Error("Retired feedback"));
		});
		expect(transport.success).not.toHaveBeenCalled();
		expect(screen.queryByText("Retired feedback")).toBeNull();
		expect(screen.queryByRole("dialog")).toBeNull();
	},
);

it("retains a refused draft and prevents repeated Save and dismissal while transport is unsettled", async () => {
	let finish!: (result: { success: false; error: string; code: string }) => void;
	transport.save.mockImplementation(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	mount();
	fireEvent.click(
		within(await screen.findByRole("row", { name: /Travel review/ })).getByRole("button", {
			name: "Edit policy",
		}),
	);
	const dialog = await screen.findByRole("dialog");
	fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: "Retained draft" } });
	const save = within(dialog).getByRole("button", { name: "Save" });
	fireEvent.click(save);
	fireEvent.click(save);
	await waitFor(() => expect(transport.save).toHaveBeenCalledTimes(1));
	expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(
		true,
	);
	fireEvent.keyDown(document, { key: "Escape" });
	expect(screen.getByRole("dialog")).toBeTruthy();
	finish({ success: false, error: "Refused", code: "AuthorizationError" });
	await screen.findByText("You do not have access to this setting.");
	expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("Retained draft");
});
