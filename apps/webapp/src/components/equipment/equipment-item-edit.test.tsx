// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { type EditableEquipmentItem, EquipmentItemEditPanel } from "./equipment-item-edit";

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

const laptop = { id: "21670000-0000-4000-8000-000000000010", name: "Laptop" };
const phone = { id: "21670000-0000-4000-8000-000000000011", name: "Phone" };
const item = {
	id: "21670000-0000-4000-8000-000000000020",
	typeId: laptop.id,
	typeName: "Laptop",
	identifier: "LAP-O1",
	serialNumber: "SN-1",
	typeFixed: false,
	revision: 3,
};

function renderPanel(current: Partial<EditableEquipmentItem> = {}, types = [laptop, phone]) {
	const onSaved = vi.fn(async () => {});
	const onOpenChange = vi.fn();
	render(
		<EquipmentItemEditPanel
			item={{ ...item, ...current }}
			types={types}
			open
			onOpenChange={onOpenChange}
			onSaved={onSaved}
		/>,
	);
	return {
		panel: screen.getByRole("dialog", { name: "Edit item details" }),
		onSaved,
		onOpenChange,
	};
}

it("corrects the identifier, serial number and type and says printed labels need reprinting", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 4 } });
	const { panel, onSaved, onOpenChange } = renderPanel();

	const identifier = within(panel).getByLabelText("Equipment identifier");
	expect(identifier).toHaveProperty("value", "LAP-O1");
	await user.clear(identifier);
	await user.type(identifier, "LAP-01");
	await user.clear(within(panel).getByLabelText("Manufacturer serial number (optional)"));
	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Phone" }));
	await user.click(within(panel).getByRole("button", { name: "Save details" }));

	expect(api.update).toHaveBeenCalledWith({
		kind: "update_item",
		requestId: expect.any(String),
		itemId: item.id,
		expectedRevision: 3,
		typeId: phone.id,
		identifier: "LAP-01",
		serialNumber: "",
	});
	expect(onSaved).toHaveBeenCalled();
	expect(onOpenChange).toHaveBeenCalledWith(false);
	expect(api.toast.success).toHaveBeenCalledWith("Item details saved.", {
		description:
			"The QR code still opens this item. Printed labels show the old identifier until you reprint them.",
	});
});

it("does not mention labels when the identifier stays the same", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 4 } });
	const { panel } = renderPanel();
	await user.type(within(panel).getByLabelText("Manufacturer serial number (optional)"), "9");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(api.toast.success).toHaveBeenCalledWith("Item details saved.", undefined);
});

it("keeps the type fixed once the item was issued", () => {
	// The item page offers no types for a fixed item; the current one still shows.
	const { panel } = renderPanel({ typeFixed: true }, []);
	const type = within(panel).getByRole("combobox", { name: "Equipment type" });
	expect(type).toHaveProperty("disabled", true);
	expect(type.textContent).toContain("Laptop");
	expect(
		within(panel).getByText(
			"This item has been issued, so its type is fixed. Archive it and register a new item to use another type.",
		),
	).toBeTruthy();
});

it("requires an identifier and reports refusals, keeping the request for a retry", async () => {
	const user = userEvent.setup();
	const { panel, onSaved } = renderPanel();
	const identifier = within(panel).getByLabelText("Equipment identifier");
	await user.clear(identifier);
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(
		within(panel).getByText("Enter an equipment identifier of up to 100 characters."),
	).toBeTruthy();
	expect(api.update).not.toHaveBeenCalled();

	api.update.mockResolvedValue({ success: true, data: { ok: false, reason: "identifier_taken" } });
	await user.type(identifier, "LAP-02");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(api.toast.error).toHaveBeenCalledWith(
		"This equipment identifier is already reserved, including archived and retired items.",
	);
	expect(onSaved).not.toHaveBeenCalled();
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	const [first, second] = api.update.mock.calls.map(([input]) => input.requestId);
	expect(second).toBe(first);

	api.update.mockResolvedValue({ success: true, data: { ok: false, reason: "stale_revision" } });
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(api.toast.error).toHaveBeenLastCalledWith(
		"This item changed. Reload it before saving again.",
	);
});

it("sets a usable-until date without requiring a reason when none existed (#2183)", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 4 } });
	const { panel } = renderPanel({ usableUntilDate: null, status: "available" });

	expect(within(panel).queryByLabelText(/Reason/)).toBeNull();
	await user.type(within(panel).getByLabelText("Usable until (optional)"), "2027-06-30");
	expect(
		within(panel).getByLabelText("Reason for setting usable-until date (optional)"),
	).toBeTruthy();
	await user.click(within(panel).getByRole("button", { name: "Save details" }));

	expect(api.update).toHaveBeenCalledWith({
		kind: "update_item",
		requestId: expect.any(String),
		itemId: item.id,
		expectedRevision: 3,
		typeId: laptop.id,
		identifier: "LAP-O1",
		serialNumber: "SN-1",
		usableUntilDate: "2027-06-30",
	});
});

it("requires a non-empty trimmed reason when changing or clearing an existing usable-until date (#2183)", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 4 } });
	const { panel } = renderPanel({ usableUntilDate: "2026-11-01", status: "available" });

	const usableUntil = within(panel).getByLabelText("Usable until (optional)");
	expect(usableUntil).toHaveProperty("value", "2026-11-01");
	await user.clear(usableUntil);

	const reason = within(panel).getByLabelText(/Reason for changing usable-until date/);
	await user.type(reason, "   ");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(
		within(panel).getByText("Enter a reason for changing or clearing the usable-until date."),
	).toBeTruthy();
	expect(document.activeElement).toBe(reason);
	expect(api.update).not.toHaveBeenCalled();

	await user.clear(reason);
	await user.type(reason, "  No longer time-limited  ");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(api.update).toHaveBeenCalledWith({
		kind: "update_item",
		requestId: expect.any(String),
		itemId: item.id,
		expectedRevision: 3,
		typeId: laptop.id,
		identifier: "LAP-O1",
		serialNumber: "SN-1",
		usableUntilDate: null,
		reason: "No longer time-limited",
	});
});

it("disables usable-until date editing on retired items while keeping identifier edits usable (#2183)", async () => {
	const user = userEvent.setup();
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 4 } });
	const { panel } = renderPanel({ usableUntilDate: "2026-11-01", status: "retired" });

	expect(within(panel).getByLabelText("Usable until (optional)")).toHaveProperty(
		"disabled",
		true,
	);
	expect(
		within(panel).getByText("Retired items cannot have their usable-until date changed."),
	).toBeTruthy();
	const identifier = within(panel).getByLabelText("Equipment identifier");
	await user.clear(identifier);
	await user.type(identifier, "LAP-RET");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));
	expect(api.update).toHaveBeenCalledWith({
		kind: "update_item",
		requestId: expect.any(String),
		itemId: item.id,
		expectedRevision: 3,
		typeId: laptop.id,
		identifier: "LAP-RET",
		serialNumber: "SN-1",
	});
});
