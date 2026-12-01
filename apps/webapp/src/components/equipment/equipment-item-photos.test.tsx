// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	EquipmentItemPhotos as Photos,
	EquipmentPhotoView,
} from "@/lib/organization/equipment/photo-types";
import { EquipmentItemPhotos } from "./equipment-item-photos";

const api = vi.hoisted(() => ({
	initiate: vi.fn(),
	reconcile: vi.fn(),
	remove: vi.fn(),
	cover: vi.fn(),
	refresh: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/organization/equipment/photo-actions", () => ({
	initiateEquipmentPhotoUpload: api.initiate,
	reconcileEquipmentPhoto: api.reconcile,
	deleteEquipmentPhoto: api.remove,
	setEquipmentPhotoCover: api.cover,
}));
vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: api.refresh, replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
vi.mock("sonner", () => ({ toast: api.toast }));
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

const photo = (n: number, cover = false): EquipmentPhotoView => ({
	id: `21040000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
	url: `/api/organization/equipment/photos/p${n}`,
	width: 80,
	height: 40,
	cover,
	createdAt: "2026-11-04T10:00:00Z",
});
const item = { id: "21040000-0000-4000-8000-000000000099", identifier: "L-01" };
const show = (photos: Partial<Photos> = {}) =>
	render(
		<EquipmentItemPhotos
			item={item}
			photos={{ photos: [photo(1, true), photo(2)], typePhoto: null, canManage: true, ...photos }}
		/>,
	);
const image = (name = "laptop.png") => new File(["png"], name, { type: "image/png" });

describe("EquipmentItemPhotos", () => {
	it("is the #photos target that Manage photos in equipment settings opens (#2166)", () => {
		show();
		expect(screen.getByRole("region", { name: "Photos" }).id).toBe("photos");
	});

	it("marks the cover and makes another photo the cover", async () => {
		api.cover.mockResolvedValue({ success: true, data: { photoId: photo(2).id } });
		show();
		const photos = screen.getAllByRole("listitem");
		expect(within(photos[0]).getByText("Cover")).toBeTruthy();
		expect(within(photos[0]).queryByRole("button", { name: /Make cover/ })).toBeNull();
		await userEvent.click(
			within(photos[1]).getByRole("button", { name: "Make photo 2 the cover" }),
		);
		expect(api.cover).toHaveBeenCalledWith({ photoId: photo(2).id });
		await waitFor(() => expect(api.refresh).toHaveBeenCalled());
	});

	it("removes a photo for good after confirmation", async () => {
		api.remove.mockResolvedValue({ success: true, data: { removed: true } });
		show();
		await userEvent.click(screen.getByRole("button", { name: "Remove photo 2" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(within(dialog).getByText(/deleted permanently/)).toBeTruthy();
		await userEvent.click(within(dialog).getByRole("button", { name: "Remove photo" }));
		expect(api.remove).toHaveBeenCalledWith({ photoId: photo(2).id });
		await waitFor(() => expect(api.refresh).toHaveBeenCalled());
	});

	it("uploads chosen photos for this item, asking for the equipment and offering the camera", async () => {
		api.initiate.mockImplementation(async ({ uploadIds }: { uploadIds: string[] }) => ({
			success: true,
			data: { uploadIds },
		}));
		const fetch = vi.fn(async () => Response.json({ ok: true, photo: photo(3) }));
		vi.stubGlobal("fetch", fetch);
		show();
		expect(screen.getByText(/Photograph the equipment itself, not people/)).toBeTruthy();
		expect(screen.getByTestId("equipment-photo-camera").getAttribute("capture")).toBe(
			"environment",
		);
		await userEvent.upload(screen.getByTestId("equipment-photo-library"), [image()]);
		await waitFor(() => expect(api.refresh).toHaveBeenCalled());
		const [{ subject, uploadIds }] = api.initiate.mock.calls[0];
		expect(subject).toEqual({ kind: "item", itemId: item.id });
		expect(fetch).toHaveBeenCalledWith(
			`/api/organization/equipment/photos/${uploadIds[0]}`,
			expect.objectContaining({ method: "POST" }),
		);
		expect(await screen.findByText("Saved laptop.png.")).toBeTruthy();
	});

	it("words a refused removal and keeps the confirmation open", async () => {
		api.remove.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "archived",
			error: "Archived equipment keeps its photos.",
		});
		show();
		await userEvent.click(screen.getByRole("button", { name: "Remove photo 2" }));
		const dialog = await screen.findByRole("alertdialog");
		await userEvent.click(within(dialog).getByRole("button", { name: "Remove photo" }));
		await waitFor(() =>
			expect(api.toast.error).toHaveBeenCalledWith(
				"Archived equipment keeps its photos, but they can no longer be changed.",
			),
		);
		expect(api.refresh).not.toHaveBeenCalled();
		expect(screen.getByRole("alertdialog")).toBeTruthy();
	});

	it("says how many slots remain when the reservation is refused, without offering a retry", async () => {
		api.initiate.mockResolvedValue({
			success: false,
			code: "ValidationError",
			refusal: "photo_limit",
			details: { remaining: 1 },
			error: "The photo limit is reached: a type has one photo and an item at most 10.",
		});
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		show();
		await userEvent.upload(screen.getByTestId("equipment-photo-library"), [
			image(),
			image("back.png"),
		]);
		expect(
			await screen.findAllByText("Only 1 photo slot remains. Choose fewer photos.", {
				exact: false,
			}),
		).toHaveLength(2);
		expect(fetch).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
	});

	it("words a full gallery and refuses HEIC before sending it", async () => {
		show({ photos: Array.from({ length: 10 }, (_, n) => photo(n + 1, n === 0)) });
		expect(screen.getByRole("button", { name: "Choose photos" }).hasAttribute("disabled")).toBe(
			true,
		);
		expect(screen.getByText(/at most 10 photos/)).toBeTruthy();
		cleanup();
		show();
		await userEvent.upload(
			screen.getByTestId("equipment-photo-library"),
			[new File(["heic"], "phone.heic", { type: "image/heic" })],
			{ applyAccept: false },
		);
		expect((await screen.findByRole("alert")).textContent).toContain("HEIC");
		expect(api.initiate).not.toHaveBeenCalled();
	});

	it("shows photos read-only without authority to change them, and the type photo when there are none", () => {
		show({ canManage: false });
		expect(screen.queryByRole("button", { name: /cover|Remove|Choose/ })).toBeNull();
		expect(screen.getAllByRole("img")).toHaveLength(2);
		cleanup();
		show({
			photos: [],
			canManage: false,
			typePhoto: { id: "t", url: "/api/organization/equipment/photos/t", width: 9, height: 9 },
		});
		expect(screen.getByText(/shows its type's photo/)).toBeTruthy();
	});

	it("shows the equipment icon when neither the item nor its type has a photo", () => {
		show({ photos: [], typePhoto: null });
		expect(screen.getByText("No photos yet.")).toBeTruthy();
		expect(screen.getByTestId("equipment-photo-placeholder")).toBeTruthy();
	});
});
