/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApprovalPolicyManagement } from "./approval-policy-management";

const transport = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/app/[locale]/(app)/settings/approval-policies/actions", () => ({
	getApprovalPolicies: transport.list,
	upsertApprovalPolicy: transport.save,
}));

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
