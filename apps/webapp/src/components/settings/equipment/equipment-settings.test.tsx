// @vitest-environment jsdom
import {
	cleanup,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type {
	EquipmentAccessory,
	EquipmentSetupView,
} from "@/lib/organization/equipment/contracts";
import { EquipmentSettings } from "./equipment-settings";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	read: vi.fn(),
	detail: vi.fn(),
	update: vi.fn(),
	printLabels: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipmentSetup: api.change,
	getEquipmentSetup: api.read,
	getEquipmentSetupDetail: api.detail,
	updateEquipmentItem: api.update,
	printEquipmentLabels: api.printLabels,
}));
vi.mock("sonner", () => ({
	toast: { success: api.toastSuccess, error: api.toastError },
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
	Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) =>
			Object.entries(params ?? {}).reduce(
				(text, [key, value]) => text.replace(`{${key}}`, String(value)),
				fallback,
			),
	}),
}));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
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

const laptopType = {
	id: "15360000-0000-4000-8000-000000000010",
	name: "Laptop",
	trackingMode: "individual",
	identifierPrefix: null as string | null,
	nextIdentifierPreview: "EQ-0001" as string | null,
	accessories: [] as EquipmentAccessory[],
	defaultReturnRequired: true,
	used: true,
	archived: false,
	revision: 2,
} as const;
const configured: EquipmentSetupView = {
	items: [],
	policy: { retentionMonths: 24, revision: 1 },
	types: [laptopType],
	selectableTypes: [laptopType],
};
const empty: EquipmentSetupView = {
	policy: null,
	types: [],
	selectableTypes: [],
	items: [],
};

async function openRowAction(
	user: ReturnType<typeof userEvent.setup>,
	menu: string,
	action: string,
) {
	await user.click(screen.getByRole("button", { name: menu }));
	await user.click(await screen.findByRole("menuitem", { name: action }));
}

it("does not label a held identity as available for another assignment", () => {
	render(
		<EquipmentSettings
			initialData={{
				...configured,
				items: [
					{
						id: "15370000-0000-4000-8000-000000000020",
						typeId: laptopType.id,
						identifier: "L-01",
						serialNumber: null,
						status: "available",
						inCustody: true,
						archived: false,
						typeFixed: true,
						accessories: [],
						revision: 2,
					},
				],
			}}
		/>,
	);
	const row = screen.getByText("L-01").closest("tr");
	expect(row).toBeTruthy();
	expect(
		within(row as HTMLElement).getByText(
			"Held by employee; unavailable for new issuance",
		),
	).toBeTruthy();
	expect(within(row as HTMLElement).queryByText("Available")).toBeNull();
});

it("registers an item in an action panel, reports refusals as toasts, and preserves request identity for retry", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: false, reason: "identifier_taken" },
	});
	render(<EquipmentSettings initialData={configured} />);
	expect(screen.queryByRole("dialog")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", {
		name: "Register equipment item",
	});
	await user.click(
		within(panel).getByRole("combobox", { name: "Equipment type" }),
	);
	await user.click(await screen.findByRole("option", { name: "Laptop" }));
	await user.type(within(panel).getByLabelText("Equipment identifier"), "L-01");
	await user.type(
		within(panel).getByLabelText("Manufacturer serial number (optional)"),
		"SN-42",
	);
	await user.click(
		within(panel).getByRole("button", { name: "Register item" }),
	);
	await waitFor(() =>
		expect(api.toastError).toHaveBeenCalledWith(
			"This equipment identifier is already reserved, including archived and retired items.",
		),
	);
	// A refusal keeps the panel open with the entered values for correction or retry.
	expect(
		screen.getByRole("dialog", { name: "Register equipment item" }),
	).toBeTruthy();
	await user.click(
		within(panel).getByRole("button", { name: "Register item" }),
	);
	await waitFor(() => expect(api.change).toHaveBeenCalledTimes(2));
	expect(api.change.mock.calls[1][0]).toEqual(api.change.mock.calls[0][0]);
	expect(api.change.mock.calls[0][0]).toEqual({
		kind: "register_item",
		requestId: expect.any(String),
		typeId: laptopType.id,
		identifier: "L-01",
		serialNumber: "SN-42",
	});
});

