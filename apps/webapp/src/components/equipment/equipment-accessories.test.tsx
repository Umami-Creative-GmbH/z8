// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { EquipmentAccessoryList, EquipmentItemAccessoriesPanel } from "./equipment-accessories";

const api = vi.hoisted(() => ({
	update: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/actions", () => ({ updateEquipmentItem: api.update }));
vi.mock("sonner", () => ({ toast: api.toast }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) =>
			Object.entries(params ?? {}).reduce(
				(text, [key, value]) => text.replace(`{${key}}`, String(value)),
				fallback,
			),
	}),
}));
beforeAll(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

const item = {
	id: "21690000-0000-4000-8000-000000000020",
	identifier: "CON-01",
	revision: 4,
	accessories: [
		{ name: "Controller", quantity: 2 },
		{ name: "HDMI cable", quantity: 1 },
	],
};

function renderPanel() {
	const onSaved = vi.fn(async () => {});
	const onOpenChange = vi.fn();
	render(
		<EquipmentItemAccessoriesPanel
			item={item}
			open
			onOpenChange={onOpenChange}
			onSaved={onSaved}
		/>,
	);
	return {
		panel: screen.getByRole("dialog", { name: "Edit accessories" }),
		onSaved,
		onOpenChange,
	};
}

it("shows a list as names with quantities, or that there are none", () => {
	const { rerender } = render(<EquipmentAccessoryList accessories={item.accessories} />);
	expect(screen.getAllByRole("listitem").map((entry) => entry.textContent)).toEqual([
		"Controller × 2",
		"HDMI cable × 1",
	]);
	rerender(<EquipmentAccessoryList accessories={[]} />);
	expect(screen.getByText("No accessories listed.")).toBeTruthy();
});

it("renames, re-counts, removes and adds accessories on the item's own list", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 5 } });
	const { panel, onSaved, onOpenChange } = renderPanel();

	const firstName = within(panel).getByLabelText("Name of accessory 1");
	expect(firstName).toHaveProperty("value", "Controller");
	await user.clear(firstName);
	await user.type(firstName, "Gamepad ");
	const firstQuantity = within(panel).getByLabelText("Quantity of accessory 1");
	await user.clear(firstQuantity);
	await user.type(firstQuantity, "3");
	await user.click(within(panel).getByRole("button", { name: "Remove accessory 2" }));
	await user.click(within(panel).getByRole("button", { name: "Add accessory" }));
	await user.type(within(panel).getByLabelText("Name of accessory 2"), "Charger");
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));

	expect(api.update).toHaveBeenCalledWith({
		kind: "set_item_accessories",
		requestId: expect.any(String),
		itemId: item.id,
		expectedRevision: 4,
		accessories: [
			{ name: "Gamepad", quantity: 3 },
			{ name: "Charger", quantity: 1 },
		],
	});
	expect(onSaved).toHaveBeenCalled();
	expect(onOpenChange).toHaveBeenCalledWith(false);
	expect(api.toast.success).toHaveBeenCalledWith("Accessories saved.");
});

it("requires unique names and positive whole quantities before saving", async () => {
	const user = userEvent.setup();
	const { panel } = renderPanel();
	const secondName = within(panel).getByLabelText("Name of accessory 2");
	await user.clear(secondName);
	await user.type(secondName, " controller");
	const firstQuantity = within(panel).getByLabelText("Quantity of accessory 1");
	await user.clear(firstQuantity);
	await user.type(firstQuantity, "0");
	await user.click(within(panel).getByRole("button", { name: "Add accessory" }));
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));

	expect(within(panel).getByText("This accessory is already listed.")).toBeTruthy();
	expect(within(panel).getByText("Enter a whole number from 1 to 999.")).toBeTruthy();
	expect(within(panel).getByText("Enter an accessory name of up to 100 characters.")).toBeTruthy();
	expect(api.update).not.toHaveBeenCalled();
});

it("reports refusals and keeps the request for a retry", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: false, reason: "stale_revision" } });
	const { panel, onSaved } = renderPanel();
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));
	expect(api.toast.error).toHaveBeenCalledWith("This item changed. Reload it before saving again.");
	expect(onSaved).not.toHaveBeenCalled();
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));
	const [first, second] = api.update.mock.calls.map(([input]) => input.requestId);
	expect(second).toBe(first);

	api.update.mockResolvedValue({ success: true, data: { ok: false, reason: "archived" } });
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));
	expect(api.toast.error).toHaveBeenLastCalledWith(
		"This item or its type was archived, so its accessories can no longer change. Reload the item.",
	);
});
