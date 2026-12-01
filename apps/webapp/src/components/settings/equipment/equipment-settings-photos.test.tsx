// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { EquipmentSetupView, EquipmentTypeView } from "@/lib/organization/equipment/contracts";
import { EquipmentSettings } from "./equipment-settings";

const api = vi.hoisted(() => ({
	change: vi.fn(),
	read: vi.fn(),
	initiate: vi.fn(),
	remove: vi.fn(),
	cover: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));
vi.mock("@/lib/organization/equipment/actions", () => ({
	changeEquipmentSetup: api.change,
	getEquipmentSetup: api.read,
	getEquipmentSetupDetail: vi.fn(),
}));
vi.mock("@/lib/organization/equipment/photo-actions", () => ({
	initiateEquipmentPhotoUpload: api.initiate,
	reconcileEquipmentPhoto: vi.fn(),
	deleteEquipmentPhoto: api.remove,
	setEquipmentPhotoCover: api.cover,
}));
vi.mock("sonner", () => ({ toast: { success: api.toastSuccess, error: api.toastError } }));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("@/components/equipment/testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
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
	vi.unstubAllGlobals();
});

const laptop: EquipmentTypeView = {
	id: "21040000-0000-4000-8000-000000000010",
	name: "Laptop",
	trackingMode: "individual",
	identifierPrefix: null,
	nextIdentifierPreview: "EQ-0001",
	accessories: [],
	defaultReturnRequired: true,
	used: true,
	archived: false,
	revision: 2,
	photo: null,
};
const setup = (type: EquipmentTypeView = laptop): EquipmentSetupView => ({
	items: [],
	policy: { retentionMonths: 24, revision: 1 },
	types: [type],
	selectableTypes: [type],
});
const newItemId = "21040000-0000-4000-8000-000000000020";
const image = (name = "laptop.png") => new File(["png"], name, { type: "image/png" });

function acceptUploads() {
	api.initiate.mockImplementation(async ({ uploadIds }: { uploadIds: string[] }) => ({
		success: true,
		data: { uploadIds },
	}));
	api.cover.mockResolvedValue({ success: true, data: { photoId: "cover" } });
	const fetch = vi.fn(async () => Response.json({ ok: true }));
	vi.stubGlobal("fetch", fetch);
	return fetch;
}

it("uploads photos chosen while registering an item once the item is registered", async () => {
	const user = userEvent.setup({ applyAccept: false });
	const fetch = acceptUploads();
	api.change.mockResolvedValue({ success: true, data: { ok: true, id: newItemId, revision: 1 } });
	api.read.mockResolvedValue({ success: true, data: setup() });
	render(<EquipmentSettings initialData={setup()} />);
	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", { name: "Register equipment item" });
	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Laptop" }));
	await user.type(within(panel).getByLabelText("Equipment identifier"), "L-01");
	expect(within(panel).getByText(/Photograph the equipment itself, not people/)).toBeTruthy();
	await user.upload(within(panel).getByTestId("equipment-photo-library"), [
		image(),
		image("back.png"),
	]);
	expect(within(panel).getByText("back.png")).toBeTruthy();
	// Nothing uploads before the item exists.
	expect(api.initiate).not.toHaveBeenCalled();
	await user.click(within(panel).getByRole("button", { name: "Register item" }));
	await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
	expect(api.initiate).toHaveBeenCalledWith({
		subject: { kind: "item", itemId: newItemId },
		uploadIds: [expect.any(String), expect.any(String)],
	});
	await waitFor(() => expect(api.toastSuccess).toHaveBeenCalledWith("2 photos added."));
	// The setup reloads once after registering and again after the photos.
	await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
	// The first chosen photo is the cover, whichever upload finished first.
	const [[{ uploadIds }]] = api.initiate.mock.calls;
	expect(api.cover).toHaveBeenCalledWith({ photoId: uploadIds[0] });
});

it("makes the photo marked as cover the new item's cover once it is saved", async () => {
	const user = userEvent.setup({ applyAccept: false });
	const fetch = acceptUploads();
	api.change.mockResolvedValue({ success: true, data: { ok: true, id: newItemId, revision: 1 } });
	api.read.mockResolvedValue({ success: true, data: setup() });
	render(<EquipmentSettings initialData={setup()} />);
	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", { name: "Register equipment item" });
	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Laptop" }));
	await user.type(within(panel).getByLabelText("Equipment identifier"), "L-01");
	await user.upload(within(panel).getByTestId("equipment-photo-library"), [
		image("front.png"),
		image("back.png"),
	]);
	const covers = within(panel).getByRole("radiogroup", { name: "Cover photo" });
	expect(
		within(covers)
			.getByRole("radio", { name: "Use front.png as cover" })
			.getAttribute("aria-checked"),
	).toBe("true");
	await user.click(within(covers).getByRole("radio", { name: "Use back.png as cover" }));
	await user.click(within(panel).getByRole("button", { name: "Register item" }));
	await waitFor(() => expect(api.cover).toHaveBeenCalledTimes(1));
	const [[{ uploadIds }]] = api.initiate.mock.calls;
	const sentTo = (fetch.mock.calls as unknown as [string, { body: File }][]).find(
		([, init]) => init.body.name === "back.png",
	)?.[0];
	expect(sentTo).toContain(uploadIds[1]);
	expect(api.cover).toHaveBeenCalledWith({ photoId: uploadIds[1] });
	// The cover is chosen after its photo has saved.
	expect(api.cover.mock.invocationCallOrder[0]).toBeGreaterThan(
		Math.max(...fetch.mock.invocationCallOrder),
	);
});