it("validates the item panel before sending a command", async () => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={configured} />);
	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", {
		name: "Register equipment item",
	});
	await user.click(
		within(panel).getByRole("button", { name: "Register item" }),
	);
	expect(
		await within(panel).findByText(
			"Select an active individually tracked type.",
		),
	).toBeTruthy();
	expect(
		within(panel).getByText(
			"Enter an equipment identifier of up to 100 characters.",
		),
	).toBeTruthy();
	expect(document.activeElement).toBe(
		within(panel).getByRole("combobox", { name: "Equipment type" }),
	);
	expect(api.change).not.toHaveBeenCalled();
});

it("requires confirmation in an alert dialog before archiving a type", async () => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={configured} />);
	await openRowAction(user, "Actions for type Laptop", "Archive");
	const dialog = await screen.findByRole("alertdialog");
	expect(dialog.textContent).toContain("Laptop");
	expect(api.change).not.toHaveBeenCalled();
	await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(api.change).not.toHaveBeenCalled();

	api.change.mockResolvedValue({ success: false, error: "offline" });
	await openRowAction(user, "Actions for type Laptop", "Archive");
	await user.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Confirm archive",
		}),
	);
	await waitFor(() =>
		expect(api.toastError).toHaveBeenCalledWith(
			"Equipment setup is unavailable. Check your organization access and try again.",
		),
	);

	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: laptopType.id, revision: 3 },
	});
	api.read.mockResolvedValue({
		success: true,
		data: {
			...configured,
			types: [{ ...laptopType, archived: true }],
			selectableTypes: [],
		},
	});
	// A failed archive keeps the confirmation open, so it can be retried in place.
	const openDialog = screen.getByRole("alertdialog");
	await waitFor(() =>
		expect(
			within(openDialog).getByRole("button", { name: "Confirm archive" }),
		).toHaveProperty("disabled", false),
	);
	await user.click(
		within(openDialog).getByRole("button", { name: "Confirm archive" }),
	);
	await waitFor(() =>
		expect(api.toastSuccess).toHaveBeenCalledWith("Equipment type archived."),
	);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(api.change).toHaveBeenCalledTimes(2);
	expect(api.change.mock.calls[0][0]).toEqual({
		kind: "archive_type",
		requestId: expect.any(String),
		id: laptopType.id,
		expectedRevision: 2,
	});
	// Retrying the archive of the same revision keeps its request identity.
	expect(api.change.mock.calls[1][0]).toEqual(api.change.mock.calls[0][0]);
	// Archived types are hidden until the archived filter is on.
	await waitFor(() =>
		expect(screen.getByText("No active equipment types")).toBeTruthy(),
	);
	await user.click(
		screen.getByRole("switch", { name: "Show archived records" }),
	);
	expect(screen.getByText("Laptop")).toBeTruthy();
	expect(screen.getByText("Archived")).toBeTruthy();
	expect(
		screen.queryByRole("button", { name: "Actions for type Laptop" }),
	).toBeNull();
});

it("loads current type detail before editing and preserves the mode of a used type", async () => {
	const user = userEvent.setup();
	api.detail.mockResolvedValue({
		success: true,
		data: { kind: "type", record: { ...laptopType, revision: 7 } },
	});
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: laptopType.id, revision: 8 },
	});
	api.read.mockResolvedValue({ success: true, data: configured });
	render(
		<EquipmentSettings
			initialData={{
				...configured,
				types: [{ ...laptopType, used: false, revision: 1 }],
			}}
		/>,
	);
	await openRowAction(user, "Actions for type Laptop", "Edit");
	const panel = await screen.findByRole("dialog", {
		name: "Edit equipment type",
	});
	expect(api.detail).toHaveBeenCalledWith({ kind: "type", id: laptopType.id });
	expect(
		within(panel).getByRole("combobox", { name: "Tracking mode" }),
	).toHaveProperty("disabled", true);
	expect(within(panel).getByLabelText("Type name")).toHaveProperty(
		"value",
		"Laptop",
	);
	await user.click(
		within(panel).getByRole("switch", { name: "Return required by default" }),
	);
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "update_type",
			requestId: expect.any(String),
			id: laptopType.id,
			expectedRevision: 7,
			name: "Laptop",
			trackingMode: "individual",
			defaultReturnRequired: false,
			identifierPrefix: null,
			defaultLifespan: null,
		}),
	);
	expect(api.toastSuccess).toHaveBeenCalledWith("Equipment type saved.");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("explains empty setup and blocks registration until retention and an individual type exist", () => {
	render(<EquipmentSettings initialData={empty} />);
	expect(screen.getByText("Retention is not configured yet")).toBeTruthy();
	expect(
		screen.getByRole("button", { name: "Configure retention" }),
	).toBeTruthy();
	expect(screen.getByText("No equipment types yet")).toBeTruthy();
	expect(screen.getByRole("button", { name: "Add type" })).toHaveProperty(
		"disabled",
		false,
	);
	expect(screen.getByText("No identified items yet")).toBeTruthy();
	const register = screen.getByRole("button", { name: "Register item" });
	expect(register).toHaveProperty("disabled", true);
	expect(register.getAttribute("aria-describedby")).toBeTruthy();
	expect(
		document.getElementById(register.getAttribute("aria-describedby") ?? "")
			?.textContent,
	).toBe(
		"Configure closed-record retention before registering or issuing equipment.",
	);
	cleanup();

	render(
		<EquipmentSettings
			initialData={{
				...empty,
				policy: { retentionMonths: 24, revision: 1 },
			}}
		/>,
	);
	expect(screen.queryByText("Retention is not configured yet")).toBeNull();
	expect(screen.getByRole("button", { name: "Edit retention" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "Register item" })).toHaveProperty(
		"disabled",
		true,
	);
	expect(
		screen.getByText(
			"Add an active individually tracked type to register an item. Quantity types do not need item identities.",
		),
	).toBeTruthy();
});

it("validates retention accessibly in its action panel and closes it after saving", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "org", revision: 1 },
	});
	api.read.mockResolvedValue({
		success: true,
		data: { ...empty, policy: { retentionMonths: 24, revision: 1 } },
	});
	render(<EquipmentSettings initialData={empty} />);
	await user.click(screen.getByRole("button", { name: "Configure retention" }));
	const panel = await screen.findByRole("dialog", {
		name: "Configure record retention",
	});
	await user.click(
		within(panel).getByRole("button", { name: "Save retention policy" }),
	);
	expect(await within(panel).findByRole("alert")).toHaveProperty(
		"textContent",
		"Enter a positive whole number of months.",
	);
	expect(document.activeElement).toBe(
		within(panel).getByLabelText("Closed-record retention (months)"),
	);
	expect(api.change).not.toHaveBeenCalled();
	await user.type(
		within(panel).getByLabelText("Closed-record retention (months)"),
		"24",
	);
	await user.click(
		within(panel).getByRole("button", { name: "Save retention policy" }),
	);
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "configure_policy",
			requestId: expect.any(String),
			retentionMonths: 24,
			expectedRevision: 0,
		}),
	);
	expect(api.toastSuccess).toHaveBeenCalledWith("Retention policy saved.");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByRole("button", { name: "Edit retention" })).toBeTruthy();
});

it("reports a saved change whose refresh failed and keeps the panel open for the same retry", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "org", revision: 2 },
	});
	api.read.mockResolvedValue({ success: false, error: "offline" });
	render(<EquipmentSettings initialData={configured} />);
	await user.click(screen.getByRole("button", { name: "Edit retention" }));
	const panel = await screen.findByRole("dialog", {
		name: "Edit record retention",
	});
	const months = within(panel).getByLabelText(
		"Closed-record retention (months)",
	);
	expect(months).toHaveProperty("value", "24");
	await user.clear(months);
	await user.type(months, "36");
	await user.click(
		within(panel).getByRole("button", { name: "Save retention policy" }),
	);
	await waitFor(() =>
		expect(api.toastError).toHaveBeenCalledWith(
			"The result could not be loaded. Retry the same submission or reload the setup.",
		),
	);
	expect(api.change).toHaveBeenCalledWith(
		expect.objectContaining({ retentionMonths: 36, expectedRevision: 1 }),
	);
	expect(
		screen.getByRole("dialog", { name: "Edit record retention" }),
	).toBeTruthy();
});