it.each([
	[
		"refused",
		() =>
			api.cover.mockResolvedValue({
				success: false,
				code: "ValidationError",
				refusal: "archived",
				error: "Archived",
			}),
	],
	["failed", () => api.cover.mockResolvedValue({ success: false, code: "AuthorizationError" })],
	["rejected", () => api.cover.mockRejectedValue(new Error("network"))],
])("tells staff when the photos saved but the chosen cover was %s", async (_name, coverOutcome) => {
	const user = userEvent.setup({ applyAccept: false });
	acceptUploads();
	coverOutcome();
	api.change.mockResolvedValue({ success: true, data: { ok: true, id: newItemId, revision: 1 } });
	api.read.mockResolvedValue({ success: true, data: setup() });
	render(<EquipmentSettings initialData={setup()} />);
	await user.click(screen.getByRole("button", { name: "Register item" }));
	const panel = await screen.findByRole("dialog", { name: "Register equipment item" });
	await user.click(within(panel).getByRole("combobox", { name: "Equipment type" }));
	await user.click(await screen.findByRole("option", { name: "Laptop" }));
	await user.type(within(panel).getByLabelText("Equipment identifier"), "L-01");
	await user.upload(within(panel).getByTestId("equipment-photo-library"), [
		image("front.png"),
		image("back.png"),
	]);
	await user.click(within(panel).getByRole("button", { name: "Register item" }));
	await waitFor(() => expect(api.toastSuccess).toHaveBeenCalledWith("2 photos added."));
	await waitFor(() =>
		expect(api.toastError).toHaveBeenCalledWith(
			"The photos were saved, but the cover you chose was not applied. You can change the cover on the item's page.",
		),
	);
});

it("lets owners and admins add the type photo from the type's menu", async () => {
	const user = userEvent.setup();
	const fetch = acceptUploads();
	api.read.mockResolvedValue({ success: true, data: setup() });
	render(<EquipmentSettings initialData={setup()} />);
	await user.click(screen.getByRole("button", { name: "Actions for type Laptop" }));
	await user.click(await screen.findByRole("menuitem", { name: "Add photo" }));
	const dialog = await screen.findByRole("dialog", { name: "Photo of Laptop" });
	expect(within(dialog).getByText(/Photograph the equipment itself, not people/)).toBeTruthy();
	expect(within(dialog).queryByRole("button", { name: "Remove photo" })).toBeNull();
	await user.upload(within(dialog).getByTestId("equipment-photo-library"), image());
	await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
	expect(api.initiate).toHaveBeenCalledWith({
		subject: { kind: "type", typeId: laptop.id },
		uploadIds: [expect.any(String)],
	});
	await waitFor(() => expect(api.read).toHaveBeenCalled());
});

it("starts each type's photo dialog without another type's uploads", async () => {
	const user = userEvent.setup();
	acceptUploads();
	const phone = { ...laptop, id: "21040000-0000-4000-8000-000000000011", name: "Phone" };
	const both: EquipmentSetupView = { ...setup(), types: [laptop, phone] };
	api.read.mockResolvedValue({ success: true, data: both });
	render(<EquipmentSettings initialData={both} />);
	await user.click(screen.getByRole("button", { name: "Actions for type Laptop" }));
	await user.click(await screen.findByRole("menuitem", { name: "Add photo" }));
	const first = await screen.findByRole("dialog", { name: "Photo of Laptop" });
	await user.upload(within(first).getByTestId("equipment-photo-library"), image());
	await within(first).findByText(/laptop\.png/);
	await waitFor(() =>
		expect(
			within(first)
				.getAllByRole("button", { name: "Close" })
				.some((button) => (button as HTMLButtonElement).disabled),
		).toBe(false),
	);
	await user.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog", { name: "Photo of Laptop" })).toBeNull());
	await user.click(screen.getByRole("button", { name: "Actions for type Phone" }));
	await user.click(await screen.findByRole("menuitem", { name: "Add photo" }));
	const second = await screen.findByRole("dialog", { name: "Photo of Phone" });
	expect(within(second).queryByText(/laptop\.png/)).toBeNull();
});

it("replaces or removes an existing type photo", async () => {
	const user = userEvent.setup();
	const photographed = {
		...laptop,
		photo: { id: "21040000-0000-4000-8000-000000000030", url: "/p", width: 8, height: 8 },
	};
	api.remove.mockResolvedValue({ success: true, data: { removed: true } });
	api.read.mockResolvedValue({ success: true, data: setup() });
	render(<EquipmentSettings initialData={setup(photographed)} />);
	await user.click(screen.getByRole("button", { name: "Actions for type Laptop" }));
	await user.click(await screen.findByRole("menuitem", { name: "Change photo" }));
	const dialog = await screen.findByRole("dialog", { name: "Photo of Laptop" });
	expect(within(dialog).getByText("Replace photo")).toBeTruthy();
	await user.click(within(dialog).getByRole("button", { name: "Remove photo" }));
	expect(api.remove).toHaveBeenCalledWith({ photoId: photographed.photo.id });
	await waitFor(() => expect(api.read).toHaveBeenCalled());
});