it("creates a quantity type through the public action with its return default", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "type", revision: 1 },
	});
	api.read.mockResolvedValue({ success: true, data: empty });
	render(<EquipmentSettings initialData={empty} />);
	await user.click(screen.getByRole("button", { name: "Add type" }));
	const panel = await screen.findByRole("dialog", {
		name: "New equipment type",
	});
	await user.type(within(panel).getByLabelText("Type name"), "Shirts");
	await user.click(
		within(panel).getByRole("combobox", { name: "Tracking mode" }),
	);
	await user.click(await screen.findByRole("option", { name: "Quantity" }));
	await user.click(
		within(panel).getByRole("switch", { name: "Return required by default" }),
	);
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "create_type",
			requestId: expect.any(String),
			name: "Shirts",
			trackingMode: "quantity",
			defaultReturnRequired: false,
		}),
	);
});

it("cancels the type panel without a command and starts the next one empty", async () => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={empty} />);
	await user.click(screen.getByRole("button", { name: "Add type" }));
	const panel = await screen.findByRole("dialog", {
		name: "New equipment type",
	});
	await user.type(within(panel).getByLabelText("Type name"), "Keys");
	await user.click(within(panel).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(api.change).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "Add type" }));
	const reopened = await screen.findByRole("dialog", {
		name: "New equipment type",
	});
	expect(within(reopened).getByLabelText("Type name")).toHaveProperty(
		"value",
		"",
	);
});

it("corrects an item's details from its row menu and reloads the list (#2167)", async () => {
	const user = userEvent.setup();
	const phoneType = { ...laptopType, id: "15360000-0000-4000-8000-000000000011", name: "Phone", used: false };
	const archivedType = { ...laptopType, id: "15360000-0000-4000-8000-000000000012", name: "Old", archived: true };
	const cables = { ...laptopType, id: "15360000-0000-4000-8000-000000000013", name: "Cables", trackingMode: "quantity" } as const;
	const item = {
		id: "15370000-0000-4000-8000-000000000020",
		typeId: laptopType.id,
		identifier: "L-O1",
		serialNumber: null,
		status: "available",
		inCustody: false,
		archived: false,
		typeFixed: false,
		accessories: [] as EquipmentAccessory[],
		revision: 2,
	} as const;
	const data: EquipmentSetupView = {
		...configured,
		types: [laptopType, phoneType, archivedType, cables],
		selectableTypes: [laptopType, phoneType, cables],
		items: [item],
	};
	api.update.mockResolvedValue({ success: true, data: { ok: true, id: item.id, revision: 3 } });
	api.read.mockResolvedValue({ success: true, data: { ...data, items: [{ ...item, identifier: "L-01", revision: 3 }] } });
	render(<EquipmentSettings initialData={data} />);

	await openRowAction(user, "Actions for item L-O1", "Edit details");
	const panel = await screen.findByRole("dialog", { name: "Edit item details" });
	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	// Only active individually tracked types are offered.
	expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
		"Laptop",
		"Phone",
	]);
	await user.keyboard("{Escape}");
	const identifier = within(panel).getByLabelText("Equipment identifier");
	await user.clear(identifier);
	await user.type(identifier, "L-01");
	await user.click(within(panel).getByRole("button", { name: "Save details" }));

	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(api.update).toHaveBeenCalledWith(
		expect.objectContaining({ kind: "update_item", itemId: item.id, identifier: "L-01" }),
	);
	expect(api.read).toHaveBeenCalled();
	expect(screen.getByText("L-01")).toBeTruthy();
});

it("maintains an individual type's default accessories from its menu (#2169)", async () => {
	const user = userEvent.setup();
	const consoleType = {
		...laptopType,
		id: "21690000-0000-4000-8000-000000000010",
		name: "Console",
		revision: 4,
		accessories: [{ name: "Controller", quantity: 2 }],
	};
	const data = {
		...configured,
		types: [consoleType],
		selectableTypes: [consoleType],
	};
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: consoleType.id, revision: 5 },
	});
	api.read.mockResolvedValue({ success: true, data });
	render(<EquipmentSettings initialData={data} />);

	await openRowAction(user, "Actions for type Console", "Default accessories");
	const panel = await screen.findByRole("dialog", { name: "Default accessories" });
	expect(within(panel).getByLabelText("Name of accessory 1")).toHaveProperty("value", "Controller");
	await user.click(within(panel).getByRole("button", { name: "Add accessory" }));
	await user.type(within(panel).getByLabelText("Name of accessory 2"), "HDMI cable");
	await user.click(within(panel).getByRole("button", { name: "Save accessories" }));

	expect(api.change).toHaveBeenCalledWith({
		kind: "set_type_accessories",
		requestId: expect.any(String),
		id: consoleType.id,
		expectedRevision: 4,
		accessories: [
			{ name: "Controller", quantity: 2 },
			{ name: "HDMI cable", quantity: 1 },
		],
	});
	await waitFor(() => expect(api.toastSuccess).toHaveBeenCalledWith("Default accessories saved."));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("does not offer default accessories for quantity types (#2169)", async () => {
	const user = userEvent.setup();
	const shirts = {
		...laptopType,
		id: "21690000-0000-4000-8000-000000000011",
		name: "Shirt",
		trackingMode: "quantity",
		accessories: [] as EquipmentAccessory[],
	} as const;
	render(<EquipmentSettings initialData={{ ...configured, types: [shirts], selectableTypes: [shirts] }} />);

	await user.click(screen.getByRole("button", { name: "Actions for type Shirt" }));
	const menu = await screen.findByRole("menu");
	expect(within(menu).queryByRole("menuitem", { name: "Default accessories" })).toBeNull();
});

it("configures, validates, renames, and clears custom identifier prefixes on individual types (#2180)", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "type-toner", revision: 1 },
	});
	api.read.mockResolvedValue({ success: true, data: configured });
	render(<EquipmentSettings initialData={empty} />);

	await user.click(screen.getByRole("button", { name: "Add type" }));
	const panel = await screen.findByRole("dialog", { name: "New equipment type" });
	await user.type(within(panel).getByLabelText("Type name"), "Toner");
	const prefixInput = within(panel).getByLabelText("Identifier prefix (optional)");
	await user.type(prefixInput, "ß");
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	expect(
		await within(panel).findByText(
			"Use 1 to 20 letters, digits, or internal hyphens (no leading or trailing hyphens or spaces).",
		),
	).toBeTruthy();
	expect(document.activeElement).toBe(prefixInput);
	expect(api.change).not.toHaveBeenCalled();

	await user.clear(prefixInput);
	await user.type(prefixInput, "-bad-");
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	expect(
		await within(panel).findByText(
			"Use 1 to 20 letters, digits, or internal hyphens (no leading or trailing hyphens or spaces).",
		),
	).toBeTruthy();
	expect(api.change).not.toHaveBeenCalled();

	await user.clear(prefixInput);
	await user.type(prefixInput, "  toner-1  ");
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "create_type",
			requestId: expect.any(String),
			name: "Toner",
			trackingMode: "individual",
			defaultReturnRequired: true,
			identifierPrefix: "TONER-1",
		}),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	cleanup();

	// Editing a type with a prefix can clear it back to null (EQ fallback).
	const prefixedType = {
		...laptopType,
		name: "Toner",
		identifierPrefix: "TONER-1",
		nextIdentifierPreview: "TONER-1-0003",
	};
	api.detail.mockResolvedValue({
		success: true,
		data: { kind: "type", record: prefixedType },
	});
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: prefixedType.id, revision: 3 },
	});
	api.read.mockResolvedValue({ success: true, data: configured });
	render(
		<EquipmentSettings
			initialData={{
				...configured,
				types: [prefixedType],
				selectableTypes: [prefixedType],
			}}
		/>,
	);
	expect(screen.getByText("TONER-1")).toBeTruthy();
	await openRowAction(user, "Actions for type Toner", "Edit");
	const editPanel = await screen.findByRole("dialog", { name: "Edit equipment type" });
	const editPrefix = within(editPanel).getByLabelText("Identifier prefix (optional)");
	expect(editPrefix).toHaveProperty("value", "TONER-1");
	await user.clear(editPrefix);
	await user.click(within(editPanel).getByRole("button", { name: "Save type" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "update_type",
			requestId: expect.any(String),
			id: prefixedType.id,
			expectedRevision: 2,
			name: "Toner",
			trackingMode: "individual",
			defaultReturnRequired: true,
			identifierPrefix: null,
			defaultLifespan: null,
		}),
	);
});

it("hides identifier prefix input when creating a quantity type (#2180)", async () => {
	const user = userEvent.setup();
	render(<EquipmentSettings initialData={empty} />);
	await user.click(screen.getByRole("button", { name: "Add type" }));
	const panel = await screen.findByRole("dialog", { name: "New equipment type" });
	expect(within(panel).getByLabelText("Identifier prefix (optional)")).toBeTruthy();
	await user.click(within(panel).getByRole("combobox", { name: "Tracking mode" }));
	await user.click(await screen.findByRole("option", { name: "Quantity" }));
	expect(within(panel).queryByLabelText("Identifier prefix (optional)")).toBeNull();
});

it("supports opting into generated identifiers with provisional preview while keeping serial number manual (#2180)", async () => {
	const user = userEvent.setup();
	const tonerType = {
		...laptopType,
		id: "21800000-0000-4000-8000-000000000011",
		name: "Toner",
		identifierPrefix: "TONER",
		nextIdentifierPreview: "TONER-0005",
	};
	const data: EquipmentSetupView = {
		...configured,
		types: [laptopType, tonerType],
		selectableTypes: [laptopType, tonerType],
	};
	api.change.mockResolvedValue({
		success: true,
		data: {
			ok: true,
			id: "21800000-0000-4000-8000-000000000099",
			revision: 1,
			identifier: "TONER-0005",
		},
	});
	api.read.mockResolvedValue({ success: true, data });
	render(<EquipmentSettings initialData={data} />);

	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", { name: "Register equipment item" });
	// Manual mode is default; opt into generation.
	expect(within(panel).getByLabelText("Equipment identifier")).toBeTruthy();
	await user.click(
		within(panel).getByRole("switch", { name: "Generate equipment identifier" }),
	);
	expect(within(panel).queryByLabelText("Equipment identifier")).toBeNull();
	expect(
		within(panel).getByText(
			"Select an equipment type to preview the next provisional identifier.",
		),
	).toBeTruthy();

	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Laptop" }));
	expect(within(panel).getByText("EQ-0001")).toBeTruthy();
	expect(within(panel).getByText(/Provisional preview only/)).toBeTruthy();

	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Toner" }));
	expect(within(panel).getByText("TONER-0005")).toBeTruthy();

	await user.type(
		within(panel).getByLabelText("Manufacturer serial number (optional)"),
		"MFG-88",
	);
	await user.click(within(panel).getByRole("button", { name: "Register item" }));

	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "register_item",
			requestId: expect.any(String),
			typeId: tonerType.id,
			identifierMode: "generate",
			serialNumber: "MFG-88",
		}),
	);
	expect(api.toastSuccess).toHaveBeenCalledWith(
		"Equipment item registered as TONER-0005.",
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("configures default lifespan on individual types, prefills usable-until date at registration, and rejects past dates (#2182)", async () => {
	const user = userEvent.setup();
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "type-helmet", revision: 1 },
	});
	api.read.mockResolvedValue({ success: true, data: configured });
	render(<EquipmentSettings initialData={empty} />);

	await user.click(screen.getByRole("button", { name: "Add type" }));
	const panel = await screen.findByRole("dialog", { name: "New equipment type" });
	await user.type(within(panel).getByLabelText("Type name"), "Safety Helmet");
	await user.type(within(panel).getByLabelText("Default lifespan (optional)"), "18");
	await user.click(within(panel).getByRole("button", { name: "Save type" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "create_type",
			requestId: expect.any(String),
			name: "Safety Helmet",
			trackingMode: "individual",
			defaultReturnRequired: true,
			defaultLifespan: { value: 18, unit: "months" },
		}),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	cleanup();

	// Prefills usable-until date from today + default lifespan, allows override, and rejects past dates.
	const helmetType = {
		...laptopType,
		id: "21820000-0000-4000-8000-000000000011",
		name: "Safety Helmet",
		defaultLifespan: { value: 30, unit: "days" as const },
	};
	const data: EquipmentSetupView = {
		...configured,
		timezone: "Europe/Berlin",
		today: "2026-11-05",
		types: [helmetType],
		selectableTypes: [helmetType],
	};
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, id: "21820000-0000-4000-8000-000000000099", revision: 1, identifier: "HLM-1" },
	});
	api.read.mockResolvedValue({ success: true, data });
	render(<EquipmentSettings initialData={data} />);

	await user.click(screen.getByRole("button", { name: "Register item" }));
	const itemPanel = await screen.findByRole("dialog", { name: "Register equipment item" });
	await user.click(within(itemPanel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Safety Helmet" }));

	const usableUntil = within(itemPanel).getByLabelText("Usable until (optional)");
	expect(usableUntil).toHaveProperty("value", "2026-12-05");

	await user.type(within(itemPanel).getByLabelText("Equipment identifier"), "HLM-1");
	await user.clear(usableUntil);
	await user.type(usableUntil, "2026-11-04");
	await user.click(within(itemPanel).getByRole("button", { name: "Register item" }));
	expect(
		await within(itemPanel).findByText(
			"The usable-until date cannot be before today in the organization’s timezone.",
		),
	).toBeTruthy();

	await user.clear(usableUntil);
	await user.type(usableUntil, "2027-06-15");
	await user.click(within(itemPanel).getByRole("button", { name: "Register item" }));
	await waitFor(() =>
		expect(api.change).toHaveBeenCalledWith({
			kind: "register_item",
			requestId: expect.any(String),
			typeId: helmetType.id,
			identifier: "HLM-1",
			serialNumber: "",
			usableUntilDate: "2027-06-15",
		}),
	);
});

it("registers items in bulk with default-lifespan prefill, shows generated range, and hands exact IDs to Print labels (#2184)", async () => {
	const user = userEvent.setup();
	const tonerType = {
		...laptopType,
		id: "21840000-0000-4000-8000-000000000011",
		name: "Toner",
		identifierPrefix: "TONER",
		nextIdentifierPreview: "TONER-0001",
		defaultLifespan: { value: 12, unit: "months" as const },
	};
	const createdItems = [
		{ id: "21840000-0000-4000-8000-000000000101", identifier: "TONER-0001", revision: 1 },
		{ id: "21840000-0000-4000-8000-000000000102", identifier: "TONER-0002", revision: 1 },
		{ id: "21840000-0000-4000-8000-000000000103", identifier: "TONER-0003", revision: 1 },
	];
	const data: EquipmentSetupView = {
		...configured,
		timezone: "Europe/Berlin",
		today: "2026-11-05",
		types: [tonerType],
		selectableTypes: [tonerType],
	};
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, items: createdItems },
	});
	api.read.mockResolvedValue({ success: true, data });
	api.printLabels.mockResolvedValue({
		success: true,
		data: { filename: "labels.pdf", pdf: btoa("%PDF-1.4") },
	});
	const createObjectURL = vi
		.spyOn(URL, "createObjectURL")
		.mockReturnValue("blob:labels");
	const revokeObjectURL = vi
		.spyOn(URL, "revokeObjectURL")
		.mockImplementation(() => {});

	try {
		render(<EquipmentSettings initialData={data} />);
		await user.click(screen.getByRole("button", { name: "Register in bulk" }));
		const panel = await screen.findByRole("dialog", { name: "Bulk register items" });

		await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
		await user.click(await screen.findByRole("option", { name: "Toner" }));
		expect(within(panel).getByText("TONER-0001")).toBeTruthy();
		expect(within(panel).getByLabelText("Usable until (optional)")).toHaveProperty(
			"value",
			"2027-11-05",
		);

		// Validates count cap (1..100).
		const countInput = within(panel).getByLabelText("Number of items");
		await user.clear(countInput);
		await user.type(countInput, "101");
		await user.click(within(panel).getByRole("button", { name: "Register items" }));
		expect(
			await within(panel).findByText("Enter a whole number between 1 and 100."),
		).toBeTruthy();
		expect(api.change).not.toHaveBeenCalled();

		await user.clear(countInput);
		await user.type(countInput, "3");
		await user.click(within(panel).getByRole("button", { name: "Register items" }));

		await waitFor(() =>
			expect(api.change).toHaveBeenCalledWith({
				kind: "register_items_bulk",
				requestId: expect.any(String),
				typeId: tonerType.id,
				count: 3,
				usableUntilDate: "2027-11-05",
			}),
		);

		// Post-save view stays open showing generated identifier range and Print labels button.
		expect(await within(panel).findByText("TONER-0001")).toBeTruthy();
		expect(within(panel).getByText("TONER-0003")).toBeTruthy();
		await user.click(within(panel).getByRole("button", { name: "Print labels (3)" }));
		const printPanel = await screen.findByRole("dialog", { name: "Print equipment labels" });
		await user.click(within(printPanel).getByRole("button", { name: "Create PDF" }));
		await waitFor(() =>
			expect(api.printLabels).toHaveBeenCalledWith({
				itemIds: createdItems.map((item) => item.id),
				layout: "sheet",
				startPosition: 1,
			}),
		);
	} finally {
		createObjectURL.mockRestore();
		revokeObjectURL.mockRestore();
	}
});

it("keeps confirmed bulk batch printable and offers setup reload when post-save refresh fails (#2184)", async () => {
	const user = userEvent.setup();
	const tonerType = {
		...laptopType,
		id: "21840000-0000-4000-8000-000000000012",
		name: "Toner",
		identifierPrefix: "TONER",
		nextIdentifierPreview: "TONER-0001",
	};
	const createdItems = [
		{ id: "21840000-0000-4000-8000-000000000201", identifier: "TONER-0001", revision: 1 },
		{ id: "21840000-0000-4000-8000-000000000202", identifier: "TONER-0003", revision: 1 },
	];
	const data: EquipmentSetupView = {
		...configured,
		timezone: "Europe/Berlin",
		today: "2026-11-05",
		types: [tonerType],
		selectableTypes: [tonerType],
	};
	api.change.mockResolvedValue({
		success: true,
		data: { ok: true, items: createdItems },
	});
	api.read
		.mockResolvedValueOnce({ success: false })
		.mockResolvedValueOnce({ success: true, data });
	api.printLabels.mockResolvedValue({
		success: true,
		data: { filename: "labels.pdf", pdf: btoa("%PDF-1.4") },
	});
	const createObjectURL = vi
		.spyOn(URL, "createObjectURL")
		.mockReturnValue("blob:labels-retry");
	const revokeObjectURL = vi
		.spyOn(URL, "revokeObjectURL")
		.mockImplementation(() => {});

	try {
		render(<EquipmentSettings initialData={data} />);
		await user.click(screen.getByRole("button", { name: "Register in bulk" }));
		const panel = await screen.findByRole("dialog", { name: "Bulk register items" });
		await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
		await user.click(await screen.findByRole("option", { name: "Toner" }));
		const countInput = within(panel).getByLabelText("Number of items");
		await user.clear(countInput);
		await user.type(countInput, "2");
		await user.click(within(panel).getByRole("button", { name: "Register items" }));

		// Batch range, skipped-identifier note, reload retry, and Print labels are all shown.
		expect(await within(panel).findByText("TONER-0001")).toBeTruthy();
		expect(within(panel).getByText("TONER-0003")).toBeTruthy();
		expect(
			within(panel).getByText("Identifiers already reserved in this range were skipped."),
		).toBeTruthy();
		expect(
			within(panel).getByRole("button", { name: "Reload setup" }),
		).toBeTruthy();

		// Label printing receives the exact original IDs even before refresh succeeds.
		await user.click(within(panel).getByRole("button", { name: "Print labels (2)" }));
		const printPanel = await screen.findByRole("dialog", { name: "Print equipment labels" });
		await user.click(within(printPanel).getByRole("button", { name: "Create PDF" }));
		await waitFor(() =>
			expect(api.printLabels).toHaveBeenCalledWith({
				itemIds: createdItems.map((item) => item.id),
				layout: "sheet",
				startPosition: 1,
			}),
		);
		await user.click(within(printPanel).getByRole("button", { name: "Done" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Print equipment labels" })).toBeNull(),
		);

		// Retrying reload clears the refresh warning.
		await user.click(await within(panel).findByRole("button", { name: "Reload setup" }));
		await waitFor(() =>
			expect(within(panel).queryByRole("button", { name: "Reload setup" })).toBeNull(),
		);
		expect(api.read).toHaveBeenCalledTimes(2);
	} finally {
		createObjectURL.mockRestore();
		revokeObjectURL.mockRestore();
	}
});
